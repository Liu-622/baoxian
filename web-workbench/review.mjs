import verify from '../server/verify.js';
import reading from '../server/reading-result.js';
import time from '../server/time-reading.js';
import { matchTopic } from './topics.mjs';
import { limits } from './settings.mjs';
const assertion = { type: 'hard_fact', ...time.ASSERTION_TYPES.hard_fact };
const entityNames = new Map(Object.entries({ nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', rsquo: '’', ndash: '–', mdash: '—' }));

function normalized(text) {
  return text.replace(/\s+/gu, ' ').trim();
}

export function documentText(html) {
  return normalized(html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:a|strong|em|span|code|b|i|small|sup|time)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, name) => {
      if (!name.startsWith('#')) return entityNames.get(name) || match;
      const value = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(value) && value <= 0x10ffff ? String.fromCodePoint(value) : match;
    }));
}

async function readSource(url, fetcher) {
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(7200),
    headers: { Accept: 'text/html', 'User-Agent': 'BaoxianDocs/1.0' },
  });
  if (!response.ok || !response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let html = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return documentText(html + decoder.decode());
    size += value.byteLength;
    if (size > 2_500_000) {
      await reader.cancel();
      return '';
    }
    html += decoder.decode(value, { stream: true });
  }
}

function getDocuments(fetcher) {
  const pending = new Map();
  return (url) => {
    if (!pending.has(url)) pending.set(url, readSource(url, fetcher).catch(() => ''));
    return pending.get(url);
  };
}

function contextOf(payload, claimText) {
  const publishedAt = /^\d{4}-\d{2}-\d{2}$/.test(payload.publishedAt || '') ? payload.publishedAt : '';
  return { claimText, publishedAt, sourceUrl: reading.safeSource(payload.sourceUrl), assertion };
}

async function adjudicate(payload, documents, plan, checkedAt) {
  const input = contextOf(payload, payload.claimText);
  let conclusion = '这句话超出当前网页覆盖的主题。可试试原文中具体的版本、许可或安装命令，也可用插件联网检索。';
  let code = 'outside_coverage';
  if (plan) {
    const evidenceGroups = await Promise.all(plan.sources.map(async ({ url, title, quotes, mirror }) => {
      const pages = [url, mirror].filter(Boolean);
      const matched = await Promise.any(pages.map(async (page) => {
        const text = await documents(page);
        if (!text || quotes.some((quote) => !text.includes(quote))) throw new Error('Source quote not found');
        return page;
      })).catch(() => '');
      return matched ? quotes.map((quote) => ({
        url: matched, title: matched === mirror ? title + ' · 官方文档仓库' : title,
        quote, tier: 'official', fetched_at: checkedAt,
      })) : [];
    }));
    if (evidenceGroups.every((group) => group.length)) {
      const result = reading.attachTimeReading({
        claim_text: payload.claimText, status: plan.status, conclusion: plan.conclusion,
        change_event: plan.change_event, condition: plan.condition, evidence: evidenceGroups.flat(),
        source_mode: 'live', externally_verified: true,
      }, input, plan.status, true);
      return { ...result, revised: result.patch?.text || '' };
    }
    code = 'no_fetch';
    conclusion = '本次没有从来源正文读到完整依据。可以展开资料入口查看，或稍后重试。';
  }
  return reading.attachTimeReading({
    claim_text: payload.claimText, status: 'insufficient_evidence', conclusion, error_code: code,
    missing_reason: conclusion, evidence: [], externally_verified: false,
    materials: plan?.sources.map(({ url, title }) => ({ url, title })) || [],
  }, input, 'insufficient_evidence', false);
}

export async function reviewClaim(payload, fetcher = fetch) {
  const claimText = typeof payload.claimText === 'string' ? payload.claimText.trim() : '';
  const context = typeof payload.context === 'string' ? payload.context.slice(-limits.context) : '';
  const plan = matchTopic(claimText, context);
  return adjudicate({ ...payload, claimText }, getDocuments(fetcher), plan, new Date().toISOString());
}

export async function reviewArticle(payload, fetcher = fetch) {
  const article = payload.article;
  const documents = getDocuments(fetcher);
  const checkedAt = new Date().toISOString();
  const selected = [];
  const seen = new Set();
  const generic = verify.extractClaimsGeneric(article);
  const candidates = verify.__diag.cutSentences(article);
  let outside = 0;
  for (const { text, rawStart: start, rawEnd: end } of candidates) {
    if (text.length > limits.claim) continue;
    const plan = matchTopic(text, article.slice(Math.max(0, start - 360), start));
    if (!plan) {
      if (generic.some((claim) => claim.start < end && claim.end > start)) outside++;
      continue;
    }
    const key = plan.id + ':' + plan.status + ':' + normalized(text);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push({ claim: { id: 'web_' + start, text, start, end }, plan });
  }
  // Read each upstream document at most once for the whole article. Fetching is
  // bounded by the topic catalog regardless of the article's number of sentences.
  const entries = await Promise.all(selected.map(async ({ claim, plan }) => [
    claim.id, await adjudicate({ ...payload, claimText: claim.text }, documents, plan, checkedAt),
  ]));
  const verified = entries.filter(([, result]) => result.externally_verified);
  const attention = verified.filter(([, result]) => result.result !== 'still_valid').length;
  const deferred = selected.length - verified.length;
  let coverage = verified.length
    ? `已核实 ${verified.length} 项${attention ? `，其中 ${attention} 项会影响今天的做法` : '，可从下方查看适用的操作'}。`
    : '这篇正文中没有取得可核实的结论。可以切换单句点查，或换一个支持的软件主题。';
  if (deferred) coverage += `另有 ${deferred} 项未读到完整来源。`;
  if (outside) coverage += `另识别到 ${outside} 处正文线索未纳入当前网页的核验范围。`;
  return {
    claims: selected.map(({ claim }) => claim), findings: Object.fromEntries(entries), evidence: {},
    coverage_note: coverage, published_at: contextOf(payload, '').publishedAt,
    verify_date: checkedAt.slice(0, 10), engine: 'live_sources', state: 'done',
  };
}
