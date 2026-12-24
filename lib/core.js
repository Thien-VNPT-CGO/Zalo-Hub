'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const uid = () => crypto.randomBytes(8).toString('hex');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, passHash: crypto.scryptSync(password, salt, 64).toString('hex') };
}
function checkPassword(user, password) {
  const { passHash } = hashPassword(password, user.salt);
  return crypto.timingSafeEqual(Buffer.from(passHash, 'hex'), Buffer.from(user.passHash, 'hex'));
}

const emptyDb = () => ({
  users: [], accounts: [], conversations: [], messages: [], schedule: [], attendance: [],
  shifts: [
    { id: 'sang', name: 'Ca sáng', start: '08:00', end: '12:00', color: '#f59e0b' },
    { id: 'chieu', name: 'Ca chiều', start: '12:00', end: '18:00', color: '#0ea5e9' },
    { id: 'toi', name: 'Ca tối', start: '18:00', end: '22:00', color: '#8b5cf6' },
  ],
  quickReplies: [
    'Dạ em chào anh/chị, em có thể hỗ trợ gì cho mình ạ?',
    'Anh/chị cho em xin số điện thoại và địa chỉ nhận hàng nhé.',
    'Dạ em kiểm tra và phản hồi mình ngay ạ.',
    'Em cảm ơn anh/chị đã ủng hộ shop ạ ❤️',
  ],
});

/** Kho dữ liệu JSON. file = null thì chỉ lưu trong bộ nhớ (dùng cho test). */
function openStore(file) {
  let db = emptyDb();
  if (file && fs.existsSync(file)) db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  let timer = null;
  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(db));
    fs.renameSync(file + '.tmp', file);
  }
  return { db, flush, save() { if (file && !timer) timer = setTimeout(flush, 200); } };
}

/* ---------- Sao lưu ---------- */
/** Mỗi ngày giữ một bản sao của file dữ liệu, tối đa `keep` ngày. */
function backup(file, keep = 30, now = new Date()) {
  if (!file || !fs.existsSync(file)) return;
  const dir = path.join(path.dirname(file), 'backup');
  const target = path.join(dir, `db-${ymd(now)}.json`);
  if (fs.existsSync(target)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(file, target);
  const old = fs.readdirSync(dir).filter((f) => /^db-[\d-]{10}\.json$/.test(f)).sort().slice(0, -keep);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
}

/* ---------- Chấm công ---------- */
const ymd = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const openRecord = (db, userId) => db.attendance.find((a) => a.userId === userId && !a.out) || null;

/** Giờ công trong khoảng [from, to). Lượt chưa ra ca tính đến hiện tại; lượt qua nửa đêm chỉ tính phần nằm trong khoảng. */
function timesheet(db, from, to, now = Date.now(), userId = null) {
  const records = [];
  const totals = new Map();
  for (const a of db.attendance) {
    if (userId && a.userId !== userId) continue;
    const start = Math.max(a.in, from);
    const end = Math.min(a.out ?? now, to);
    if (end <= start) continue;
    records.push({ ...a, ms: end - start });
    const t = totals.get(a.userId) || { userId: a.userId, ms: 0, sessions: 0, days: new Set() };
    t.ms += end - start;
    t.sessions += 1;
    t.days.add(ymd(new Date(start)));
    totals.set(a.userId, t);
  }
  return {
    records: records.sort((x, y) => y.in - x.in),
    totals: [...totals.values()].map((t) => ({ ...t, days: t.days.size })),
  };
}

/* ---------- Tin nhắn ---------- */
function addIncoming(db, account, { externalId, name, phone, text, messageId }, now = Date.now()) {
  let conv = db.conversations.find((c) => c.accountId === account.id && c.externalId === externalId);
  if (!conv) {
    conv = {
      id: uid(), accountId: account.id, externalId, name: name || externalId, phone: phone || '',
      tags: [], note: '', assigneeId: null, unread: 0, lastText: '', lastAt: now,
    };
    db.conversations.push(conv);
  }
  if (messageId) {
    const dup = db.messages.find((m) => m.convId === conv.id && m.externalId === messageId);
    if (dup) return { conv, message: dup, duplicate: true };
  }
  const message = { id: uid(), convId: conv.id, dir: 'in', text, at: now, externalId: messageId || null };
  db.messages.push(message);
  Object.assign(conv, { unread: conv.unread + 1, lastText: text, lastAt: now });
  return { conv, message, duplicate: false };
}

/** Tin được trả lời ngoài web (trên điện thoại). Chỉ ghi vào hội thoại khách đã có. */
function addFromPhone(db, accountId, { externalId, messageId, text }, now = Date.now()) {
  const conv = db.conversations.find((c) => c.accountId === accountId && c.externalId === externalId);
  if (!conv) return null;
  const mine = db.messages.filter((m) => m.convId === conv.id && m.dir === 'out');
  if (mine.some((m) => m.externalId === messageId)) return null;
  // Tin vừa gửi từ web có thể dội về trước khi có mã tin: gắn mã, không tạo bản thứ hai.
  const pending = mine.find((m) => m.status === 'sending' && !m.externalId && m.text === text);
  if (pending) { pending.externalId = messageId; return null; }
  const message = { id: uid(), convId: conv.id, dir: 'out', text, at: now, userId: null, status: 'sent', externalId: messageId };
  db.messages.push(message);
  Object.assign(conv, { unread: 0, lastText: text, lastAt: now });
  return { conv, message };
}

function addOutgoing(db, conv, user, text, status, now = Date.now()) {
  const message = { id: uid(), convId: conv.id, dir: 'out', text, at: now, userId: user.id, status };
  db.messages.push(message);
  Object.assign(conv, { unread: 0, lastText: text, lastAt: now });
  if (!conv.assigneeId) conv.assigneeId = user.id;
  return message;
}

module.exports = {
  uid, hashPassword, checkPassword, openStore, openRecord, timesheet, backup, addIncoming, addFromPhone, addOutgoing, ymd,
};
