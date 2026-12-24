'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');
const { timesheet, hashPassword, addIncoming, backup } = require('../lib/core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PASSWORD = 'mat-khau-chi-dung-cho-test';

// Dữ liệu chỉ dùng cho test: 3 tài khoản Zalo, 1 admin, 2 nhân viên, mỗi Zalo một hội thoại.
function fixtures(db) {
  db.accounts.push(...['a1', 'a2', 'a3'].map((id) => ({ id, name: id, phone: '', color: '#000000', apiKey: `key-${id}` })));
  for (const [username, role, accountIds] of [['admin', 'admin', []], ['lan', 'staff', ['a1', 'a2', 'a3']], ['minh', 'staff', ['a2', 'a3']]]) {
    db.users.push({ id: username, username, name: username, role, accountIds, active: true, color: '#000000', ...hashPassword(PASSWORD) });
  }
  for (const account of db.accounts) addIncoming(db, account, { externalId: `k-${account.id}`, text: 'xin chào' });
}

async function start({ seeded = false } = {}) {
  const app = createApp();
  if (seeded) fixtures(app.store.db);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, { method = 'GET', body, cookie, key } = {}) => {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (key) headers['X-Api-Key'] = key;
    const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = async (name) => {
    return (await call('/api/login', { method: 'POST', body: { username: name, password: PASSWORD } })).cookie;
  };
  return { app, call, login, base };
}

test('nhân viên chỉ thấy Zalo được phân công và không vào được trang quản trị', async (t) => {
  const { app, call, login } = await start({ seeded: true });
  t.after(app.close);
  const minh = await login('minh');
  await call('/api/attendance', { method: 'POST', cookie: minh, body: { action: 'in' } });
  const boot = (await call('/api/bootstrap', { cookie: minh })).data;
  assert.equal(boot.accounts.length, 2);
  assert.ok(boot.accounts.every((a) => !('apiKey' in a)));
  const hidden = app.store.db.conversations.find((c) => c.accountId === app.store.db.accounts[0].id);
  assert.equal((await call(`/api/conversations/${hidden.id}/messages`, { cookie: minh })).status, 403);
  assert.equal((await call('/api/admin/overview', { cookie: minh })).status, 403);
  assert.equal((await call('/api/bootstrap')).status, 401);
});

test('khóa tài khoản thì phiên đăng nhập hết hiệu lực', async (t) => {
  const { app, call, login } = await start({ seeded: true });
  t.after(app.close);
  const admin = await login('admin');
  const lan = await login('lan');
  const id = app.store.db.users.find((u) => u.username === 'lan').id;
  await call(`/api/admin/users/${id}`, { method: 'PATCH', cookie: admin, body: { active: false } });
  assert.equal((await call('/api/bootstrap', { cookie: lan })).status, 401);
});

test('chưa vào ca thì chức năng nhắn tin bị khóa, ra ca thì khóa lại', async (t) => {
  const { app, call, login, base } = await start({ seeded: true });
  t.after(app.close);
  const [admin, lan] = [await login('admin'), await login('lan')];
  const conv = app.store.db.conversations[0];
  const path = `/api/conversations/${conv.id}/messages`;
  const attend = (action) => call('/api/attendance', { method: 'POST', cookie: lan, body: { action } });
  const send = (cookie, text) => call(path, { method: 'POST', cookie, body: { text } });

  // Luồng sự kiện cũng không được đẩy tin nhắn cho người chưa vào ca.
  const abort = new AbortController();
  const stream = await fetch(`${base}/api/events`, { headers: { Cookie: lan }, signal: abort.signal });
  const reader = stream.body.getReader();
  let received = '';
  const pump = (async () => {
    for (;;) received += Buffer.from((await reader.read()).value || []).toString();
  })().catch(() => {});

  assert.equal((await call('/api/bootstrap', { cookie: lan })).data.conversations.length, 0);
  assert.equal((await call(path, { cookie: lan })).status, 403);
  assert.equal((await send(lan, 'x')).status, 403);
  assert.equal((await send(admin, 'bí mật')).status, 200, 'admin không bị khóa');

  await attend('in');
  assert.ok((await call('/api/bootstrap', { cookie: lan })).data.conversations.length > 0);
  assert.equal((await send(lan, 'chào')).status, 200);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(received.includes('chào') && !received.includes('bí mật'));

  await attend('out');
  assert.equal((await call(path, { cookie: lan })).status, 403);
  abort.abort();
  await pump;
});

test('nhân viên chỉ xem được giờ công của mình, admin sửa được lượt quên ra ca', async (t) => {
  const { app, call, login } = await start({ seeded: true });
  t.after(app.close);
  const [admin, lan, minh] = [await login('admin'), await login('lan'), await login('minh')];
  await call('/api/attendance', { method: 'POST', cookie: lan, body: { action: 'in' } });
  app.store.db.attendance[0].in -= 1000;
  const range = '/api/timesheet?from=2000-01-01&to=2100-01-01';
  assert.equal((await call(range, { cookie: minh })).data.records.length, 0);
  const [record] = (await call(range, { cookie: admin })).data.records;
  const path = `/api/admin/attendance/${record.id}`;
  const times = { in: Date.now() - 7200000, out: Date.now() - 3600000 };
  assert.equal((await call(path, { method: 'PATCH', cookie: lan, body: times })).status, 403);
  assert.equal((await call(path, { method: 'PATCH', cookie: admin, body: { in: times.out, out: times.in } })).status, 400);
  assert.equal((await call(path, { method: 'PATCH', cookie: admin, body: times })).status, 200);
  assert.equal((await call(range, { cookie: lan })).data.totals[0].ms, 3600000);
});

test('cầu nối: nhận tin, không trùng, xếp hàng gửi và xác nhận', async (t) => {
  const { app, call } = await start();
  t.after(app.close);
  const setup = await call('/api/setup', { method: 'POST', body: { username: 'chu', name: 'Chủ', password: 'mat-khau-thu-1' } });
  const cookie = setup.cookie;
  const { account } = (await call('/api/admin/accounts', { method: 'POST', cookie, body: { name: 'Z1' } })).data;
  const inbound = { method: 'POST', key: account.apiKey, body: { externalId: 'k1', name: 'Khách', text: 'hi', messageId: 'm1' } };
  assert.equal((await call('/api/bridge/inbound', inbound)).data.duplicate, false);
  assert.equal((await call('/api/bridge/inbound', inbound)).data.duplicate, true);
  assert.equal((await call('/api/bridge/inbound', { ...inbound, key: 'sai' })).status, 401);
  const conv = app.store.db.conversations[0];
  await call(`/api/conversations/${conv.id}/messages`, { method: 'POST', cookie, body: { text: 'dạ' } });
  const outbox = (await call('/api/bridge/outbox', { key: account.apiKey })).data.messages;
  assert.equal(outbox.length, 1);
  await call('/api/bridge/ack', { method: 'POST', key: account.apiKey, body: { id: outbox[0].id } });
  assert.equal((await call('/api/bridge/outbox', { key: account.apiKey })).data.messages.length, 0);
  assert.equal((await call('/api/setup', { method: 'POST', body: { username: 'x12', password: '12345678' } })).status, 403);
});

test('không đọc được file ngoài thư mục public', async (t) => {
  const { app, base } = await start();
  t.after(app.close);
  const res = await fetch(`${base}/..%2fserver.js`);
  assert.notEqual(res.status, 200);
});

test('tự đổi mật khẩu cần mật khẩu hiện tại và đăng xuất thiết bị khác', async (t) => {
  const { app, call, login } = await start({ seeded: true });
  t.after(app.close);
  const [first, second] = [await login('lan'), await login('lan')];
  const change = (current) => call('/api/password', { method: 'POST', cookie: first, body: { current, password: 'mat-khau-moi-1' } });
  assert.equal((await change('sai')).status, 400);
  assert.equal((await change(PASSWORD)).status, 200);
  assert.equal((await call('/api/bootstrap', { cookie: first })).status, 200);
  assert.equal((await call('/api/bootstrap', { cookie: second })).status, 401);
});

test('sao lưu mỗi ngày một bản và chỉ giữ số bản quy định', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalohub-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'db.json');
  fs.writeFileSync(file, '{}');
  for (let day = 1; day <= 4; day++) backup(file, 2, new Date(2026, 0, day));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'backup')), ['db-2026-01-03.json', 'db-2026-01-04.json']);
});

test('giờ công qua nửa đêm được chia đúng ngày, lượt đang mở tính đến hiện tại', () => {
  const at = (d, h) => new Date(2026, 2, d, h).getTime();
  const db = { attendance: [{ id: '1', userId: 'u', in: at(10, 22), out: at(11, 6) }, { id: '2', userId: 'u', in: at(11, 8), out: null }] };
  const hours = (from, to) => timesheet(db, from, to, at(11, 10)).totals[0].ms / 3600000;
  assert.equal(hours(at(10, 0), at(11, 0)), 2);
  assert.equal(hours(at(11, 0), at(12, 0)), 8);
});
