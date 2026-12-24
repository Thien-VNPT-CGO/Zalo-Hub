'use strict';
/*
 * Kết nối tài khoản Zalo cá nhân bằng mã QR qua thư viện không chính thức zca-js.
 * Zalo có thể khóa tài khoản dùng cách này.
 */
const fs = require('node:fs');
const path = require('node:path');

// Giá trị cố định theo thư viện: kiểu hội thoại 1-1, mã sự kiện và mã đóng kết nối.
const USER_THREAD = 0;
const QR = { generated: 0, expired: 1, scanned: 2, declined: 3, login: 4 };
const MANUAL = 1000;
const TAKEN = [3000, 3003];

/** Chỉ hỗ trợ chữ; ảnh, tệp, sticker hiện thành dòng nhắc để nhân viên không bỏ sót khách. */
const textOf = (content) => (typeof content === 'string'
  ? content.slice(0, 4000)
  : '[Ảnh, tệp hoặc nội dung chưa hỗ trợ. Xem trên điện thoại]');

function createZalo({ dir = null, Zalo, onIncoming, onSelf, onState, onIdentity }) {
  const links = new Map(); // accountId -> { state, qr, name, error, api, abort, timer, tries }

  const fileOf = (id) => dir && path.join(dir, `${id}.json`);
  const memory = new Map();
  const saved = (id) => {
    if (!dir) return memory.get(id) || null;
    try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { return null; }
  };
  const save = (id, credentials) => {
    if (!dir) return void memory.set(id, credentials);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileOf(id), JSON.stringify(credentials), { mode: 0o600 });
  };
  const forget = (id) => {
    memory.delete(id);
    if (dir) fs.rmSync(fileOf(id), { force: true });
  };

  const client = () => {
    const Library = Zalo || require('zca-js').Zalo;
    // selfListen: nhận cả tin trả lời từ điện thoại để lịch sử không bị thiếu.
    return new Library({ selfListen: true, logging: false, checkUpdate: false });
  };

  const status = (id) => {
    const link = links.get(id);
    return link
      ? { state: link.state, qr: link.qr, name: link.name, error: link.error }
      : { state: 'idle', qr: null, name: null, error: null };
  };

  function set(id, link, patch) {
    if (links.get(id) !== link) return; // lượt kết nối cũ, bỏ qua
    Object.assign(link, patch);
    onState(id, link.state);
  }

  function close(link) {
    clearTimeout(link.timer);
    try { link.abort?.(); } catch { /* lượt quét đã kết thúc */ }
    try { link.api?.listener.stop(); } catch { /* chưa mở luồng nghe */ }
  }

  function begin(id, patch) {
    const old = links.get(id);
    if (old) close(old);
    const link = { state: 'connecting', qr: null, name: null, error: null, tries: old?.tries || 0, ...patch };
    links.set(id, link);
    onState(id, link.state);
    return link;
  }

  function attach(id, link, api) {
    if (links.get(id) !== link) return void api.listener.stop();
    const problem = onIdentity(id, String(api.getOwnId()));
    if (problem) {
      forget(id);
      return set(id, link, { state: 'error', qr: null, error: problem });
    }
    link.api = api;
    const current = () => links.get(id) === link;
    api.listener.on('connected', () => { link.tries = 0; set(id, link, { state: 'connected', qr: null, error: null }); });
    api.listener.on('disconnected', () => set(id, link, { state: 'connecting' }));
    api.listener.on('error', (e) => console.error('Zalo:', e?.message || e));
    api.listener.on('closed', (code) => {
      if (!current() || code === MANUAL) return;
      if (TAKEN.includes(code)) {
        return set(id, link, { state: 'error', error: 'Phiên bị ngắt vì tài khoản được mở trên Zalo Web hoặc bị đăng xuất. Hãy kết nối lại.' });
      }
      retry(id, link, 'Mất kết nối, đang thử lại.');
    });
    api.listener.on('message', (m) => {
      if (!current() || m.type !== USER_THREAD) return;
      const data = {
        externalId: String(m.threadId),
        messageId: String(m.data.msgId),
        text: textOf(m.data.content),
        name: m.isSelf ? '' : String(m.data.dName || '').slice(0, 80),
      };
      try { (m.isSelf ? onSelf : onIncoming)(id, data); } catch (e) { console.error('Không lưu được tin Zalo:', e); }
    });
    api.listener.start({ retryOnClose: true });
  }

  function retry(id, link, reason) {
    set(id, link, { state: 'error', error: reason });
    const wait = Math.min(5000 * 2 ** link.tries, 300000);
    link.tries += 1;
    link.timer = setTimeout(() => { if (links.get(id) === link) resume(id); }, wait);
    link.timer.unref?.();
  }

  /** Đăng nhập lại bằng phiên đã lưu (khi khởi động hoặc mất mạng). */
  async function resume(id) {
    const credentials = saved(id);
    if (!credentials) return;
    const link = begin(id);
    try {
      attach(id, link, await client().login(credentials));
    } catch (e) {
      console.error('Zalo đăng nhập lại lỗi:', e?.message || e);
      retry(id, link, 'Chưa đăng nhập lại được. Nếu kéo dài, hãy quét mã QR mới.');
    }
  }

  /** Bắt đầu một lượt quét QR mới. Trạng thái và ảnh QR đọc qua status(). */
  function connect(id) {
    const link = begin(id, { tries: 0 });
    const onQr = (event) => {
      if (links.get(id) !== link) return void event.actions?.abort();
      if (event.actions) link.abort = event.actions.abort;
      if (event.type === QR.generated) set(id, link, { state: 'qr', qr: `data:image/png;base64,${event.data.image}` });
      else if (event.type === QR.scanned) set(id, link, { state: 'scanned', qr: null, name: event.data.display_name });
      else if (event.type === QR.expired || event.type === QR.declined) {
        set(id, link, {
          state: 'error', qr: null,
          error: event.type === QR.expired ? 'Mã QR đã hết hạn.' : 'Bạn đã từ chối đăng nhập trên điện thoại.',
        });
        link.abort = null;
        event.actions.abort();
      } else if (event.type === QR.login) {
        save(id, { cookie: event.data.cookie, imei: event.data.imei, userAgent: event.data.userAgent });
      }
    };
    client().loginQR({}, onQr).then(
      (api) => { link.abort = null; attach(id, link, api); },
      (e) => {
        if (links.get(id) !== link || link.state === 'error') return;
        console.error('Zalo quét QR lỗi:', e?.message || e);
        set(id, link, { state: 'error', qr: null, error: 'Không kết nối được tới Zalo. Hãy thử lại.' });
      },
    );
  }

  /** Ngắt và xóa phiên đăng nhập đã lưu. */
  function disconnect(id) {
    const link = links.get(id);
    if (link) close(link);
    links.delete(id);
    forget(id);
    onState(id, 'idle');
  }

  async function send(id, externalId, text) {
    const link = links.get(id);
    if (link?.state !== 'connected') throw new Error('Tài khoản Zalo chưa kết nối');
    const result = await link.api.sendMessage(text, externalId, USER_THREAD);
    return result?.message ? String(result.message.msgId) : null;
  }

  return {
    status,
    connect,
    disconnect,
    send,
    connected: (id) => links.get(id)?.state === 'connected',
    restore: (ids) => ids.forEach((id) => resume(id)),
    close() {
      for (const link of links.values()) close(link);
      links.clear();
    },
  };
}

module.exports = { createZalo };
