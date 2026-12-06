// server/search-360.js —— 360 搜索（免 key）结果解析
// 为什么需要它：原来免 key 通道是 "Bing HTML → DDG 兜底"。
// 实测发现这两个通道在无 cookie 的自动请求下基本不可用：
//   · cn.bing.com 返回的所谓"结果"全是广告（陌陌、百度知道、QQ 下载站），
//     无论查询是什么，都拿不到真实页面，VLOOKUP 这类查询连一条 support.microsoft.com 都没有；
//   · html.duckduckgo.com 直连失败（fetch failed）。
// 检索源本身是坏的，后续无论怎么优化判定规则都只会得到"证据不足"。
// 360 搜索在同样条件下能返回真实结果页，因此改为优先使用。
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

// 从 360 结果页 HTML 里抽 [{title, url, snippet}]
function parse360(html, limit = 8) {
  const out = [];
  const seen = new Set();
  // 结果卡片：<h3 ...><a ... data-mdurl="真实地址" ...>标题</a></h3>
  // data-mdurl 是 360 提供的真实目标地址，避免再去跟随 /link?m= 跳转
  const re = /<h3[^>]*>([\s\S]*?)<\/h3>/g;
  let m;
  while ((m = re.exec(html)) !== null && out.length < limit) {
    const block = m[1];
    const a = block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const attrs = a[1];
    const title = decodeEntities(a[2].replace(/<[^>]+>/g, '')).trim();
    let url = '';
    const md = attrs.match(/data-mdurl="([^"]+)"/);
    if (md) url = decodeEntities(md[1]);
    if (!url) {
      const href = attrs.match(/href="([^"]+)"/);
      if (href && /^https?:\/\//.test(href[1])) url = decodeEntities(href[1]);
    }
    if (!/^https?:\/\//.test(url)) continue;
    // 360 自家的导航/聚合/图片/影视页不是我们要的来源
    if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:so|hao|image|tv|wenku|ai|ranks|map|baike)\.360\.(?:com|cn)\//.test(url)) continue;
    // 站内搜索页与图片搜索同样没有可核对正文
    if (/\/(?:s|i)\?(?:q|src)=|[?&](?:q|word)=/.test(url) && !/\.(?:com|cn|org|io|net)\/[^?]+\?/.test(url.replace(/^https?:\/\/[^/]+/, ''))) continue;
    if (/(?:image|video|map|news)\./i.test(url)) continue;
    // 360 的广告/点击计费链（e.so.com/search/eclk、/mid、fanyi 等）：
    // 这些是推广位，目标页与查询无关，会把真实结果挤掉。
    if (/^(?:https?:\/\/)?(?:e|fanyi|m)\.so\.com\//i.test(url)) continue;
    // 360 的反馈/纠错/帮助入口，不是搜索结果
    if (/\/(?:feedback|jubao|about|privacy|terms)\.html/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    // 摘要：紧跟 h3 的 p 或 span
    let snippet = '';
    const after = html.slice(m.index + m[0].length, m.index + m[0].length + 800);
    const sm = after.match(/<(?:p|span|div)[^>]*>([\s\S]{10,300}?)<\/(?:p|span|div)>/);
    if (sm) snippet = decodeEntities(sm[1].replace(/<[^>]+>/g, '')).trim();
    out.push({ title, url, snippet });
  }
  return out;
}

/**
 * @param {string} query
 * @param {function} fetchRawHTML  注入的抓取函数 (url, timeout, body, method, scope) => Promise<string>
 * @param {number} timeout
 * @param {object} scope
 */
// 360 在请求频繁时会返回"访问异常页面"（含安全验证/验证码）。
// 这种响应状态码是 200、长度约 10KB，看起来像正常页面，但一条结果都没有；
// 如果不识别，会被误判成"检索不到相关页面"，进而让整句判成证据不足。
function isBlockedPage(html) {
  if (!html) return true;
  if (html.length < 20000 && /(?:访问异常|安全验证|验证码|captcha|访问过于频繁)/i.test(html)) return true;
  if (/<title>\s*访问异常页面\s*<\/title>/i.test(html)) return true;
  return false;
}

// 同一个查询短时间内重复打 360 会触发风控，这里做简单的节流：
// 两次请求之间至少间隔 MIN_GAP 毫秒，避免整篇文章的并发检索把自己打封。
const MIN_GAP = 900;
let lastCall = 0;
let blockedUntil = 0;

async function search360(query, fetchRawHTML, timeout, scope) {
  const now = Date.now();
  if (now < blockedUntil) {
    // 已处于风控冷却期，直接跳过，让上层换其他通道
    return [];
  }
  const wait = Math.max(0, MIN_GAP - (now - lastCall));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();

  const url = 'https://www.so.com/s?q=' + encodeURIComponent(query);
  const html = await fetchRawHTML(url, timeout, null, 'GET', scope, { 'User-Agent': UA });
  if (isBlockedPage(html)) {
    // 冷却 60 秒：这段时间内不再浪费请求，交给 Bing 兜底
    blockedUntil = Date.now() + 60000;
    return [];
  }
  return parse360(html, 8);
}

module.exports = { search360, parse360, isBlockedPage, UA };
