'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { skeleton } = require('../extension-do-giao-dien/probe');

const text = (value) => ({ nodeType: 3, textContent: value });
const el = (tagName, attrs = {}, ...childNodes) => ({
  nodeType: 1, tagName, childNodes, attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
});

test('file dò giao diện không chứa tên, số điện thoại hay nội dung tin', () => {
  const page = el('div', { class: 'chat-item', id: 'user-84901234567', 'data-id': 'Nguyễn Văn A 0901234567' },
    el('span', { title: 'Nguyễn Văn A', 'aria-label': 'Tin của Bình' }, text('Cho mình xin giá')),
    el('img', { src: 'https://anh/0901234567.jpg', alt: 'Nguyễn Văn A' }),
    el('script', {}, el('b', {}, text('bí mật'))));
  const out = skeleton(page).join('\n');
  for (const secret of ['Nguyễn', 'Bình', '0901234567', '84901234567', 'xin giá', 'bí mật', 'https']) {
    assert.ok(!out.includes(secret), `lộ: ${secret}`);
  }
  assert.match(out, /div class="chat-item" id="user-999"/);
  assert.match(out, /span title aria-label \[chữ:16\]/);
});

test('danh sách dài được rút gọn', () => {
  const list = el('ul', {}, ...Array.from({ length: 50 }, () => el('li')));
  const out = skeleton(list);
  assert.equal(out.length, 14);
  assert.match(out[7], /bỏ 38 phần tử/);
});
