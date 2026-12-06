// background.js —— MV3 后台：把内容脚本的单句核验请求转发到本地服务
// 内容脚本直接 fetch 本地地址时，可能被页面 CSP 或跨域策略拦下；
// 走后台转发可绕开这一层，同时保证密钥始终只在服务端。
'use strict';

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'BX_VERIFY_CLAIM') return;

  (async () => {
    try {
      const cfg = await new Promise((r) => {
        try { chrome.storage.local.get(['apiBase'], (v) => r(v || {})); } catch (e) { r({}); }
      });
      const base = (cfg.apiBase || 'http://127.0.0.1:8731').replace(/\/$/, '');



      const res = await fetch(base + '/api/verify-claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(msg.payload || {}),
        signal: AbortSignal.timeout(35000)
      });

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        sendResponse({
          ok: false,
          error: 'HTTP ' + res.status + ' ' + txt.slice(0, 120),
          data: {
            status: 'insufficient_evidence', error_code: 'no_model', source_mode: 'unavailable',
            conclusion: '本地服务返回错误（HTTP ' + res.status + '），确认服务正常后再试'
          }
        });
        return;
      }
      const data = await res.json();
      sendResponse({ ok: true, data });
    } catch (e) {
      const msg2 = String(e && e.message || e);
      sendResponse({
        ok: false,
        error: /abort/i.test(msg2) ? 'timeout' : msg2,
        data: {
          status: 'insufficient_evidence',
          error_code: /abort/i.test(msg2) ? 'timeout' : 'no_model',
          conclusion: /abort/i.test(msg2) ? '核验超时，可重试' : '连不上本地保鲜服务',
          source_mode: 'unavailable'
        }
      });
    }
  })();

  return true; // 异步响应
});
