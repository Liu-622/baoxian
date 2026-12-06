import { coverage, limits } from './settings.mjs';
import { reviewArticle, reviewClaim } from './review.mjs';
import { assets, samples, downloadBase64 } from './.generated/inputs.mjs';

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
};
const json = (body, status = 200) => Response.json(body, {
  status, headers: { ...securityHeaders, 'Cache-Control': 'no-store' },
});
const error = (message, status) => json({ error: message, message }, status);

async function requestBody(request) {
  if (!request.body || !request.headers.get('content-type')?.startsWith('application/json')) {
    return { fault: error('请提交 JSON 格式的核验内容。', 415) };
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 140000) {
      await reader.cancel();
      return { fault: error('正文过长，请分段核验。', 413) };
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const payload = JSON.parse(text + decoder.decode());
    return payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { payload } : { fault: error('核验内容不是有效对象。', 400) };
  } catch {
    return { fault: error('无法读取核验内容。', 400) };
  }
}

const alias = {
  '/index.html': '/', '/audit': '/audit.html', '/install': '/install.html',
  '/workbench/': '/workbench',
  '/demo': '/demo/index.html', '/demo/': '/demo/index.html',
};

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (path === '/api/capabilities') return json({ live_enabled: true, scope: 'public_documents', coverage, model_enabled: false });
      if (path === '/api/web-samples') return json({ samples });
      const body = request.method === 'HEAD' ? null : undefined;
      if (path === '/baoxian-v1.5.1-submission.zip') {
        return new Response(body === null ? null : Uint8Array.from(atob(downloadBase64), (char) => char.charCodeAt(0)), {
          headers: { ...securityHeaders, 'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="baoxian-v1.5.1-submission.zip"',
            'Cache-Control': 'public, max-age=86400' },
        });
      }
      const asset = assets[alias[path] || path];
      if (asset) return new Response(body === null ? null : asset.text, {
        headers: { ...securityHeaders, 'Content-Type': asset.type,
          'Cache-Control': asset.type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300' },
      });
    }
    if (request.method === 'POST' && ['/api/verify', '/api/verify-claim'].includes(path)) {
      try {
        const { payload, fault } = await requestBody(request);
        if (fault) return fault;
        const key = path === '/api/verify' ? 'article' : 'claimText';
        if (typeof payload[key] !== 'string' || !payload[key].trim()) return error('请先输入要核验的文字。', 400);
        const max = key === 'article' ? limits.article : limits.claim;
        if (payload[key].length > max) return error(`文字超过 ${max} 字，请分段核验。`, 413);
        return json(await (key === 'article' ? reviewArticle(payload) : reviewClaim(payload)));
      } catch {
        return error('本次核验未完成，已保留输入。请稍后重试。', 502);
      }
    }
    return error('找不到该页面。', 404);
  },
};
