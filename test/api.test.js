'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');
const { timesheet, hashPassword, addIncoming, backup } = require('../lib/core');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');

const PASSWORD = 'mat-khau-chi-dung-cho-test';

// Thư viện Zalo giả: ghi lại tin gửi đi, cho test tự phát tin đến. Không gọi ra mạng.
function fakeZalo(ownId = 'zalo-1') {
  const world = { sent: [], listener: null, qrAbort: 0 };
  const api = () => {
    const listener = new EventEmitter();
    listener.start = () => listener.emit('connected');
    listener.stop = () => {};
    world.listener = listener;
    return {
      listener,
      getOwnId: () => ownId,
      sendMessage: async (text, to) => { world.sent.push({ text, to }); return { message: { msgId: 900 + world.sent.length } }; },
    };
  };
  world.Zalo = class {
    async loginQR(options, callback) {
      const actions = { abort: () => { world.qrAbort += 1; }, retry: () => {} };
      callback({ type: 0, data: { image: 'QUJD' }, actions });
      await new Promise((r) => setTimeout(r, 30));
      callback({ type: 4, data: { cookie: [], imei: 'i', userAgent: 'u' }, actions: null });
      return api();
    }
    async login() { return api(); }
  };
  return world;
}

// Dữ liệu chỉ dùng cho test: 3 tài khoản Zalo, 1 admin, 2 nhân viên, mỗi Zalo một hội thoại.
function fixtures(db) {
  db.accounts.push(...['a1', 'a2', 'a3'].map((id) => ({ id, name: id, phone: '', color: '#000000' })));
  for (const [username, role, accountIds] of [['admin', 'admin', []], ['lan', 'staff', ['a1', 'a2', 'a3']], ['minh', 'staff', ['a2', 'a3']]]) {
    db.users.push({ id: username, username, name: username, role, accountIds, active: true, color: '#000000', ...hashPassword(PASSWORD) });
  }
  for (const account of db.accounts) addIncoming(db, account, { externalId: `k-${account.id}`, text: 'xin chào' });
}

async function start({ seeded = false, Zalo = fakeZalo().Zalo } = {}) {
  const app = createApp({ Zalo });
  if (seeded) fixtures(app.store.db);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, { method = 'GET', body, cookie, key } = {}) => {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (key) headers['X-Device-Key'] = key;
    const res = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const login = async (name) => {
    return (await call('/api/login', { method: 'POST', body: { username: name, password: PASSWORD } })).cookie;
  };
  // Kết nối Zalo giả cho một tài khoản và chờ đến khi xong.
  const link = async (cookie, accountId) => {
    await call(`/api/admin/accounts/${accountId}/connect`, { method: 'POST', cookie, body: {} });
    await new Promise((r) => setTimeout(r, 80));
    return (await call(`/api/admin/accounts/${accountId}/connect`, { cookie })).data;
  };
  return { app, call, login, base, link };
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
  const { app, call, login, base, link } = await start({ seeded: true });
  t.after(app.close);
  const [admin, lan] = [await login('admin'), await login('lan')];
  const conv = app.store.db.conversations[0];
  await link(admin, conv.accountId);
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

test('quét QR, nhận tin, gửi tin và ghi tin trả lời từ điện thoại', async (t) => {
  const zalo = fakeZalo();
  const { app, call, login, link } = await start({ seeded: true, Zalo: zalo.Zalo });
  t.after(app.close);
  const admin = await login('admin');
  const send = (id, text) => call(`/api/conversations/${id}/messages`, { method: 'POST', cookie: admin, body: { text } });
  const conv = app.store.db.conversations[0];
  assert.equal((await send(conv.id, 'dạ')).status, 409, 'chưa kết nối thì không nhận tin gửi');

  const first = await call(`/api/admin/accounts/a1/connect`, { method: 'POST', cookie: admin, body: {} });
  assert.equal(first.data.state, 'qr');
  assert.equal(first.data.qr, 'data:image/png;base64,QUJD');
  assert.equal((await link(admin, 'a1')).state, 'connected');

  const incoming = { type: 0, threadId: 'kh-9', isSelf: false, data: { msgId: '1', content: 'còn hàng không', dName: 'Khách Chín' } };
  zalo.listener.emit('message', incoming);
  zalo.listener.emit('message', incoming); // Zalo gửi lặp
  zalo.listener.emit('message', { ...incoming, type: 1 }); // tin nhóm bị bỏ qua
  const chat = app.store.db.conversations.find((c) => c.externalId === 'kh-9');
  assert.equal(chat.unread, 1);
  assert.equal(chat.name, 'Khách Chín');

  assert.equal((await send(chat.id, 'dạ còn ạ')).status, 200);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(zalo.sent, [{ text: 'dạ còn ạ', to: 'kh-9' }]);
  const own = (msgId, content, threadId = 'kh-9') => zalo.listener.emit('message', { type: 0, threadId, isSelf: true, data: { msgId, content } });
  own(901, 'dạ còn ạ'); // tin vừa gửi dội về
  own('77', 'trả lời từ điện thoại');
  own('78', 'nhắn cho bạn bè', 'nguoi-la'); // không phải khách: không tạo hội thoại
  zalo.listener.emit('message', { ...incoming, data: { msgId: '2', content: { href: 'anh.jpg' } } });
  const texts = app.store.db.messages.filter((m) => m.convId === chat.id).map((m) => [m.dir, m.status, m.text.slice(0, 12)]);
  assert.deepEqual(texts, [['in', undefined, 'còn hàng khô'], ['out', 'sent', 'dạ còn ạ'], ['out', 'sent', 'trả lời từ đ'], ['in', undefined, '[Ảnh, tệp ho']]);
  assert.ok(!app.store.db.conversations.some((c) => c.externalId === 'nguoi-la'));

  assert.equal((await link(admin, 'a2')).error, 'Zalo này đã được thêm ở tài khoản khác.');
  await call('/api/admin/accounts/a1/connect', { method: 'DELETE', cookie: admin });
  assert.equal((await send(chat.id, 'x')).status, 409);
});

test('điện thoại: nhận tin không trùng, giao tin gửi đúng một lần và xác nhận', async (t) => {
  const { app, call, login } = await start({ seeded: true });
  t.after(app.close);
  const admin = await login('admin');
  const { key } = (await call('/api/admin/accounts/a1/phone', { method: 'POST', cookie: admin, body: {} })).data;
  const inbound = { method: 'POST', key, body: { name: 'Khách Tư', text: 'còn hàng không', messageId: 'n1' } };
  assert.equal((await call('/api/phone/inbound', { ...inbound, key: 'sai' })).status, 401);
  assert.equal((await call('/api/phone/inbound', inbound)).data.duplicate, false);
  assert.equal((await call('/api/phone/inbound', inbound)).data.duplicate, true);
  const chat = app.store.db.conversations.find((c) => c.name === 'Khách Tư');
  await call(`/api/conversations/${chat.id}/messages`, { method: 'POST', cookie: admin, body: { text: 'dạ còn' } });
  const [out] = (await call('/api/phone/outbox', { key })).data.messages;
  assert.deepEqual([out.name, out.text], ['Khách Tư', 'dạ còn']);
  assert.equal((await call('/api/phone/outbox', { key })).data.messages.length, 0);
  await call('/api/phone/ack', { method: 'POST', key, body: { id: out.id, ok: true } });
  assert.equal(app.store.db.messages.find((m) => m.id === out.id).status, 'sent');
  const boot = (await call('/api/bootstrap', { cookie: admin })).data;
  assert.ok(boot.accounts.every((a) => !('phoneKey' in a)), 'khóa thiết bị không được lộ cho trình duyệt');
  await call('/api/admin/accounts/a1/phone', { method: 'DELETE', cookie: admin });
  assert.equal((await call('/api/phone/outbox', { key })).status, 401);
});

test('điện thoại: trùng tên không bị gộp, giữ giờ nhận, báo lý do lỗi và nhận xác nhận muộn', async (t) => {
  const { app, call, login } = await start({ seeded: true });
  t.after(app.close);
  const admin = await login('admin');
  const { key } = (await call('/api/admin/accounts/a1/phone', { method: 'POST', cookie: admin, body: {} })).data;
  const inbound = (body) => call('/api/phone/inbound', { method: 'POST', key, body: { name: 'Lan', ...body } });
  await inbound({ text: 'cũ', messageId: '1' });
  const earlier = Date.now() - 600000;
  await inbound({ text: 'của Lan A', messageId: '2', thread: 'a', time: earlier });
  await inbound({ text: 'của Lan B', messageId: '3', thread: 'b' });
  const chats = app.store.db.conversations.filter((c) => c.name === 'Lan');
  assert.deepEqual(chats.map((c) => c.externalId), ['tbid:a', 'tbid:b']);
  assert.equal(app.store.db.messages.find((m) => m.externalId === '2').at, earlier);

  await call(`/api/conversations/${chats[1].id}/messages`, { method: 'POST', cookie: admin, body: { text: 'chào' } });
  const [out] = (await call('/api/phone/outbox', { key })).data.messages;
  assert.equal(out.key, 'tbid:b');
  const ack = (body) => call('/api/phone/ack', { method: 'POST', key, body: { id: out.id, ...body } });
  const message = () => app.store.db.messages.find((m) => m.id === out.id);
  await ack({ ok: false, reason: 'Hết nút trả lời' });
  assert.deepEqual([message().status, message().error], ['failed', 'Hết nút trả lời']);
  assert.equal((await ack({ ok: true })).status, 200);
  assert.equal(message().status, 'sent');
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
