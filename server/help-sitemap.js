// server/help-sitemap.js —— 厂商帮助中心的独立文章索引
//
// 为什么需要单独一层：
//   厂商主站 sitemap 往往只列营销页，真正的帮助文章挂在 /help/sitemap.xml、
//   /hc/sitemap.xml 这类"子站点索引"下。抓不到这份索引，就永远找不到
//   「/help/create-a-database」「/hc/articles/...-40-minute-limit」这种写着答案的文章，
//   只能拿定价页去判"区块上限""40 分钟"，模型当然只能回"页面没提"。
//   实测：Notion /help/sitemap.xml 0.5~2 秒返回 489 个真实文章 URL；
//   这些帮助页抓取只要 1.3 秒（定价页要 14 秒且常被 WAF 拦）。
//
// 做法：把"帮助中心文章索引"缓存在内存里，按主张的关键词给文章 slug 打分。
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const cache = new Map();   // origin -> { at, urls }
const TTL = 30 * 60 * 1000;
const inflight = new Map();

// 各站帮助中心索引的候选地址（并发探测，谁先成功用谁）
const HELP_INDEX_PATHS = [
  '/sitemap.xml',
  '/help/sitemap.xml',
  '/help/sitemap_index.xml',
  '/hc/en-us/sitemap.xml',
  '/hc/sitemap.xml',
  '/hcdocs/sitemap.xml',
  '/support/sitemap.xml',
  '/docs/sitemap.xml',
];

async function getText(url, timeout = 6000) {
  const r = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'application/xml,text/xml,*/*',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(timeout),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

function locs(xml) {
  const out = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1].trim());
  return out;
}

/** 取某站点帮助中心文章 URL 列表（带缓存，失败返回 []） */
async function helpUrls(origin, budgetMs = 4500) {
  const key = origin.replace(/\/$/, '');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.urls;
  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    // 并发探测而不是串行试：串行时 7 个候选 × 6 秒超时，一次就要 40 秒，
    // 整句早就过了时限。并发之后总耗时 ≈ 最快的那个候选。
    const tries = HELP_INDEX_PATHS.map((path) =>
      getText(key + path, budgetMs)
        .then((xml) => {
          const urls = locs(xml).filter((u) => /^https?:/i.test(u));
          // 索引里还可能套一层 sitemapindex：挑一个子索引再展开一层
          if (!urls.length) return [];
          return urls;
        })
        .catch(() => []));
    const settled = await Promise.all(tries);
    let best = [];
    for (const u of settled) if (u.length > best.length) best = u;
    if (!best.length) {
      // 子索引展开（最多一层）：找第一个看起来是 sitemap 的地址
      const idx = settled.find((u) => u.some((x) => /sitemap/i.test(x)));
      if (idx) {
        const child = idx.find((x) => /sitemap/i.test(x));
        try {
          const sub = locs(await getText(child, budgetMs)).filter((u) => /^https?:/i.test(u));
          if (sub.length) best = sub;
        } catch (e) { /* 放弃 */ }
      }
    }
    cache.set(key, { at: Date.now(), urls: best });
    return best;
  })();

  inflight.set(key, p);
  const out = await p;
  inflight.delete(key);
  return out;
}

/**
 * 在帮助文章索引里按关键词挑最可能的几篇
 * @param {string} origin 站点，如 https://www.notion.com
 * @param {string[]} terms 英文 slug 关键词（blocks、duration、free-plan…）
 * @param {number} limit
 */
async function findHelpPages(origin, terms, limit = 4, budgetMs = 6000) {
  const urls = await helpUrls(origin, budgetMs).catch(() => []);
  if (!urls.length) return [];
  const scored = [];
  for (const u of urls) {
    const path = u.toLowerCase();
    let sc = 0;
    for (const t of terms) {
      const k = String(t || '').toLowerCase();
      if (k.length < 3) continue;
      if (path.includes(k)) sc += k.length >= 6 ? 4 : 3;
      else if (k.length >= 5 && path.includes(k.slice(0, k.length - 1))) sc += 1;
    }
    if (!sc) continue;
    // slug 越短通常越是"概念本身"（/help/blocks 比 /help/intro-to-blocks-for-teams 更对味）
    const last = path.split('/').filter(Boolean).pop() || '';
    sc += Math.max(0, 3 - Math.floor(last.length / 24));
    // 列表页/分类页不作为正文候选
    if (/\/(category|categories|collections?|topics?)\b/.test(path)) sc -= 6;
    scored.push({ url: u, score: sc });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

module.exports = { helpUrls, findHelpPages, HELP_INDEX_PATHS };
