'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./lib/core');
const { createZalo } = require('./lib/zalo');

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const SESSION_MS = 12 * 3600 * 1000;

function createApp({ file = null, tls = null, Zalo } = {}) {
  const store = core.openStore(file);
  const { db } = store;
  core.backup(file);

  const sessions = new Map(); // token -> { userId, expires }
  const clients = new Set(); // kết nối SSE
  const failures = new Map(); // chống dò mật khẩu
  const phoneSeen = new Map(); // accountId -> lần cuối app trên điện thoại gọi đến
  const phoneOnline = (id) => Date.now() - (phoneSeen.get(id) || 0) < 30000;
  const isOnline = (id) => phoneOnline(id) || zalo.connected(id);
  // Máy chủ tắt giữa chừng thì không biết tin đã đi chưa: báo lỗi để nhân viên kiểm tra.
  for (const m of db.messages) if (m.status === 'sending' || m.status === 'queued') m.status = 'failed';

  const fail = (status, message) => Object.assign(new Error(message), { status });
  const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const color = (v) => (/^#[0-9a-f]{6}$/i.test(v) ? v : '#6366f1');
  const find = (list, id, label) => {
    const item = list.find((x) => x.id === id);
    if (!item) throw fail(404, `Không tìm thấy ${label}`);
    return item;
  };

  const canSee = (user, accountId) => user.role === 'admin' || user.accountIds.includes(accountId);
  // Nhân viên phải đang trong ca mới dùng được chức năng nhắn tin (admin được miễn).
  const locked = (user) => user.role !== 'admin' && !core.openRecord(db, user.id);
  const LOCKED = 'Bạn cần bấm Vào ca để dùng chức năng nhắn tin';
  const publicUser = ({ passHash, salt, ...u }) => u;
  const publicAccount = ({ zaloId, phoneKey, ...a }) => ({ ...a, connected: isOnline(a.id), phone_linked: !!phoneKey });

  function userFromRequest(req) {
    const token = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
    const session = token && sessions.get(token);
    if (!session || session.expires < Date.now()) return null;
    const user = db.users.find((u) => u.id === session.userId && u.active);
    return user ? { user, token } : null;
  }

  function broadcast(type, data, accountId) {
    for (const c of clients) {
      const user = db.users.find((u) => u.id === c.userId && u.active);
      if (!user || (accountId && (!canSee(user, accountId) || locked(user)))) continue;
      c.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  function receive(account, data, at) {
    const result = core.addIncoming(db, account, data, at);
    if (!result.duplicate) {
      store.save();
      broadcast('message', { conversation: result.conv, message: result.message }, account.id);
    }
    return result;
  }

  const zalo = createZalo({
    dir: file && path.join(path.dirname(file), 'zalo'),
    Zalo,
    onIncoming(accountId, data) {
      const account = db.accounts.find((a) => a.id === accountId);
      if (account) receive(account, data);
    },
    onSelf(accountId, data) {
      const result = core.addFromPhone(db, accountId, data);
      store.save();
      if (result) broadcast('message', { conversation: result.conv, message: result.message }, accountId);
    },
    onState(accountId) {
      broadcast('zalo', { accountId, connected: isOnline(accountId) }, accountId);
    },
    // Một tài khoản trên web chỉ gắn với đúng một Zalo, tránh trộn khách của hai số.
    onIdentity(accountId, zaloId) {
      const account = db.accounts.find((a) => a.id === accountId);
      if (!account) return 'Tài khoản đã bị xóa.';
      if (db.accounts.some((a) => a !== account && a.zaloId === zaloId)) return 'Zalo này đã được thêm ở tài khoản khác.';
      if (account.zaloId && account.zaloId !== zaloId) return 'Bạn quét bằng một Zalo khác với lần trước. Hãy tạo tài khoản mới cho Zalo này.';
      account.zaloId = zaloId;
      store.save();
      return null;
    },
  });

  function dropSessions(userId, exceptToken) {
    for (const [token, s] of sessions) if (s.userId === userId && token !== exceptToken) sessions.delete(token);
    for (const c of clients) if (c.userId === userId && c.token !== exceptToken) c.res.end();
  }

  function startSession(res, user) {
    const token = core.uid() + core.uid() + core.uid();
    sessions.set(token, { userId: user.id, expires: Date.now() + SESSION_MS });
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly;${tls ? ' Secure;' : ''} SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
    return { user: publicUser(user) };
  }

  function saveUser(user, body) {
    if (body.name !== undefined) user.name = str(body.name, 60) || user.name;
    if (body.role !== undefined) user.role = body.role === 'admin' ? 'admin' : 'staff';
    if (body.active !== undefined) user.active = !!body.active;
    if (body.color !== undefined) user.color = color(body.color);
    if (Array.isArray(body.accountIds)) user.accountIds = body.accountIds.filter((id) => db.accounts.some((a) => a.id === id));
    if (body.password) {
      if (String(body.password).length < 8) throw fail(400, 'Mật khẩu cần ít nhất 8 ký tự');
      Object.assign(user, core.hashPassword(String(body.password)));
    }
  }

  function createUser(body, role) {
    const username = str(body.username, 30).toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw fail(400, 'Tên đăng nhập 3-30 ký tự: chữ không dấu, số, . _ -');
    if (db.users.some((u) => u.username === username)) throw fail(409, 'Tên đăng nhập đã tồn tại');
    if (!body.password) throw fail(400, 'Chưa nhập mật khẩu');
    const user = { id: core.uid(), username, name: username, role, active: true, accountIds: [], color: '#6366f1' };
    saveUser(user, { ...body, role });
    db.users.push(user);
    return user;
  }

  function stats() {
    const since = new Date().setHours(0, 0, 0, 0);
    const today = db.messages.filter((m) => m.at >= since);
    const worked = core.timesheet(db, since, Date.now()).totals;
    // Thời gian phản hồi: từ tin khách đầu tiên chưa trả lời đến tin trả lời.
    const waiting = new Map();
    const delays = new Map();
    for (const m of db.messages) {
      if (m.status === 'failed') continue;
      if (m.dir === 'in') { if (!waiting.has(m.convId)) waiting.set(m.convId, m.at); continue; }
      const from = waiting.get(m.convId);
      waiting.delete(m.convId);
      if (from !== undefined && m.at >= since) delays.set(m.userId, [...(delays.get(m.userId) || []), m.at - from]);
    }
    return {
      incoming: today.filter((m) => m.dir === 'in').length,
      outgoing: today.filter((m) => m.dir === 'out').length,
      unanswered: waiting.size,
      staff: db.users.map((u) => {
        const d = delays.get(u.id) || [];
        return {
          id: u.id, name: u.name, color: u.color,
          sent: today.filter((m) => m.userId === u.id).length,
          avgReplySec: d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length / 1000) : null,
          online: [...clients].some((c) => c.userId === u.id),
          since: core.openRecord(db, u.id)?.in || null,
          workedMs: worked.find((t) => t.userId === u.id)?.ms || 0,
        };
      }),
    };
  }

  /* ---------- Định tuyến ---------- */
  const routes = [];
  const route = (method, pattern, access, handler) =>
    routes.push({ method, regex: new RegExp(`^${pattern.replace(/:\w+/g, '([\\w-]+)')}$`), access, handler });

  route('GET', '/api/status', 'public', ({ req }) => {
    const auth = userFromRequest(req);
    return { needsSetup: db.users.length === 0, user: auth ? publicUser(auth.user) : null };
  });

  route('POST', '/api/setup', 'public', ({ req, body, res }) => {
    if (db.users.length) throw fail(403, 'Hệ thống đã được thiết lập');
    // Chỉ máy chủ được tạo quản trị đầu tiên, tránh người khác trong mạng giành trước.
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
      throw fail(403, 'Hãy tạo tài khoản quản trị ngay trên máy chủ (mở bằng localhost)');
    }
    const user = createUser(body, 'admin');
    store.save();
    return startSession(res, user);
  });

  route('POST', '/api/login', 'public', ({ req, res, body }) => {
    const username = str(body.username, 30).toLowerCase();
    const key = `${req.socket.remoteAddress}|${username}`;
    const f = failures.get(key);
    if (f && f.count >= 5 && Date.now() - f.at < 60000) throw fail(429, 'Sai quá nhiều lần, thử lại sau 1 phút');
    const user = db.users.find((u) => u.username === username);
    if (!user || !core.checkPassword(user, String(body.password || ''))) {
      failures.set(key, { count: f && Date.now() - f.at < 60000 ? f.count + 1 : 1, at: Date.now() });
      throw fail(401, 'Sai tên đăng nhập hoặc mật khẩu');
    }
    if (!user.active) throw fail(403, 'Tài khoản đã bị khóa');
    failures.delete(key);
    return startSession(res, user);
  });

  route('POST', '/api/logout', 'user', ({ token }) => {
    sessions.delete(token);
    for (const c of clients) if (c.token === token) c.res.end();
    return {};
  });

  route('POST', '/api/password', 'user', ({ user, token, body }) => {
    if (!core.checkPassword(user, String(body.current || ''))) throw fail(400, 'Mật khẩu hiện tại không đúng');
    if (!body.password) throw fail(400, 'Chưa nhập mật khẩu mới');
    saveUser(user, { password: body.password });
    dropSessions(user.id, token); // đăng xuất các thiết bị khác
    store.save();
    return {};
  });

  route('GET', '/api/bootstrap', 'user', ({ user }) => ({
    me: publicUser(user),
    accounts: db.accounts.filter((a) => canSee(user, a.id)).map(publicAccount),
    conversations: locked(user) ? [] : db.conversations.filter((c) => canSee(user, c.accountId)),
    users: db.users.map((u) => ({ id: u.id, name: u.name, color: u.color })),
    quickReplies: db.quickReplies,
    checkedIn: core.openRecord(db, user.id),
  }));

  const conversation = (user, id) => {
    if (locked(user)) throw fail(403, LOCKED);
    const conv = find(db.conversations, id, 'hội thoại');
    if (!canSee(user, conv.accountId)) throw fail(403, 'Bạn không được phân công tài khoản Zalo này');
    return conv;
  };

  route('GET', '/api/conversations/:id/messages', 'user', ({ user, params }) => {
    const conv = conversation(user, params[0]);
    return { messages: db.messages.filter((m) => m.convId === conv.id).slice(-200), connected: isOnline(conv.accountId) };
  });

  route('POST', '/api/conversations/:id/messages', 'user', ({ user, params, body }) => {
    const conv = conversation(user, params[0]);
    const text = str(body.text, 2000);
    if (!text) throw fail(400, 'Tin nhắn trống');
    // Số đã nối điện thoại thì gửi qua điện thoại, còn lại gửi qua phiên QR.
    const viaPhone = !!find(db.accounts, conv.accountId, 'tài khoản Zalo').phoneKey;
    if (viaPhone ? !phoneOnline(conv.accountId) : !zalo.connected(conv.accountId)) {
      throw fail(409, 'Tài khoản Zalo này chưa kết nối, chưa gửi được');
    }
    const message = core.addOutgoing(db, conv, user, text, viaPhone ? 'queued' : 'sending');
    store.save();
    broadcast('message', { conversation: conv, message }, conv.accountId);
    if (!viaPhone) deliver(conv, message);
    return { message };
  });

  async function deliver(conv, message) {
    try {
      const messageId = await zalo.send(conv.accountId, conv.externalId, message.text);
      if (messageId) message.externalId = messageId;
      message.status = 'sent';
    } catch (e) {
      console.error('Không gửi được tin Zalo:', e?.message || e);
      message.status = 'failed';
    }
    store.save();
    broadcast('status', { id: message.id, convId: conv.id, status: message.status }, conv.accountId);
  }

  function finish(message, conv, status, error) {
    message.status = status;
    message.error = error;
    store.save();
    broadcast('status', { id: message.id, convId: conv.id, status, error }, conv.accountId);
  }

  /* ----- App trên điện thoại (xác thực bằng khóa của tài khoản) ----- */
  route('POST', '/api/phone/inbound', 'phone', ({ account, body }) => {
    const name = str(body.name, 80);
    // Ưu tiên mã hội thoại của Android để hai khách trùng tên không bị gộp.
    const thread = str(body.thread, 120);
    const externalId = thread ? `tbid:${thread}` : `tb:${name}`;
    const data = { externalId, name, text: str(body.text, 4000), messageId: str(body.messageId, 80) };
    if (!name || !data.text) throw fail(400, 'Thiếu tên hoặc nội dung');
    const mine = db.conversations.filter((c) => c.accountId === account.id);
    if (thread && !mine.some((c) => c.externalId === externalId)) {
      const old = mine.find((c) => c.externalId === `tb:${name}`);
      if (old) old.externalId = externalId; // hội thoại tạo trước khi có mã: giữ lịch sử
    }
    // Tin chờ trên điện thoại lúc mất mạng giữ đúng giờ nhận (tối đa lùi 24 giờ).
    const now = Date.now();
    const at = Number(body.time) > now - 86400000 ? Math.min(Number(body.time), now) : now;
    return { duplicate: receive(account, data, at).duplicate };
  });

  route('GET', '/api/phone/outbox', 'phone', ({ account }) => ({
    messages: db.messages.flatMap((m) => {
      if (m.status !== 'queued' || m.claimed) return [];
      const conv = db.conversations.find((c) => c.id === m.convId && c.accountId === account.id);
      if (!conv) return [];
      m.claimed = true; // mỗi tin chỉ giao một lần để không gửi trùng cho khách
      return [{ id: m.id, key: conv.externalId, name: conv.name, text: m.text }];
    }),
  }));

  route('POST', '/api/phone/ack', 'phone', ({ account, body }) => {
    const message = find(db.messages, body.id, 'tin nhắn');
    const conv = db.conversations.find((c) => c.id === message.convId && c.accountId === account.id);
    // Xác nhận đến muộn (mất mạng) vẫn được nhận, để nhân viên không gửi lại lần nữa.
    if (!conv || !message.claimed || !['queued', 'failed'].includes(message.status)) throw fail(404, 'Không có tin đang chờ gửi');
    if (body.ok === true) finish(message, conv, 'sent');
    else finish(message, conv, 'failed', str(body.reason, 200));
    return {};
  });

  route('PATCH', '/api/conversations/:id', 'user', ({ user, params, body }) => {
    const conv = conversation(user, params[0]);
    if (body.read) conv.unread = 0;
    if (body.note !== undefined) conv.note = str(body.note, 2000);
    if (Array.isArray(body.tags)) conv.tags = body.tags.map((t) => str(t, 30)).filter(Boolean).slice(0, 10);
    if (body.assigneeId !== undefined) {
      conv.assigneeId = body.assigneeId ? find(db.users, body.assigneeId, 'nhân viên').id : null;
    }
    store.save();
    broadcast('conversation', conv, conv.accountId);
    return { conversation: conv };
  });

  // Gửi rõ 'in' hoặc 'out' để bấm hai lần (hoặc hai tab) không bị đảo trạng thái.
  route('POST', '/api/attendance', 'user', ({ user, body }) => {
    if (body.action !== 'in' && body.action !== 'out') throw fail(400, 'Thiếu thao tác vào ca hoặc ra ca');
    let record = core.openRecord(db, user.id);
    if (body.action === 'in' && !record) db.attendance.push((record = { id: core.uid(), userId: user.id, in: Date.now(), out: null }));
    if (body.action === 'out' && record) record.out = Date.now();
    store.save();
    broadcast('attendance', { userId: user.id });
    return { checkedIn: record && !record.out ? record : null };
  });

  // Nhân viên chỉ xem được giờ công của mình; admin xem tất cả.
  route('GET', '/api/timesheet', 'user', ({ user, query }) => {
    const day = (key, offset) => {
      const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(query.get(key) || '');
      if (!m) throw fail(400, 'Ngày không hợp lệ');
      return new Date(+m[1], +m[2] - 1, +m[3] + offset).getTime();
    };
    const own = user.role !== 'admin' || query.get('mine') === '1';
    return core.timesheet(db, day('from', 0), day('to', 1), Date.now(), own ? user.id : null);
  });

  // Admin sửa lượt chấm công khi nhân viên quên bấm.
  route('PATCH', '/api/admin/attendance/:id', 'admin', ({ user: me, params, body }) => {
    const record = find(db.attendance, params[0], 'lượt chấm công');
    const start = Number(body.in);
    const end = body.out === null ? null : Number(body.out);
    const now = Date.now();
    if (!Number.isFinite(start) || start > now || (end !== null && !(end > start && end <= now))) {
      throw fail(400, 'Giờ ra phải sau giờ vào và không được ở tương lai');
    }
    if (end === null && record.out !== null) throw fail(400, 'Cần nhập giờ ra');
    const overlap = db.attendance.some((a) => a !== record && a.userId === record.userId && a.in < (end ?? now) && (a.out ?? now) > start);
    if (overlap) throw fail(409, 'Trùng giờ với một lượt chấm công khác của nhân viên này');
    Object.assign(record, { in: start, out: end, editedBy: me.id, editedAt: now });
    store.save();
    broadcast('attendance', { userId: record.userId });
    return { record };
  });

  route('GET', '/api/my-schedule', 'user', ({ user }) => ({
    schedule: db.schedule.filter((s) => s.userId === user.id && s.date >= core.ymd(new Date())),
    shifts: db.shifts,
  }));

  /* ----- Admin ----- */
  route('GET', '/api/admin/overview', 'admin', () => ({
    users: db.users.map(publicUser),
    accounts: db.accounts.map((a) => ({ ...publicAccount(a), error: zalo.status(a.id).error })),
    shifts: db.shifts,
    schedule: db.schedule,
    quickReplies: db.quickReplies,
    stats: stats(),
  }));

  route('POST', '/api/admin/users', 'admin', ({ body }) => {
    const user = createUser(body, body.role === 'admin' ? 'admin' : 'staff');
    store.save();
    return { user: publicUser(user) };
  });

  route('PATCH', '/api/admin/users/:id', 'admin', ({ user: me, token, params, body }) => {
    const user = find(db.users, params[0], 'nhân viên');
    if (user.id === me.id && (body.active === false || (body.role && body.role !== 'admin'))) {
      throw fail(400, 'Không thể tự khóa hoặc tự hạ quyền của mình');
    }
    const draft = { ...user };
    saveUser(draft, body); // lỗi kiểm tra thì user gốc không đổi
    Object.assign(user, draft);
    const open = body.active === false && core.openRecord(db, user.id);
    if (open) open.out = Date.now(); // khóa tài khoản thì chốt giờ công luôn
    if (body.password || body.active === false || body.role) dropSessions(user.id, token);
    store.save();
    broadcast('refresh', {});
    return { user: publicUser(user) };
  });

  route('POST', '/api/admin/accounts', 'admin', ({ body }) => {
    const name = str(body.name, 60);
    if (!name) throw fail(400, 'Chưa đặt tên tài khoản Zalo');
    const account = { id: core.uid(), name, phone: str(body.phone, 20), color: color(body.color) };
    db.accounts.push(account);
    store.save();
    broadcast('refresh', {});
    return { account: publicAccount(account) };
  });

  const accountOf = (id) => find(db.accounts, id, 'tài khoản Zalo');
  route('POST', '/api/admin/accounts/:id/phone', 'admin', ({ params }) => {
    const account = accountOf(params[0]);
    zalo.disconnect(account.id); // hai đường cùng chạy sẽ nhận trùng và đá phiên web khác
    account.phoneKey ||= core.uid() + core.uid() + core.uid();
    store.save();
    return { key: account.phoneKey };
  });
  route('DELETE', '/api/admin/accounts/:id/phone', 'admin', ({ params }) => {
    const account = accountOf(params[0]);
    delete account.phoneKey;
    phoneSeen.delete(account.id);
    store.save();
    broadcast('refresh', {});
    return {};
  });
  route('POST', '/api/admin/accounts/:id/connect', 'admin', ({ params }) => {
    zalo.connect(accountOf(params[0]).id);
    return zalo.status(params[0]);
  });
  route('GET', '/api/admin/accounts/:id/connect', 'admin', ({ params }) => zalo.status(accountOf(params[0]).id));
  route('DELETE', '/api/admin/accounts/:id/connect', 'admin', ({ params }) => {
    zalo.disconnect(accountOf(params[0]).id);
    return {};
  });

  route('DELETE', '/api/admin/accounts/:id', 'admin', ({ params }) => {
    const account = find(db.accounts, params[0], 'tài khoản Zalo');
    const convs = new Set(db.conversations.filter((c) => c.accountId === account.id).map((c) => c.id));
    db.accounts.splice(db.accounts.indexOf(account), 1);
    zalo.disconnect(account.id);
    db.conversations = db.conversations.filter((c) => !convs.has(c.id));
    db.messages = db.messages.filter((m) => !convs.has(m.convId));
    for (const u of db.users) u.accountIds = u.accountIds.filter((id) => id !== account.id);
    store.save();
    broadcast('refresh', {});
    return {};
  });

  route('POST', '/api/admin/shifts', 'admin', ({ body }) => {
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    const name = str(body.name, 40);
    if (!name || !time.test(body.start) || !time.test(body.end)) throw fail(400, 'Cần tên ca, giờ bắt đầu và giờ kết thúc');
    const shift = { id: core.uid(), name, start: body.start, end: body.end, color: color(body.color) };
    db.shifts.push(shift);
    store.save();
    return { shift };
  });

  route('DELETE', '/api/admin/shifts/:id', 'admin', ({ params }) => {
    const shift = find(db.shifts, params[0], 'ca');
    db.shifts.splice(db.shifts.indexOf(shift), 1);
    db.schedule = db.schedule.filter((s) => s.shiftId !== shift.id);
    store.save();
    return {};
  });

  // Bật/tắt một nhân viên trong một ca của một ngày.
  route('POST', '/api/admin/schedule', 'admin', ({ body }) => {
    const user = find(db.users, body.userId, 'nhân viên');
    const shift = find(db.shifts, body.shiftId, 'ca');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) throw fail(400, 'Ngày không hợp lệ');
    const i = db.schedule.findIndex((s) => s.userId === user.id && s.shiftId === shift.id && s.date === body.date);
    if (i >= 0) db.schedule.splice(i, 1);
    else db.schedule.push({ id: core.uid(), userId: user.id, shiftId: shift.id, date: body.date });
    store.save();
    broadcast('refresh', {});
    return {};
  });

  route('PUT', '/api/admin/settings', 'admin', ({ body }) => {
    if (Array.isArray(body.quickReplies)) db.quickReplies = body.quickReplies.map((t) => str(t, 500)).filter(Boolean).slice(0, 30);
    store.save();
    broadcast('refresh', {});
    return {};
  });

  /* ---------- HTTP ---------- */
  async function readBody(req) {
    if (req.method === 'GET' || req.method === 'DELETE') return {};
    // Bắt buộc JSON để trang web lạ không gửi được form giả mạo.
    if (!String(req.headers['content-type']).startsWith('application/json')) throw fail(415, 'Cần gửi JSON');
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 100000) throw fail(413, 'Dữ liệu quá lớn');
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw fail(400, 'JSON không hợp lệ'); }
    if (!body || typeof body !== 'object') throw fail(400, 'JSON không hợp lệ');
    return body;
  }

  async function handle(req, res) {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (pathname === '/api/events') {
      const auth = userFromRequest(req);
      if (!auth) { res.writeHead(401).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const client = { res, userId: auth.user.id, token: auth.token };
      clients.add(client);
      req.on('close', () => clients.delete(client));
      return;
    }
    if (pathname.startsWith('/api/')) {
      let status = 200;
      let result;
      try {
        let match;
        const r = routes.find((x) => x.method === req.method && (match = x.regex.exec(pathname)));
        if (!r) throw fail(404, 'Không có đường dẫn này');
        const ctx = { req, res, params: match.slice(1), query: searchParams };
        if (r.access === 'phone') {
          const key = req.headers['x-device-key'];
          ctx.account = key && db.accounts.find((a) => a.phoneKey === key);
          if (!ctx.account) throw fail(401, 'Khóa thiết bị không đúng');
          const wasOnline = phoneOnline(ctx.account.id);
          phoneSeen.set(ctx.account.id, Date.now());
          if (!wasOnline) broadcast('zalo', { accountId: ctx.account.id, connected: true }, ctx.account.id);
        } else if (r.access !== 'public') {
          const auth = userFromRequest(req);
          if (!auth) throw fail(401, 'Chưa đăng nhập');
          if (r.access === 'admin' && auth.user.role !== 'admin') throw fail(403, 'Chỉ quản trị viên được dùng');
          Object.assign(ctx, auth);
        }
        ctx.body = await readBody(req);
        result = r.handler(ctx);
      } catch (e) {
        status = e.status || 500;
        if (status === 500) console.error(e);
        result = { error: status === 500 ? 'Lỗi máy chủ' : e.message };
      }
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
      return;
    }
    const target = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
    if (!target.startsWith(PUBLIC + path.sep)) { res.writeHead(403).end(); return; }
    fs.readFile(target, (err, data) => {
      if (err) { res.writeHead(404).end('Không tìm thấy'); return; }
      res.writeHead(200, { 'Content-Type': `${MIME[path.extname(target)] || 'application/octet-stream'}; charset=utf-8` });
      res.end(data);
    });
  }

  const listener = (req, res) => {
    handle(req, res).catch((e) => { console.error(e); res.destroy(); });
  };
  const server = tls ? https.createServer(tls, listener) : http.createServer(listener);

  const timers = [
    // Tin giao cho điện thoại mà không được xác nhận thì báo lỗi; điện thoại im lặng thì báo mất kết nối.
    setInterval(() => {
      for (const m of db.messages) {
        if (m.status !== 'queued' || Date.now() - m.at < 90000) continue;
        const conv = db.conversations.find((c) => c.id === m.convId);
        if (conv) finish(m, conv, 'failed', 'Điện thoại chưa xác nhận. Kiểm tra trên Zalo trước khi gửi lại.');
      }
      for (const [accountId] of phoneSeen) {
        if (phoneOnline(accountId)) continue;
        phoneSeen.delete(accountId);
        broadcast('zalo', { accountId, connected: isOnline(accountId) }, accountId);
      }
    }, 10000),
    setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000),
    setInterval(() => {
      try { store.flush(); core.backup(file); } catch (e) { console.error('Không sao lưu được dữ liệu:', e); }
    }, 3600000),
  ];

  function close() {
    timers.forEach(clearInterval);
    zalo.close();
    for (const c of clients) c.res.end();
    server.closeAllConnections();
    store.flush();
    return new Promise((resolve) => server.close(resolve));
  }

  return { server, store, close, restore: () => zalo.restore(db.accounts.map((a) => a.id)) };
}

module.exports = { createApp };

if (require.main === module) {
  const { TLS_CERT, TLS_KEY } = process.env;
  const tls = TLS_CERT && TLS_KEY ? { cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) } : null;
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  const app = createApp({ file: path.join(dataDir, 'db.json'), tls });
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  app.server.listen(port, host, () => {
    app.restore();
    console.log(`Đang chạy tại ${tls ? 'https' : 'http'}://localhost:${port}`);
    if (!tls && host !== '127.0.0.1') console.warn('CẢNH BÁO: đang mở cho mạng mà không có HTTPS, mật khẩu truyền đi không được mã hóa.');
  });
  process.on('SIGINT', () => app.close().then(() => process.exit(0)));
}
