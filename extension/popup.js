// popup.js
'use strict';
const DEFAULT = 'http://127.0.0.1:8731';
const $ = (id) => document.getElementById(id);

chrome.storage.local.get(['apiBase'], (r) => {
  $('apiBase').value = (r && r.apiBase) || DEFAULT;
});

function showStatus(msg, ok) {
  const el = $('status');
  el.textContent = msg;
  el.className = 'status ' + (ok ? 'ok' : 'err');
}

$('saveBtn').addEventListener('click', async () => {
  let base = $('apiBase').value.trim().replace(/\/+$/, '');
  if (!base) base = DEFAULT;
  chrome.storage.local.set({ apiBase: base });
  showStatus('测试连接中…', true);
  try {
    const res = await fetch(base + '/api/capabilities');
    const data = await res.json();
    const products = (data.products || []).map((p) => p.product).join('、') || '无';
    showStatus(`连接成功 ✓ 已覆盖：${products}`, true);
  } catch (e) {
    showStatus('连不上，请确认服务已启动且地址正确。', false);
  }
});
