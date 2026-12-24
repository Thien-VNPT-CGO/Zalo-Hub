'use strict';
/* Đăng nhập, khung ứng dụng và màn hình chat. */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (name) => name.trim().split(/\s+/).slice(-2).map((w) => w[0]).join('').toUpperCase();
const avatar = (name, color, cls = '') => `<span class="avatar ${cls}" style="--c:${esc(color)}">${esc(initials(name))}</span>`;
const clock = (t) => new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
const duration = (ms) => `${Math.floor(ms / 3600000)} giờ ${String(Math.floor(ms / 60000) % 60).padStart(2, '0')} phút`;
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateTime = (t) => new Date(t).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const EMOJI = ['😊', '😄', '❤️', '👍', '🙏', '🎉', '🔥', '📦', '🚚', '✅'];

const state = { data: null, view: 'chat', account: 'all', filter: 'all', search: '', activeId: null, messages: [], drafts: {}, month: null };
let events = null;

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.data) showAuth(false);
    throw new Error(data.error || 'Không kết nối được máy chủ');
  }
  return data;
}
const oops = (e) => Notify.toast({ title: 'Chưa thực hiện được', body: e.message, color: '#ef4444' });

/* ---------- Đăng nhập ---------- */
function showAuth(setup) {
  events?.close();
  events = null;
  state.data = null;
  $('#modal').close();
  $('#root').innerHTML = `
    <main class="auth">
      <div class="orb o1"></div><div class="orb o2"></div><div class="orb o3"></div>
      <form class="card auth-card">
        <div class="logo">Z</div>
        <h1>ZaloHub</h1>
        <p>${setup ? 'Tạo tài khoản quản trị đầu tiên' : 'Một hộp thư cho mọi tài khoản Zalo'}</p>
        ${setup ? '<label>Họ tên<input name="name" required maxlength="60"></label>' : ''}
        <label>Tên đăng nhập<input name="username" required autocomplete="username"></label>
        <label>Mật khẩu<input name="password" type="password" required minlength="${setup ? 8 : 1}" autocomplete="current-password"></label>
        <div class="error" role="alert"></div>
        <button class="btn primary">${setup ? 'Tạo và vào hệ thống' : 'Đăng nhập'}</button>
      </form>
    </main>`;
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    Notify.askPermission();
    try {
      await api(setup ? '/api/setup' : '/api/login', 'POST', Object.fromEntries(new FormData(e.target)));
      await enter();
    } catch (err) {
      $('.error').textContent = err.message;
      $('.auth-card').animate([{ translate: '-8px' }, { translate: '8px' }, { translate: '0' }], { duration: 250 });
    }
  };
}

/* ---------- Khung ứng dụng ---------- */
// Hội thoại thay đổi trong lúc đang tải phải được áp lại, nếu không bản chụp cũ sẽ ghi đè mất.
const loading = new Set();

async function load() {
  const changed = new Map();
  loading.add(changed);
  try {
    state.data = await api('/api/bootstrap');
  } finally {
    loading.delete(changed);
  }
  if (!chatLocked()) changed.forEach(upsertConversation);
  const { accounts, conversations } = state.data;
  if (state.account !== 'all' && !accounts.some((a) => a.id === state.account)) state.account = 'all';
  if (!conversations.some((c) => c.id === state.activeId)) state.activeId = null;
}

async function enter() {
  state.view = 'chat';
  state.account = 'all';
  state.activeId = null;
  await load();
  renderShell();
  connect();
}

function connect() {
  events?.close();
  events = new EventSource('/api/events');
  let lost = false;
  // Mỗi lần nối được (kể cả lần đầu) đều tải lại để không sót tin đến trong lúc chưa nối.
  events.onopen = () => { lost = false; refresh(); };
  events.onerror = async () => {
    if (lost) return;
    lost = true;
    const status = await fetch('/api/status').then((r) => r.json()).catch(() => null);
    if (status && !status.user && state.data) showAuth(false);
  };
  events.addEventListener('message', (e) => onMessage(JSON.parse(e.data)));
  events.addEventListener('conversation', (e) => {
    upsertConversation(JSON.parse(e.data));
    renderChatParts();
  });
  events.addEventListener('status', (e) => {
    const { id, status, error } = JSON.parse(e.data);
    const m = state.messages.find((x) => x.id === id);
    if (m) { Object.assign(m, { status, error }); renderMessages(); }
  });
  events.addEventListener('refresh', () => refresh());
  events.addEventListener('zalo', (e) => {
    const { accountId, connected } = JSON.parse(e.data);
    const account = state.data?.accounts.find((a) => a.id === accountId);
    if (!account) return;
    account.connected = connected;
    const conv = state.data.conversations.find((c) => c.id === state.activeId);
    if (conv?.accountId === accountId && $('.offline')) $('.offline').hidden = connected;
  });
  events.addEventListener('attendance', (e) => {
    if (!state.data) return;
    if (JSON.parse(e.data).userId === state.data.me.id) refresh();
    else if (state.view === 'admin' && !$('#modal').open) Admin.refreshHours().catch(oops);
  });
}

async function refresh() {
  try {
    await load();
    if (state.view === 'admin' && state.data.me.role === 'admin') return renderShell();
    state.view = state.view === 'admin' ? 'chat' : state.view;
    renderShell();
    if (state.activeId) await openConversation(state.activeId);
  } catch (e) { oops(e); }
}

function upsertConversation(conv) {
  loading.forEach((changed) => changed.set(conv.id, conv));
  const list = state.data.conversations;
  const i = list.findIndex((c) => c.id === conv.id);
  const before = list[i]?.assigneeId;
  if (i >= 0) list[i] = conv;
  else list.push(conv);
  // Đồng bộ ô "Người phụ trách" đang mở, tránh lưu đè giá trị cũ.
  const select = $('#assignee');
  if (select && conv.id === state.activeId && before !== conv.assigneeId) select.value = conv.assigneeId || '';
}

function onMessage({ conversation, message }) {
  if (!state.data) return;
  upsertConversation(conversation);
  const viewing = state.view === 'chat' && state.activeId === conversation.id;
  if (viewing && !state.messages.some((m) => m.id === message.id)) {
    state.messages.push(message);
    renderMessages();
    if (message.dir === 'in' && !document.hidden) markRead(conversation);
  }
  renderChatParts();
  if (message.dir === 'in') {
    const account = state.data.accounts.find((a) => a.id === conversation.accountId);
    if (!account) return;
    Notify.incoming({ name: conversation.name, text: message.text, account, onClick: () => goTo(conversation.id) });
    $(`.conv[data-id="${conversation.id}"]`)?.classList.add('ping');
  }
}

function goTo(id) {
  if (!state.data) return;
  state.view = 'chat';
  state.account = 'all';
  state.filter = 'all';
  state.search = '';
  renderShell();
  openConversation(id).catch(oops);
}

function markRead(conv) {
  conv.unread = 0;
  api(`/api/conversations/${conv.id}`, 'PATCH', { read: true }).catch(oops);
}

function renderShell() {
  const { me, checkedIn } = state.data;
  $('#root').innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand"><span class="logo sm">Z</span><b>ZaloHub</b></div>
        <nav>
          <button data-view="chat">💬 Tin nhắn</button>
          <button data-view="schedule">⏱️ Ca của tôi</button>
          ${me.role === 'admin' ? '<button data-view="admin">⚙️ Quản trị</button>' : ''}
        </nav>
        <div class="spacer"></div>
        <span class="shift-chip ${checkedIn ? 'on' : ''}" id="timer"></span>
        <button class="btn ${checkedIn ? 'warn' : 'success'}" id="attend">${checkedIn ? '⏹ Ra ca' : '▶ Vào ca'}</button>
        <button class="icon" id="mute" title="Bật/tắt âm báo">${Notify.muted ? '🔕' : '🔔'}</button>
        <button class="icon" id="theme" title="Giao diện sáng/tối">🌓</button>
        <button id="account" title="Đổi mật khẩu">${avatar(me.name, me.color)}</button>
        <button class="btn ghost" id="logout">Thoát</button>
      </header>
      <section id="view"></section>
    </div>`;
  $$('nav button').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === state.view);
    b.onclick = () => { state.view = b.dataset.view; renderShell(); if (state.view === 'chat' && state.activeId) openConversation(state.activeId).catch(oops); };
  });
  tick();
  $('#account').onclick = changePassword;
  $('#attend').onclick = async (e) => {
    const out = !!state.data.checkedIn;
    if (out && !confirm(`Kết thúc ca? Bạn đã làm ${duration(Date.now() - state.data.checkedIn.in)}.`)) return;
    e.currentTarget.disabled = true;
    try {
      await api('/api/attendance', 'POST', { action: out ? 'out' : 'in' });
      await load(); // mở hoặc khóa danh sách hội thoại theo trạng thái ca
      if (out) $('#toasts').replaceChildren();
      renderShell();
      if (state.view === 'chat' && state.activeId) await openConversation(state.activeId);
    } catch (err) { oops(err); }
  };
  $('#mute').onclick = (e) => { e.currentTarget.textContent = Notify.toggleMute() ? '🔕' : '🔔'; };
  $('#theme').onclick = () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  };
  $('#logout').onclick = async () => {
    if (state.data.checkedIn && !confirm('Bạn chưa bấm Ra ca, giờ làm vẫn tiếp tục được tính. Vẫn thoát?')) return;
    try { await api('/api/logout', 'POST', {}); showAuth(false); } catch (e) { oops(e); }
  };
  if (state.view === 'chat') renderChat();
  else if (state.view === 'admin') Admin.render($('#view')).catch(oops);
  else renderMyShifts().catch(oops);
}

function changePassword() {
  const modal = $('#modal');
  modal.innerHTML = `<form class="card"><h2>Đổi mật khẩu</h2>
    <label>Mật khẩu hiện tại<input name="current" type="password" required autocomplete="current-password"></label>
    <label>Mật khẩu mới (ít nhất 8 ký tự)<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
    <div class="error"></div>
    <div class="actions"><button type="button" class="btn ghost" data-close>Hủy</button><button class="btn primary">Lưu</button></div></form>`;
  $('[data-close]', modal).onclick = () => modal.close();
  $('form', modal).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/password', 'POST', Object.fromEntries(new FormData(e.target)));
      modal.close();
      Notify.toast({ title: 'Đã đổi mật khẩu', body: 'Các thiết bị khác đã bị đăng xuất', color: '#10b981' });
    } catch (err) { $('.error', modal).textContent = err.message; }
  };
  modal.showModal();
}

/** Đồng hồ đếm giờ của ca đang làm trên thanh trên cùng. */
function tick() {
  const el = $('#timer');
  if (!el || !state.data) return;
  const since = state.data.checkedIn?.in;
  if (!since) { el.textContent = 'Chưa vào ca'; return; }
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  el.textContent = `Đang làm ${[s / 3600, (s / 60) % 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':')}`;
}
setInterval(tick, 1000);

async function renderMyShifts() {
  const now = new Date();
  state.month ||= isoDay(now).slice(0, 7);
  const [y, m] = state.month.split('-').map(Number);
  const today = isoDay(now);
  const monday = isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)));
  const sheet = (from, to) => api(`/api/timesheet?mine=1&from=${from}&to=${to}`);
  const [day, week, month, plan] = await Promise.all([
    sheet(today, today), sheet(monday, today),
    sheet(`${state.month}-01`, isoDay(new Date(y, m, 0))), api('/api/my-schedule'),
  ]);
  if (state.view !== 'schedule') return;
  const stat = (t, label, color) => `<div class="card stat" style="--c:${color}"><b>${duration(t.totals[0]?.ms || 0)}</b><span>${label}</span></div>`;
  const history = month.records.map((r) => `<tr><td>${dateTime(r.in)}</td>
    <td>${r.out ? dateTime(r.out) : '<span class="tag" style="--c:#10b981">Đang làm</span>'}</td>
    <td>${duration(r.ms)}${r.editedAt ? ' <span class="tag" style="--c:#f59e0b">Admin đã sửa</span>' : ''}</td></tr>`).join('');
  const planned = plan.schedule.sort((a, b) => a.date.localeCompare(b.date)).map((s) => {
    const shift = plan.shifts.find((x) => x.id === s.shiftId);
    return `<tr><td>${new Date(s.date + 'T00:00').toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit' })}</td>
      <td><span class="tag" style="--c:${esc(shift.color)}">${esc(shift.name)}</span></td><td>${shift.start} – ${shift.end}</td></tr>`;
  }).join('');
  $('#view').innerHTML = `<div class="page">
    <div class="stats hours">${stat(day, 'Hôm nay', '#6366f1')}${stat(week, 'Tuần này', '#10b981')}${stat(month, `Tháng ${m}/${y}`, '#ec4899')}</div>
    <div class="card"><div class="head"><h2>Lịch sử vào ca / ra ca</h2><input type="month" id="month" value="${state.month}" style="width:auto"></div>
      <table><thead><tr><th>Vào ca</th><th>Ra ca</th><th>Số giờ</th></tr></thead><tbody>${history || '<tr><td colspan="3">Chưa có lượt nào.</td></tr>'}</tbody></table></div>
    <div class="card"><h2>Lịch được xếp</h2>
      <table><thead><tr><th>Ngày</th><th>Ca</th><th>Giờ</th></tr></thead><tbody>${planned || '<tr><td colspan="3">Chưa được xếp ca.</td></tr>'}</tbody></table></div></div>`;
  $('#month').onchange = (e) => { state.month = e.target.value || null; renderMyShifts().catch(oops); };
}

/* ---------- Chat ---------- */
const chatLocked = () => state.data.me.role !== 'admin' && !state.data.checkedIn;

function renderChat() {
  if (chatLocked()) {
    $('#view').innerHTML = `<div class="locked"><div class="card">
      <div class="bubble-art">🔒</div><h2>Tin nhắn đang khóa</h2>
      <p class="muted">Bấm Vào ca để xem và trả lời tin nhắn của khách.</p>
      <button class="btn success" id="unlock">▶ Vào ca</button></div></div>`;
    $('#unlock').onclick = () => $('#attend').click();
    return;
  }
  $('#view').innerHTML = `
    <div class="chat">
      <aside class="rail" id="rail"></aside>
      <aside class="list">
        <input id="search" type="search" placeholder="Tìm khách, số điện thoại, nội dung…" value="${esc(state.search)}">
        <div class="tabs">
          <button data-f="all">Tất cả</button><button data-f="unread">Chưa đọc</button><button data-f="mine">Của tôi</button>
        </div>
        <div id="convs"></div>
      </aside>
      <main class="thread" id="thread"><div class="empty"><div class="bubble-art">💬</div><h3>Chọn một hội thoại để bắt đầu</h3><p>Tin nhắn mới sẽ tự hiện ở đây.</p></div></main>
      <aside class="info" id="info"></aside>
    </div>`;
  $('#search').oninput = (e) => { state.search = e.target.value; renderList(); };
  $$('.tabs button').forEach((b) => (b.onclick = () => { state.filter = b.dataset.f; renderList(); }));
  renderChatParts();
}

function renderChatParts() {
  if (state.view !== 'chat' || !state.data || chatLocked()) return;
  renderRail();
  renderList();
}

function renderRail() {
  const { accounts, conversations } = state.data;
  const unread = (id) => conversations.filter((c) => id === 'all' || c.accountId === id).reduce((n, c) => n + c.unread, 0);
  const item = (id, label, color, text) => {
    const n = unread(id);
    return `<button class="rail-item ${state.account === id ? 'active' : ''} ${n ? 'has-new' : ''}" data-id="${id}" title="${esc(label)}">
      <span class="avatar" style="--c:${esc(color)}">${esc(text)}</span>${n ? `<em>${n > 99 ? '99+' : n}</em>` : ''}<small>${esc(label.replace(/^Zalo\s+/i, ''))}</small></button>`;
  };
  $('#rail').innerHTML = item('all', 'Tất cả', '#6366f1', '∑') + accounts.map((a) => item(a.id, a.name, a.color, initials(a.name))).join('');
  $$('.rail-item').forEach((b) => (b.onclick = () => { state.account = b.dataset.id; renderChatParts(); }));
}

function renderList() {
  const { conversations, accounts, me, users } = state.data;
  const q = state.search.toLowerCase();
  const rows = conversations
    .filter((c) => state.account === 'all' || c.accountId === state.account)
    .filter((c) => state.filter !== 'unread' || c.unread)
    .filter((c) => state.filter !== 'mine' || c.assigneeId === me.id)
    .filter((c) => !q || `${c.name} ${c.phone} ${c.lastText} ${c.tags.join(' ')}`.toLowerCase().includes(q))
    .sort((a, b) => b.lastAt - a.lastAt);
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.f === state.filter));
  $('#convs').innerHTML = rows.map((c) => {
    const account = accounts.find((a) => a.id === c.accountId);
    const owner = users.find((u) => u.id === c.assigneeId);
    return `<button class="conv ${c.id === state.activeId ? 'active' : ''} ${c.unread ? 'unread' : ''}" data-id="${c.id}" style="--c:${esc(account.color)}">
      ${avatar(c.name, account.color)}
      <span class="conv-body">
        <span class="row"><b>${esc(c.name)}</b><time>${clock(c.lastAt)}</time></span>
        <span class="row"><span class="preview">${esc(c.lastText)}</span>${c.unread ? `<em>${c.unread}</em>` : ''}</span>
        <span class="row meta"><span class="tag" style="--c:${esc(account.color)}">${esc(account.name)}</span>${owner ? `<span>👤 ${esc(owner.name)}</span>` : ''}</span>
      </span></button>`;
  }).join('') || '<p class="muted center">Không có hội thoại nào.</p>';
  $$('.conv').forEach((b) => (b.onclick = () => openConversation(b.dataset.id).catch(oops)));
}

async function openConversation(id) {
  state.activeId = id;
  const { messages, connected } = await api(`/api/conversations/${id}/messages`);
  if (state.activeId !== id || state.view !== 'chat') return;
  // Giữ lại tin vừa đến qua luồng sự kiện trong lúc đang tải lịch sử.
  const late = state.messages.filter((m) => m.convId === id && !messages.some((x) => x.id === m.id));
  state.messages = [...messages, ...late];
  const conv = state.data.conversations.find((c) => c.id === id);
  if (conv.unread) markRead(conv);
  renderThread(conv, connected);
  renderInfo(conv);
  renderChatParts();
}

function renderThread(conv, connected) {
  const { accounts, quickReplies } = state.data;
  const account = accounts.find((a) => a.id === conv.accountId);
  $('#thread').innerHTML = `
    <header class="thread-head">
      ${avatar(conv.name, account.color)}
      <div><b>${esc(conv.name)}</b><small>${esc(conv.phone)} · nhắn đến <span style="color:${esc(account.color)}">${esc(account.name)}</span></small></div>
    </header>
    <div class="offline" ${connected ? 'hidden' : ''}>⚠️ Tài khoản Zalo này chưa kết nối, chưa gửi được tin.</div>
    <div class="messages" id="messages"></div>
    <footer class="composer">
      <div class="quick">${quickReplies.map((t, i) => `<button type="button" data-q="${i}" title="${esc(t)}">⚡ ${esc(t)}</button>`).join('')}</div>
      <div class="emoji">${EMOJI.map((x) => `<button type="button">${x}</button>`).join('')}</div>
      <form>
        <textarea rows="2" maxlength="2000" placeholder="Nhập tin nhắn… (Enter để gửi, Shift+Enter xuống dòng)"></textarea>
        <button class="btn primary">Gửi ➤</button>
      </form>
    </footer>`;
  const box = $('#thread textarea');
  box.value = state.drafts[conv.id] || '';
  box.oninput = () => { state.drafts[conv.id] = box.value; };
  const insert = (text) => {
    box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
    box.oninput();
    box.focus();
  };
  $$('.quick button').forEach((b) => (b.onclick = () => insert(quickReplies[b.dataset.q])));
  $$('.emoji button').forEach((b) => (b.onclick = () => insert(b.textContent)));
  let sending = false;
  $('#thread form').onsubmit = async (e) => {
    e.preventDefault();
    const text = box.value.trim();
    if (!text || sending) return;
    sending = true;
    try {
      const { message } = await api(`/api/conversations/${conv.id}/messages`, 'POST', { text });
      box.value = '';
      delete state.drafts[conv.id];
      if (state.activeId === conv.id && !state.messages.some((m) => m.id === message.id)) {
        state.messages.push(message);
        renderMessages();
      }
    } catch (err) { oops(err); }
    sending = false;
  };
  box.onkeydown = (e) => {
    // isComposing: không gửi khi bộ gõ tiếng Việt đang ghép chữ
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('#thread form').requestSubmit();
    }
  };
  renderMessages();
  box.focus();
}

function renderMessages() {
  const el = $('#messages');
  if (!el) return;
  const shown = new Set($$('.msg', el).map((m) => m.dataset.id));
  const label = { queued: '🕓 chờ điện thoại gửi', sending: '🕓 đang gửi', sent: '✓ đã gửi', failed: '⚠️ gửi lỗi' };
  let day = '';
  el.innerHTML = state.messages.map((m) => {
    const d = new Date(m.at).toLocaleDateString('vi-VN');
    const divider = d === day ? '' : `<div class="day">${(day = d)}</div>`;
    const sender = state.data.users.find((u) => u.id === m.userId);
    return `${divider}<div class="msg ${m.dir} ${shown.size && !shown.has(m.id) ? 'new' : ''}" data-id="${m.id}">
      <p>${esc(m.text)}</p><small>${clock(m.at)}${m.dir === 'out' ? ` · ${esc(sender?.name || 'Từ điện thoại')} · ${label[m.status]}${m.status === 'failed' && m.error ? `: ${esc(m.error)}` : ''}` : ''}</small></div>`;
  }).join('');
  el.scrollTop = el.scrollHeight;
}

function renderInfo(conv) {
  const { users } = state.data;
  $('#info').innerHTML = `
    <div class="center">${avatar(conv.name, '#6366f1', 'lg')}<h3>${esc(conv.name)}</h3><p class="muted">${esc(conv.phone)}</p></div>
    <label>Người phụ trách<select id="assignee"><option value="">— Chưa phân công —</option>
      ${users.map((u) => `<option value="${u.id}" ${u.id === conv.assigneeId ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
    <label>Nhãn (cách nhau bằng dấu phẩy)<input id="tags" value="${esc(conv.tags.join(', '))}" placeholder="VIP, Đã chốt đơn"></label>
    <label>Ghi chú về khách<textarea id="note" rows="6" maxlength="2000">${esc(conv.note)}</textarea></label>
    <button class="btn primary" id="save-info">Lưu thông tin</button>`;
  $('#save-info').onclick = async () => {
    try {
      const { conversation } = await api(`/api/conversations/${conv.id}`, 'PATCH', {
        assigneeId: $('#assignee').value, tags: $('#tags').value.split(','), note: $('#note').value,
      });
      upsertConversation(conversation);
      renderChatParts();
      Notify.toast({ title: 'Đã lưu', body: conversation.name, color: '#10b981' });
    } catch (e) { oops(e); }
  };
}

/* ---------- Khởi động ---------- */
document.documentElement.dataset.theme = localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
addEventListener('DOMContentLoaded', async () => {
  try {
    const status = await api('/api/status');
    if (status.user) await enter();
    else showAuth(status.needsSetup);
  } catch (e) { oops(e); }
});
