'use strict';
/*
 * Chỉ giữ cấu trúc trang: tên thẻ, class, id, tên thuộc tính.
 * Mọi chữ và giá trị thuộc tính khác được thay bằng ký hiệu trước khi lưu.
 */
(() => {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'SVG', 'NOSCRIPT', 'IFRAME', 'CANVAS']);

  // Chữ -> a, số -> 9: còn thấy được dạng dữ liệu nhưng không đọc được nội dung.
  const mask = (value) => String(value).slice(0, 40).replace(/\p{L}/gu, 'a').replace(/\p{N}/gu, '9');
  // class và id là tên do lập trình viên đặt; chỉ che các dãy số dài (mã người dùng, số điện thoại).
  const maskName = (value) => String(value).slice(0, 120).replace(/\d{3,}/g, '999');

  function skeleton(node, depth = 0, out = []) {
    const tag = node.tagName.toUpperCase();
    let line = `${'  '.repeat(depth)}${tag.toLowerCase()}`;
    for (const { name, value } of node.attributes) {
      if (name === 'class' || name === 'id') line += ` ${name}="${maskName(value)}"`;
      else if (name === 'role' || name === 'type' || name === 'contenteditable') line += ` ${name}="${value.slice(0, 20)}"`;
      else if (name.startsWith('data-') || name.startsWith('anim-')) line += ` ${name}="${mask(value)}"`;
      else line += ` ${name}`;
    }
    const chars = [...node.childNodes].filter((c) => c.nodeType === 3).reduce((n, c) => n + c.textContent.trim().length, 0);
    if (chars) line += ` [chữ:${chars}]`;
    out.push(line);
    if (!SKIP.has(tag) && depth < 30) {
      // Danh sách dài: 6 phần tử đầu và 6 phần tử cuối là đủ để hiểu cấu trúc.
      const kids = [...node.childNodes].filter((c) => c.nodeType === 1);
      const shown = kids.length > 14 ? [...kids.slice(0, 6), null, ...kids.slice(-6)] : kids;
      for (const kid of shown) {
        if (kid) skeleton(kid, depth + 1, out);
        else out.push(`${'  '.repeat(depth + 1)}… bỏ ${kids.length - 12} phần tử`);
      }
    }
    return out;
  }

  if (typeof module !== 'undefined') { module.exports = { skeleton }; return; }

  const button = document.createElement('button');
  button.textContent = '🔍 Dò giao diện';
  button.style.cssText = 'position:fixed;right:16px;bottom:90px;z-index:2147483647;padding:10px 14px;border:0;border-radius:10px;background:#6366f1;color:#fff;font:600 14px sans-serif;cursor:pointer';
  // Hiện kết quả ngay trên trang để xem trước và sao chép, không phụ thuộc việc tải file.
  button.onclick = () => {
    button.remove();
    const text = skeleton(document.body).join('\n');
    const panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;inset:5%;z-index:2147483647;display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:12px;background:#1e2038;color:#fff;font:14px sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.5)';
    const title = document.createElement('b');
    title.textContent = `Khung trang đã che chữ (${text.length.toLocaleString('vi-VN')} ký tự)`;
    const area = document.createElement('textarea');
    area.readOnly = true;
    area.value = text;
    area.style.cssText = 'flex:1;width:100%;background:#fff;color:#000;font:11px monospace;white-space:pre';
    const row = document.createElement('div');
    const make = (label, onClick) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'margin-right:8px;padding:9px 16px;border:0;border-radius:8px;background:#6366f1;color:#fff;font:600 14px sans-serif;cursor:pointer';
      b.onclick = () => onClick(b);
      row.append(b);
    };
    make('📋 Sao chép tất cả', (b) => {
      area.select();
      const ok = document.execCommand('copy');
      b.textContent = ok ? '✅ Đã sao chép' : 'Bấm Ctrl+C để sao chép';
    });
    make('📤 Gửi vào dự án', (b) => {
      b.textContent = 'Đang gửi…';
      chrome.runtime.sendMessage(text, (ok) => { b.textContent = ok ? '✅ Đã gửi' : '❌ Chưa gửi được'; });
    });
    make('Đóng', () => { panel.remove(); document.body.append(button); });
    panel.append(title, area, row);
    document.body.append(panel);
  };
  document.body.append(button);
})();
