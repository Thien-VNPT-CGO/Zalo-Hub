'use strict';
/* Hiệu ứng thông báo: âm thanh, thẻ nổi, thông báo Windows, tiêu đề nhấp nháy. */
const Notify = (() => {
  let audio = null;
  let blink = null;
  const baseTitle = document.title;
  let muted = localStorage.getItem('muted') === '1';

  // Trình duyệt chỉ cho phát tiếng sau khi người dùng bấm vào trang.
  addEventListener('pointerdown', () => {
    audio ||= new AudioContext();
    if (audio.state === 'suspended') audio.resume();
  });

  function ding() {
    if (muted || !audio) return;
    [880, 1175, 1568].forEach((freq, i) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      const t = audio.currentTime + i * 0.09;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + 0.4);
    });
  }

  function stopBlink() {
    clearInterval(blink);
    blink = null;
    document.title = baseTitle;
  }
  addEventListener('focus', stopBlink);

  function toast({ title, body, color = '#6366f1', onClick }) {
    const el = document.createElement('button');
    el.className = 'toast';
    el.style.setProperty('--c', color);
    el.innerHTML = '<span class="toast-icon">💬</span><span><b></b><small></small></span><i></i>';
    el.querySelector('b').textContent = title;
    el.querySelector('small').textContent = body;
    const remove = () => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 300);
    };
    el.onclick = () => { remove(); onClick?.(); };
    const box = document.getElementById('toasts');
    box.append(el);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(remove, 6000);
  }

  function incoming({ name, text, account, onClick }) {
    ding();
    toast({ title: `${name} · ${account.name}`, body: text, color: account.color, onClick });
    document.body.classList.remove('flash');
    void document.body.offsetWidth; // khởi động lại hiệu ứng
    document.body.classList.add('flash');
    if (document.hidden || !document.hasFocus()) {
      if (window.Notification?.permission === 'granted') {
        const n = new Notification(`${name} · ${account.name}`, { body: text, tag: name });
        n.onclick = () => { focus(); onClick?.(); n.close(); };
      }
      if (!blink) {
        blink = setInterval(() => {
          document.title = document.title === baseTitle ? `🔔 ${name} vừa nhắn!` : baseTitle;
        }, 900);
      }
    }
  }

  return {
    incoming,
    toast,
    get muted() { return muted; },
    toggleMute() {
      muted = !muted;
      localStorage.setItem('muted', muted ? '1' : '0');
      return muted;
    },
    askPermission() {
      if (window.Notification?.permission === 'default') Notification.requestPermission();
    },
  };
})();
