'use strict';
/* Trang quản trị: tổng quan, nhân viên, tài khoản Zalo, ca làm, cài đặt. */
const Admin = (() => {
  let tab = 'overview';
  let week = 0;
  let data = null;
  let range = null; // khoảng ngày của bảng công
  let root = null;
  const TABS = { overview: '📊 Tổng quan', staff: '👥 Nhân viên', accounts: '📱 Tài khoản Zalo', hours: '⏱️ Chấm công', shifts: '🗓️ Phân ca', settings: '🛠️ Cài đặt' };

  async function render(el) {
    root = el;
    data = await api('/api/admin/overview');
    if (state.view !== 'admin') return;
    root.innerHTML = `<div class="page">
      <div class="tabs big">${Object.entries(TABS).map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'active' : ''}">${v}</button>`).join('')}</div>
      <div id="admin-body"></div></div>`;
    $$('[data-t]', root).forEach((b) => (b.onclick = () => { tab = b.dataset.t; render(root).catch(oops); }));
    ({ overview, staff, accounts, hours, shifts, settings })[tab]($('#admin-body', root));
  }

  // Gọi API rồi vẽ lại; lỗi thì hiện thông báo.
  async function act(path, method, body) {
    try {
      await api(path, method, body);
      await render(root);
      return true;
    } catch (e) { oops(e); return false; }
  }

  function form(title, fields, onSave) {
    const modal = $('#modal');
    modal.innerHTML = `<form class="card"><h2>${esc(title)}</h2>${fields}<div class="error"></div>
      <div class="actions"><button type="button" class="btn ghost" data-close>Hủy</button><button class="btn primary">Lưu</button></div></form>`;
    $('[data-close]', modal).onclick = () => modal.close();
    $('form', modal).onsubmit = async (e) => {
      e.preventDefault();
      try {
        await onSave(new FormData(e.target));
        modal.close();
        await render(root);
      } catch (err) { $('.error', modal).textContent = err.message; }
    };
    modal.showModal();
  }

  function overview(el) {
    const s = data.stats;
    const max = Math.max(1, ...s.staff.map((u) => u.sent));
    const stat = (n, label, color) => `<div class="card stat" style="--c:${color}"><b>${n}</b><span>${label}</span></div>`;
    el.innerHTML = `
      <div class="stats">
        ${stat(s.incoming, 'Tin khách hôm nay', '#6366f1')}${stat(s.outgoing, 'Tin đã trả lời', '#10b981')}
        ${stat(s.unanswered, 'Khách đang chờ', '#f59e0b')}${stat(s.staff.filter((u) => u.online).length, 'Nhân viên trực tuyến', '#ec4899')}
      </div>
      <div class="card"><h2>Hiệu suất hôm nay</h2><table>
        <thead><tr><th>Nhân viên</th><th>Trạng thái</th><th>Ca hiện tại</th><th>Giờ làm hôm nay</th><th>Tin đã gửi</th><th>Phản hồi TB</th></tr></thead>
        <tbody>${s.staff.map((u) => `<tr><td>${avatar(u.name, u.color, 'xs')} ${esc(u.name)}</td>
          <td><span class="dot ${u.online ? 'on' : ''}"></span>${u.online ? 'Trực tuyến' : 'Ngoại tuyến'}</td><td>${u.since ? `<span class="tag" style="--c:#10b981">Vào ca ${clock(u.since)}</span>` : '—'}</td><td>${duration(u.workedMs)}</td>
          <td><div class="bar"><i style="width:${(u.sent / max) * 100}%;--c:${esc(u.color)}"></i><span>${u.sent}</span></div></td>
          <td>${u.avgReplySec === null ? '—' : u.avgReplySec < 60 ? `${u.avgReplySec} giây` : `${Math.round(u.avgReplySec / 60)} phút`}</td></tr>`).join('')}</tbody></table></div>`;
  }

  async function hours(el) {
    const now = new Date();
    range ||= { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoDay(now) };
    const sheet = await api(`/api/timesheet?from=${range.from}&to=${range.to}`);
    const user = (id) => data.users.find((u) => u.id === id) || { name: '—', username: '', color: '#888888' };
    el.innerHTML = `
      <div class="card"><div class="head"><h2>Tổng giờ công</h2><div class="filters">
          <label>Từ <input type="date" id="from" value="${range.from}"></label><label>Đến <input type="date" id="to" value="${range.to}"></label>
          <button class="btn primary" id="csv">⬇ Xuất Excel (CSV)</button></div></div>
        <table><thead><tr><th>Nhân viên</th><th>Số ngày</th><th>Số lượt</th><th>Tổng giờ</th></tr></thead>
        <tbody>${sheet.totals.map((t) => `<tr><td>${avatar(user(t.userId).name, user(t.userId).color, 'xs')} ${esc(user(t.userId).name)}</td>
          <td>${t.days}</td><td>${t.sessions}</td><td><b>${duration(t.ms)}</b></td></tr>`).join('') || '<tr><td colspan="4">Chưa có dữ liệu trong khoảng này.</td></tr>'}</tbody></table></div>
      <div class="card"><h2>Chi tiết từng lượt</h2><table>
        <thead><tr><th>Nhân viên</th><th>Vào ca</th><th>Ra ca</th><th>Số giờ</th><th></th></tr></thead>
        <tbody>${sheet.records.map((r) => `<tr><td>${esc(user(r.userId).name)}</td><td>${dateTime(r.in)}</td>
          <td>${r.out ? dateTime(r.out) : '<span class="tag" style="--c:#10b981">Đang làm</span>'}</td>
          <td>${duration(r.ms)}${!r.out && r.ms > 12 * 3600000 ? ' <span class="tag" style="--c:#ef4444">Quên ra ca?</span>' : ''}${r.editedAt ? ' <span class="tag" style="--c:#f59e0b">Đã sửa</span>' : ''}</td>
          <td class="right"><button class="btn ghost" data-rec="${r.id}">Sửa</button></td></tr>`).join('')}</tbody></table></div>`;
    for (const key of ['from', 'to']) {
      $(`#${key}`, el).onchange = (e) => {
        if (!e.target.value) return;
        range[key] = e.target.value;
        hours(el).catch(oops);
      };
    }
    $('#csv', el).onclick = () => {
      // Ô bắt đầu bằng = + - @ bị Excel hiểu là công thức nên phải chặn.
      const cell = (v) => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
      const rows = [['Nhân viên', 'Tên đăng nhập', 'Số ngày', 'Số lượt', 'Tổng giờ']].concat(sheet.totals.map((t) =>
        [user(t.userId).name, user(t.userId).username, t.days, t.sessions, (t.ms / 3600000).toFixed(2)]));
      const url = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
      Object.assign(document.createElement('a'), { href: url, download: `gio-cong_${range.from}_${range.to}.csv` }).click();
      URL.revokeObjectURL(url);
    };
    $$('[data-rec]', el).forEach((b) => (b.onclick = () => {
      // Lấy giờ gốc: bản ghi đã hiển thị có thể bị cắt theo khoảng lọc, nhưng in/out giữ nguyên.
      const r = sheet.records.find((x) => x.id === b.dataset.rec);
      const local = (t) => (t ? `${isoDay(new Date(t))}T${new Date(t).toTimeString().slice(0, 5)}` : '');
      form(`Sửa giờ công: ${user(r.userId).name}`, `
        <label>Vào ca<input name="in" type="datetime-local" required value="${local(r.in)}"></label>
        <label>Ra ca ${r.out ? '' : '(để trống nếu vẫn đang làm)'}<input name="out" type="datetime-local" ${r.out ? 'required' : ''} value="${local(r.out)}"></label>`,
      (fd) => api(`/api/admin/attendance/${r.id}`, 'PATCH', {
        in: new Date(fd.get('in')).getTime(), out: fd.get('out') ? new Date(fd.get('out')).getTime() : null,
      }));
    }));
  }

  function staff(el) {
    el.innerHTML = `<div class="card"><div class="head"><h2>Nhân viên</h2><button class="btn primary" id="add">＋ Tạo tài khoản</button></div><table>
      <thead><tr><th>Họ tên</th><th>Đăng nhập</th><th>Quyền</th><th>Zalo được phân công</th><th>Trạng thái</th><th></th></tr></thead>
      <tbody>${data.users.map((u) => `<tr><td>${avatar(u.name, u.color, 'xs')} ${esc(u.name)}</td><td>${esc(u.username)}</td>
        <td>${u.role === 'admin' ? 'Quản trị' : 'Nhân viên'}</td>
        <td>${u.role === 'admin' ? '<i class="muted">Tất cả</i>' : data.accounts.filter((a) => u.accountIds.includes(a.id)).map((a) => `<span class="tag" style="--c:${esc(a.color)}">${esc(a.name)}</span>`).join(' ') || '—'}</td>
        <td>${u.active ? '<span class="tag" style="--c:#10b981">Hoạt động</span>' : '<span class="tag" style="--c:#ef4444">Đã khóa</span>'}</td>
        <td class="right"><button class="btn ghost" data-edit="${u.id}">Sửa</button>${u.id === state.data.me.id ? '' : `<button class="btn ghost" data-lock="${u.id}">${u.active ? 'Khóa' : 'Mở khóa'}</button>`}</td></tr>`).join('')}</tbody></table></div>`;
    const edit = (user) => form(user ? `Sửa: ${user.name}` : 'Tạo tài khoản nhân viên', `
      <label>Họ tên<input name="name" required maxlength="60" value="${esc(user?.name)}"></label>
      ${user ? '' : '<label>Tên đăng nhập<input name="username" required autocomplete="off"></label>'}
      <label>${user ? 'Mật khẩu mới (để trống nếu giữ nguyên)' : 'Mật khẩu (ít nhất 8 ký tự)'}<input name="password" type="password" minlength="8" autocomplete="new-password" ${user ? '' : 'required'}></label>
      <label>Quyền<select name="role"><option value="staff">Nhân viên</option><option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>Quản trị</option></select></label>
      <label>Màu đại diện<input name="color" type="color" value="${esc(user?.color || '#6366f1')}"></label>
      <fieldset><legend>Tài khoản Zalo được chat</legend>${data.accounts.map((a) => `<label class="check"><input type="checkbox" name="accountIds" value="${a.id}" ${user?.accountIds.includes(a.id) ? 'checked' : ''}> ${esc(a.name)}</label>`).join('') || 'Chưa có tài khoản Zalo.'}</fieldset>`,
    (fd) => {
      const body = { ...Object.fromEntries(fd), accountIds: fd.getAll('accountIds') };
      if (!body.password) delete body.password;
      if (user && body.role === user.role) delete body.role;
      return api(user ? `/api/admin/users/${user.id}` : '/api/admin/users', user ? 'PATCH' : 'POST', body);
    });
    $('#add', el).onclick = () => edit(null);
    $$('[data-edit]', el).forEach((b) => (b.onclick = () => edit(data.users.find((u) => u.id === b.dataset.edit))));
    $$('[data-lock]', el).forEach((b) => (b.onclick = () => {
      const u = data.users.find((x) => x.id === b.dataset.lock);
      act(`/api/admin/users/${u.id}`, 'PATCH', { active: !u.active });
    }));
  }

  /** Hộp thoại hiện mã QR và theo dõi tiến trình đăng nhập. */
  async function scan(account) {
    const modal = $('#modal');
    const path = `/api/admin/accounts/${account.id}/connect`;
    modal.innerHTML = `<div class="card center"><h2>Kết nối ${esc(account.name)}</h2>
      <p class="muted">Mở Zalo trên điện thoại → biểu tượng quét QR → quét mã bên dưới → xác nhận đăng nhập.</p>
      <div id="qr-box"></div>
      <div class="actions"><button type="button" class="btn ghost" data-close>Đóng</button><button type="button" class="btn primary" id="qr-again" hidden>Lấy mã mới</button></div></div>`;
    let timer = null;
    let finished = false;
    const box = $('#qr-box', modal);
    const show = (s) => {
      const view = {
        qr: () => `<img class="qr" alt="Mã QR đăng nhập Zalo" src="${esc(s.qr)}">`,
        scanned: () => `<p>✅ Đã quét${s.name ? ` bởi <b>${esc(s.name)}</b>` : ''}. Hãy bấm xác nhận trên điện thoại.</p>`,
        connected: () => '<p>🎉 Đã kết nối thành công.</p>',
        error: () => `<p class="error">${esc(s.error)}</p>`,
      }[s.state];
      const html = view ? view() : '<p class="muted">Đang lấy mã…</p>';
      if (box.innerHTML !== html) box.innerHTML = html;
      $('#qr-again', modal).hidden = s.state !== 'error';
      finished = s.state === 'connected';
    };
    const poll = async () => {
      try { show(await api(path)); } catch (e) { show({ state: 'error', error: e.message }); }
      if (modal.open && !finished) timer = setTimeout(poll, 1500);
    };
    const start = async () => {
      clearTimeout(timer);
      try { show(await api(path, 'POST', {})); } catch (e) { return show({ state: 'error', error: e.message }); }
      timer = setTimeout(poll, 800);
    };
    $('[data-close]', modal).onclick = () => modal.close();
    $('#qr-again', modal).onclick = start;
    modal.onclose = () => {
      modal.onclose = null;
      clearTimeout(timer);
      // Đóng khi chưa xong thì hủy lượt quét.
      (finished ? Promise.resolve() : api(path, 'DELETE')).then(() => render(root)).catch(oops);
    };
    modal.showModal();
    await start();
  }

  function accounts(el) {
    el.innerHTML = `<div class="head"><h2>Tài khoản Zalo</h2><button class="btn primary" id="add">＋ Thêm tài khoản</button></div>
      <div class="grid">${data.accounts.map((a) => `<div class="card account" style="--c:${esc(a.color)}">
        ${avatar(a.name, a.color, 'lg')}<h3>${esc(a.name)}</h3><p class="muted">${esc(a.phone)}</p>
        <span class="tag" style="--c:${a.connected ? '#10b981' : '#ef4444'}">${a.connected ? 'Đang kết nối' : 'Chưa kết nối'}</span>
        ${a.error ? `<p class="error">${esc(a.error)}</p>` : ''}
        <div>${a.connected
          ? `<button class="btn ghost" data-off="${a.id}">Ngắt kết nối</button>`
          : `<button class="btn primary" data-qr="${a.id}">📷 Kết nối bằng QR</button>`}
        <button class="btn ghost" data-phone="${a.id}">📱 ${a.phone_linked ? 'Xem khóa điện thoại' : 'Nối điện thoại'}</button>
        ${a.phone_linked ? `<button class="btn ghost" data-unphone="${a.id}">Gỡ điện thoại</button>` : ''}
        <button class="btn ghost danger" data-del="${a.id}">Xóa</button></div></div>`).join('') || '<p class="muted">Chưa có tài khoản. Bấm Thêm tài khoản rồi quét mã QR.</p>'}</div>`;
    $$('[data-qr]', el).forEach((b) => (b.onclick = () => scan(data.accounts.find((x) => x.id === b.dataset.qr))));
    $$('[data-phone]', el).forEach((b) => (b.onclick = async () => {
      try {
        const { key } = await api(`/api/admin/accounts/${b.dataset.phone}/phone`, 'POST', {});
        const modal = $('#modal');
        modal.innerHTML = `<div class="card"><h2>Nối điện thoại</h2>
          <p class="muted">Nhập hai ô này vào app ZaloHub trên điện thoại đang dùng số Zalo đó. Giữ kín khóa.</p>
          <label>Địa chỉ máy chủ (dùng địa chỉ mà điện thoại truy cập được)<input readonly value="${esc(location.origin)}"></label>
          <label>Khóa thiết bị<input readonly value="${esc(key)}" onfocus="this.select()"></label>
          <div class="actions"><button type="button" class="btn primary" data-close>Đóng</button></div></div>`;
        $('[data-close]', modal).onclick = () => modal.close();
        modal.onclose = () => { modal.onclose = null; render(root).catch(oops); };
        modal.showModal();
      } catch (e) { oops(e); }
    }));
    $$('[data-unphone]', el).forEach((b) => (b.onclick = () => {
      if (confirm('Gỡ điện thoại khỏi tài khoản này? Khóa cũ sẽ hết hiệu lực.')) act(`/api/admin/accounts/${b.dataset.unphone}/phone`, 'DELETE');
    }));
    $$('[data-off]', el).forEach((b) => (b.onclick = () => {
      if (confirm('Ngắt kết nối? Muốn dùng lại phải quét mã QR mới.')) act(`/api/admin/accounts/${b.dataset.off}/connect`, 'DELETE');
    }));
    $('#add', el).onclick = () => form('Thêm tài khoản Zalo', `
      <label>Tên hiển thị<input name="name" required maxlength="60" placeholder="Zalo Bán hàng 1"></label>
      <label>Số điện thoại<input name="phone" maxlength="20"></label>
      <label>Màu nhận diện<input name="color" type="color" value="#2563eb"></label>`,
    (fd) => api('/api/admin/accounts', 'POST', Object.fromEntries(fd)));
    $$('[data-del]', el).forEach((b) => (b.onclick = () => {
      const a = data.accounts.find((x) => x.id === b.dataset.del);
      if (confirm(`Xóa "${a.name}" cùng toàn bộ hội thoại của nó? Không khôi phục được.`)) act(`/api/admin/accounts/${a.id}`, 'DELETE');
    }));
  }

  function shifts(el) {
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) + week * 7);
    const days = Array.from({ length: 7 }, (_, i) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const active = data.users.filter((u) => u.active);
    el.innerHTML = `
      <div class="card"><div class="head"><h2>Lịch phân ca</h2><div>
        <button class="btn ghost" data-w="-1">← Tuần trước</button><button class="btn ghost" data-w="0">Tuần này</button><button class="btn ghost" data-w="1">Tuần sau →</button></div></div>
        <div class="scroll"><table class="roster"><thead><tr><th>Ca</th>${days.map((d) => `<th class="${ymd(d) === ymd(now) ? 'today' : ''}">${d.toLocaleDateString('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit' })}</th>`).join('')}</tr></thead>
        <tbody>${data.shifts.map((s) => `<tr><th><span class="tag" style="--c:${esc(s.color)}">${esc(s.name)}</span><small>${s.start}–${s.end}</small></th>
          ${days.map((d) => {
            const inCell = data.schedule.filter((x) => x.date === ymd(d) && x.shiftId === s.id);
            return `<td>${inCell.map((x) => {
              const u = data.users.find((y) => y.id === x.userId);
              return u ? `<button class="chip" style="--c:${esc(u.color)}" data-toggle="${u.id}|${s.id}|${x.date}" title="Bấm để bỏ">${esc(u.name)} ✕</button>` : '';
            }).join('')}
            <select data-cell="${s.id}|${ymd(d)}" aria-label="Thêm người"><option value="">＋</option>${active.filter((u) => !inCell.some((x) => x.userId === u.id)).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></td>`;
          }).join('')}</tr>`).join('')}</tbody></table></div></div>
      <div class="card"><div class="head"><h2>Khung ca</h2><button class="btn primary" id="add">＋ Thêm ca</button></div>
        ${data.shifts.map((s) => `<p><span class="tag" style="--c:${esc(s.color)}">${esc(s.name)}</span> ${s.start} – ${s.end} <button class="btn ghost danger" data-del="${s.id}">Xóa</button></p>`).join('')}</div>`;
    $$('[data-w]', el).forEach((b) => (b.onclick = () => { week = +b.dataset.w ? week + +b.dataset.w : 0; shifts(el); }));
    $$('[data-cell]', el).forEach((sel) => (sel.onchange = () => {
      const [shiftId, date] = sel.dataset.cell.split('|');
      act('/api/admin/schedule', 'POST', { userId: sel.value, shiftId, date });
    }));
    $$('[data-toggle]', el).forEach((b) => (b.onclick = () => {
      const [userId, shiftId, date] = b.dataset.toggle.split('|');
      act('/api/admin/schedule', 'POST', { userId, shiftId, date });
    }));
    $('#add', el).onclick = () => form('Thêm khung ca', `
      <label>Tên ca<input name="name" required maxlength="40"></label>
      <label>Bắt đầu<input name="start" type="time" required></label>
      <label>Kết thúc (nhỏ hơn giờ bắt đầu nghĩa là qua đêm)<input name="end" type="time" required></label>
      <label>Màu<input name="color" type="color" value="#14b8a6"></label>`,
    (fd) => api('/api/admin/shifts', 'POST', Object.fromEntries(fd)));
    $$('[data-del]', el).forEach((b) => (b.onclick = () => {
      if (confirm('Xóa khung ca này và mọi lịch đã xếp cho nó?')) act(`/api/admin/shifts/${b.dataset.del}`, 'DELETE');
    }));
  }

  function settings(el) {
    el.innerHTML = `<div class="card"><h2>Quy tắc</h2>
        <p class="muted">Nhân viên phải bấm Vào ca mới xem và gửi được tin nhắn. Quản trị viên không bị giới hạn.</p></div>
      <div class="card"><h2>Tin trả lời nhanh</h2><label>Mỗi dòng một câu<textarea id="quick" rows="8">${esc(data.quickReplies.join('\n'))}</textarea></label>
        <button class="btn primary" id="save">Lưu</button></div>`;
    $('#save', el).onclick = async () => {
      if (await act('/api/admin/settings', 'PUT', { quickReplies: $('#quick', el).value.split('\n') })) {
        Notify.toast({ title: 'Đã lưu', body: 'Tin trả lời nhanh', color: '#10b981' });
      }
    };
  }

  // Có người vào/ra ca: chỉ vẽ lại các tab liên quan đến giờ công.
  async function refreshHours() {
    if (tab === 'overview' || tab === 'hours') await render(root);
  }

  return { render, refreshHours };
})();
