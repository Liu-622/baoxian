// server/official-search.js —— 直接调用产品官方站点的站内搜索
//
// 为什么必须有这条路：
//   免 key 的公共搜索引擎在当前网络环境下全部不可用或已被反爬——
//   Bing 只回广告位，360/搜狗返回验证码页，DuckDuckGo/Brave/Startpage/SearX 直连失败。
//   依赖它们的结果必然是"检索到一堆无关页面 → 判定证据不足"。
//   而各产品的官方网站本身是直连可达的（实测 Notion/Slack/GitHub/VS Code/
//   Cloudflare/阿里云 都在 2 秒内返回），并且多数提供站内搜索接口，
//   直接问官方站点，拿到的就是官方文档页（tier=official/reference），
//   命中质量和稳定性都远高于搜索引擎。
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT = 12000;

async function getJSON(url, timeout = DEFAULT_TIMEOUT) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(timeout)
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function getText(url, timeout = DEFAULT_TIMEOUT) {
  const r = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    },
    signal: AbortSignal.timeout(timeout)
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---------- GitHub Docs 搜索 API（返回 JSON，带正文高亮片段）----------
async function githubDocsSearch(query, limit = 6) {
  const j = await getJSON('https://docs.github.com/api/search/v1?query='
    + encodeURIComponent(query) + '&size=' + limit);
  const out = [];
  for (const h of (j.hits || [])) {
    let url = h.url || '';
    if (url.startsWith('/')) url = 'https://docs.github.com' + url;
    const hl = (h.highlights && h.highlights.content) || [];
    out.push({
      title: h.title || '',
      url,
      // 高亮片段就是官方正文，可直接供"引文须逐字出现"校验
      snippet: hl.join(' ').slice(0, 1200)
    });
  }
  return out.slice(0, limit);
}

// ---------- 微软 learn / support 搜索 ----------
async function microsoftSearch(query, limit = 6) {
  const out = [];
  const seen = new Set();
  const add = (u, title, desc) => {
    if (!u || seen.has(u)) return;
    if (!/^https?:\/\//.test(u)) return;
    seen.add(u);
    out.push({ title: String(title || '').trim(), url: u, snippet: String(desc || '').trim() });
  };
  try {
    const j = await getJSON('https://learn.microsoft.com/api/search?search='
      + encodeURIComponent(query) + '&locale=zh-cn&$top=10');
    for (const r of (j.results || [])) add(r.url, r.title, r.description);
  } catch (e) { /* 忽略，继续 support */ }
  if (out.length < limit) {
    try {
      const html = await getText('https://support.microsoft.com/en-us/search/results?query='
        + encodeURIComponent(query));
      const re = /<a[^>]+href="((?:https?:\/\/support\.microsoft\.com)?\/[^"]*(?:office|excel|article|topic)[^"]*)"[^>]*>([\s\S]{3,160}?)<\/a>/g;
      let m;
      while ((m = re.exec(html)) !== null && out.length < limit) {
        let u = m[1];
        if (u.startsWith('/')) u = 'https://support.microsoft.com' + u;
        add(u, stripTags(m[2]), '');
      }
    } catch (e) { /* 忽略 */ }
  }
  return out.slice(0, limit);
}

// ---------- Cloudflare 文档站搜索 ----------
async function cloudflareSearch(query, limit = 6) {
  const html = await getText('https://developers.cloudflare.com/search/?q='
    + encodeURIComponent(query));
  const out = [];
  const seen = new Set();
  const re = /<a[^>]+href="(\/[^"]+)"[^>]*>([\s\S]{2,120}?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null && out.length < limit) {
    const path = m[1];
    if (/\/(search|\?|cdn-cgi)\b/.test(path)) continue;
    const u = 'https://developers.cloudflare.com' + path;
    if (seen.has(u)) continue;
    seen.add(u);
    out.push({ title: stripTags(m[2]), url: u, snippet: '' });
  }
  return out.slice(0, limit);
}

// ---------- Office 函数帮助页（Excel/Word/PowerPoint 等） ----------
//
// 为什么单独做这条：
//   learn.microsoft.com/api/search 的索引里没有面向用户的 Office 函数帮助页，
//   查 "VLOOKUP" 只会返回 VBA API 与 Microsoft Q&A（社区问答，tier 低且常答非所问），
//   查 "VLOOKUP 函数" 更是被泛化教程挤掉。而 Excel 类文章的主要可核验点
//   恰恰就是函数行为，这条通道不通，整篇必然全判 insufficient_evidence。
//
// 可用路径（实测 200）：
//   https://support.microsoft.com/zh-cn/excel/functions/<函数名>-function
//   旧式 .../en-us/office/<名字>-<guid> 会 301 到上面这套新路径，同样可达。
//
// 函数名全集来自官方索引页（HTML 表格里就是 href="functions/<name>-function"），
// 抓一次缓存起来，之后按句子里的函数名直接定位，不经过任何第三方检索。

// Excel 常用函数名（内置清单）
// 原先在运行时抓 support.microsoft.com 的函数总索引页，但该站对密集请求会
// IP 级限流（403，持续数分钟以上），一旦被限流函数表就是空的，
// Excel 类文章会整篇判成证据不足。这里内置一份覆盖日常用法的清单，
// 运行时仍会尝试联网补充（失败也不影响可用性）。
const EXCEL_BUILTIN_FUNCTIONS = ([
  // 每行按空格拆开，便于人工维护

  'VLOOKUP XLOOKUP HLOOKUP INDEX MATCH OFFSET INDIRECT CHOOSE SUM SUMIF',
  'SUMIFS SUMPRODUCT SUBTOTAL AGGREGATE COUNT COUNTA COUNTIF COUNTIFS COUNTBLANK AVERAGE',
  'AVERAGEIF AVERAGEIFS MAX MIN MAXIFS MINIFS LARGE SMALL MEDIAN MODE',
  'RANK PERCENTILE QUARTILE STDEV IF IFS IFERROR IFNA AND OR',
  'NOT XOR SWITCH TRUE FALSE TEXT VALUE CONCAT CONCATENATE TEXTJOIN',
  'LEFT RIGHT MID LEN FIND SEARCH SUBSTITUTE REPLACE TRIM UPPER',
  'LOWER PROPER REPT EXACT T DATE TODAY NOW YEAR MONTH',
  'DAY HOUR MINUTE SECOND DATEDIF EDATE EOMONTH WEEKDAY WEEKNUM NETWORKDAYS',
  'WORKDAY DATEVALUE TIMEVALUE ROUND ROUNDUP ROUNDDOWN INT TRUNC MOD ABS',
  'CEILING FLOOR POWER SQRT RAND RANDBETWEEN EXP LN LOG ROMAN',
  'ARABIC UNIQUE SORT SORTBY FILTER SEQUENCE RANDARRAY XMATCH LET LAMBDA',
  'TOROW TOCOL WRAPROWS WRAPCOLS TAKE DROP CHOOSEROWS CHOOSECOLS HSTACK VSTACK',
  'EXPAND ISBLANK ISERROR ISNUMBER ISTEXT ISNA CELL INFO ROW ROWS',
  'COLUMN COLUMNS TRANSPOSE ADDRESS HYPERLINK',
].join(' ').split(/\s+/).filter(Boolean));

const OFFICE_FN_INDEX = [
  'https://support.microsoft.com/en-us/office/excel-functions-alphabetical-b3944572-255d-4efb-bb96-c6d90033e188',
  'https://support.microsoft.com/zh-cn/office/excel-函数-按字母顺序-b3944572-255d-4efb-bb96-c6d90033e188',
];

let _officeFnCache = null; // { map: Map<lowerName, {name, path}>, at: number }
const OFFICE_FN_TTL = 6 * 60 * 60 * 1000;

async function loadOfficeFunctionIndex() {
  if (_officeFnCache && Date.now() - _officeFnCache.at < OFFICE_FN_TTL) {
    return _officeFnCache.map;
  }
  const map = new Map();
  // 先用内置清单打底：联网抓索引页经常被限流，不能让它决定能不能用。
  for (const name of EXCEL_BUILTIN_FUNCTIONS) {
    const key = name.toLowerCase();
    if (!map.has(key)) map.set(key, { name, path: 'functions/' + key + '-function' });
  }
  // 再尝试联网补充（可能拿到内置清单里没有的函数）；失败直接忽略。
  for (const idx of OFFICE_FN_INDEX) {
    try {
      const html = await getText(idx, 15000);
      // <a href="functions/vlookup-function" ...>VLOOKUP</a>
      const re = /href="(?:functions\/)?([a-z0-9._]+)-function"[^>]*>\s*([A-Z][A-Z0-9._]{1,14})\s*</g;
      let m;
      while ((m = re.exec(html)) !== null) {
        const slug = m[1].toLowerCase();
        const name = m[2].trim();
        if (!map.has(name.toLowerCase())) {
          map.set(name.toLowerCase(), { name, path: 'functions/' + slug + '-function' });
        }
      }
    } catch (e) { /* 限流或网络失败都不影响内置清单 */ }
    if (map.size > EXCEL_BUILTIN_FUNCTIONS.length) break;
  }
  _officeFnCache = { map, at: Date.now() };
  return map;
}

// 从正文里挑出函数名（全大写 3~14 位、且确实在官方函数表里）
function pickFunctionNames(query, index) {
  const tokens = String(query || '').match(/\b[A-Z][A-Z0-9._]{2,13}\b/g) || [];
  const out = [];
  const seen = new Set();
  for (const t of tokens) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    if (!index.has(key)) continue;
    seen.add(key);
    out.push(index.get(key));
  }
  return out;
}

async function officeFunctionsSearch(query, limit = 6) {
  const index = await loadOfficeFunctionIndex();
  if (!index || !index.size) return [];
  const fns = pickFunctionNames(query, index);
  if (!fns.length) return [];
  const out = [];
  for (const f of fns.slice(0, 3)) {
    // 同句出现多个函数（INDEX + MATCH）时都要取到：
    // 反向查找的说法要靠 MATCH 页的说明佐证，只给 INDEX 会判成无关。
    //
    // 顺序上 learn 在前、support 在后：support.microsoft.com 对密集请求会
    // IP 级限流（403，持续数分钟以上，整站 incl. 索引页都拒绝），
    // 而 learn 的 VBA 参考页由同一家公司维护、覆盖同样的函数参数说明，几乎不限流。
    // 两边都给出，抓取阶段自然会选到能用的那一个。
    out.push({
      title: f.name + ' 函数（Microsoft Learn 参考）',
      url: 'https://learn.microsoft.com/zh-cn/office/vba/api/excel.worksheetfunction.'
        + f.name.toLowerCase(),
      snippet: '',
    });
    out.push({
      title: f.name + ' 函数',
      url: 'https://support.microsoft.com/zh-cn/excel/' + f.path,
      snippet: '',
    });
  }
  return out.slice(0, limit);
}

// ---------- 按主机名分派 ----------
async function searchOnHost(host, query, limit = 6) {
  const h = String(host || '').toLowerCase();
  const q = String(query || '').trim();
  if (!q) return [];
  if (/docs\.github\.com|github\.com$/.test(h)) {
    return githubDocsSearch(q, limit).catch(() => []);
  }
  if (/microsoft\.com$|visualstudio/.test(h)) {
    // 先走 Office 函数表：命中函数名时它比 learn 索引精确得多
    const fn = await officeFunctionsSearch(q, limit).catch(() => []);
    if (fn.length) return fn;
    return microsoftSearch(q, limit).catch(() => []);
  }
  if (/cloudflare\.com$/.test(h)) {
    return cloudflareSearch(q, limit).catch(() => []);
  }
  return [];
}

module.exports = { searchOnHost, githubDocsSearch, microsoftSearch, cloudflareSearch, officeFunctionsSearch, loadOfficeFunctionIndex };
