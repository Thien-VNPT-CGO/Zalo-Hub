// Chỉ gửi khung trang (đã che chữ) tới bộ nhận chạy trên chính máy này.
chrome.runtime.onMessage.addListener((text, sender, reply) => {
  fetch('http://127.0.0.1:3999/khung', { method: 'POST', body: text })
    .then((res) => reply(res.ok), () => reply(false));
  return true;
});
