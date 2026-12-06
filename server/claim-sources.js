'use strict';

const fs = require('fs');
const path = require('path');

// The library supplies discovery URLs only. Verdicts always use freshly fetched text.
function directUrls(product, claim, live) {
  const domains = live.officialDomainsFor(product);
  if (!domains.length) return [];
  const urls = [];
  const commercial = /商用|商业|commercial|license/i.test(claim);
  const installation = /安装|目录|PATH|管理员|installer|ZIP/i.test(claim);
  for (const domain of domains.slice(0, 1)) {
    if (commercial) urls.push(`https://${domain}/license`);
    if (installation && /visualstudio/.test(domain)) urls.push(`https://${domain}/docs/setup/windows`);
  }
  const dataDir = path.join(__dirname, '..', 'data');
  for (const file of fs.readdirSync(dataDir).filter((n) => /^evidence\..*\.json$/.test(n))) {
    const db = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
    if (String(db.product).toLowerCase().replace(/\s/g, '') !== product.toLowerCase().replace(/\s/g, '')) continue;
    const ranked = (db.evidence || []).map((ev) => ({
      ev, score: (ev.keywords || []).filter((word) => claim.toLowerCase().includes(String(word).toLowerCase())).length
    })).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
    for (const { ev } of ranked) {
      if (!/releases?|changelog/i.test(ev.url || '')) urls.push(ev.url);
    }
  }
  if (/免费|价格|收费|访客|Sync|同步|版本历史|区块|plan|pric/i.test(claim)) {
    urls.push(`https://${domains[0]}/pricing`);
  }
  return [...new Set(urls)].filter((url) => live.sourceTier(url, product) !== 'secondary').slice(0, 3);
}

async function fetchPage(url, scope, live) {
  const controller = new AbortController();
  const handle = { destroy() { controller.abort(); } };
  if (scope) scope.add(handle);
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html,text/markdown' }
    });
    if (!response.ok) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(value));
    }
    const html = Buffer.concat(chunks).toString('utf8');
    // Documentation navigation often contains more matching keywords than the article.
    const mainTags = [...html.matchAll(/<(main|article)\b[^>]*>/gi)];
    const article = mainTags.find((m) => /data-reading-content/i.test(m[0]))
      || mainTags.find((m) => m[1].toLowerCase() === 'main')
      || mainTags.find((m) => m[1].toLowerCase() === 'article')
      || mainTags[mainTags.length - 1];
    let body = html;
    if (article) {
      const end = html.toLowerCase().indexOf(`</${article[1].toLowerCase()}>`, article.index);
      if (end >= 0) body = html.slice(article.index, end);
    }
    const text = live.htmlToText(body);
    if (text.length < 150) return null;
    const finalUrl = response.url || url;
    return { url: finalUrl, title: new URL(finalUrl).hostname + ' 来源原文', text };
  } catch (error) {
    return null;
  } finally {
    clearTimeout(timer);
    if (scope) scope.delete(handle);
  }
}

module.exports = { directUrls, fetchPage };
