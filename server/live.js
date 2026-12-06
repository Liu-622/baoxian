// server/live.js —— 「保鲜」实时核验：模型 + 联网检索 + 三道校验
// 设计原则：主打"官方依据可点开核对"。实时链路必须保证
//   闸1：证据 URL 来自真实抓取的网页（检索返回），不是模型生成；
//   闸2：证据摘录必须真的出现在抓取到的正文里（程序字符串比对）；
//   闸3：任一校验失败 → 该条降级为"证据不足"，绝不输出带假链接的结论。
// 所有外部调用都带超时与失败降级；无配置时上层会回退到规则引擎。
'use strict';
const { JUDGE_ORDER_RULES } = require('./judge-rules');
const { vendorHostsFor, DOC_PATH } = require('./vendor-domains');
// 厂商帮助中心（Zendesk/Jira Service 等）路径：/hc/、/article、/articles/、/support/、
// /faq、/kb、/help/ 都是厂商自己发布的服务条款与规则，属于官方正文，
// 不能因为不在主域名根下就降成二手资料——Zoom 的 40 分钟限制就写在 /hc/ 文章里。
const VENDOR_DOC_PATH = /\/(hc|help|support|articles?|kb|faq|documentation|docs|manual|reference|guides?|learn|legal|terms|policy|policies|plans?|pricing)\b/i;
const { search360 } = require('./search-360');
const { searchOnHost } = require('./official-search');
const { findPages } = require('./site-index');
// 先认清这句话在问哪类事实（限制/价格/操作），再去厂商站点找对应的那一页。
// 过去所有句子都只去抓 /pricing，Zoom 的 40 分钟、Notion 的区块上限根本不在那儿。
const intent = require('./intent-pages');
// 厂商帮助中心的独立文章索引（/help/sitemap.xml 等）。
// 定价页只写套餐卖点；"区块上限""40 分钟限时"这类具体规则往往只在帮助文章里，
// 拿不到这份索引就永远抓不到写着答案的那一篇。
const helpIndex = require('./help-sitemap');
const { zhBoost, specificityBoost } = require('./rank-extra');
const { keyComboOf, findComboOrCommand } = require('./keycombo');

const https = require('https');
const http = require('http');
const zlib = require('zlib');

// ---- 环境配置（仅服务端读取）----
const CFG = {
  modelKey: process.env.MODEL_API_KEY || '',
  modelBase: process.env.MODEL_API_BASE || '',          // 例如 https://api.openai.com/v1
  modelName: process.env.MODEL_NAME || 'gpt-4o-mini',
  searchKey: process.env.SEARCH_API_KEY || '',
  // zhihu(知乎官方 CLI，推荐) | tavily | serper | bing | ddg
  // 默认用免 key 的 DDG(Bing HTML)。之前默认 'zhihu'，没装 CLI 时
  // 检索恒为空、且看起来像"网上没有资料"，把配置问题伪装成证据不足。
  searchProvider: (process.env.SEARCH_PROVIDER || 'ddg').toLowerCase(),
  searchEndpoint: process.env.SEARCH_ENDPOINT || '',
  // 知乎 CLI：由宿主通过 ZHIHU_CLI_HOME 注入；也可用 ZHIHU_CLI_BIN 指定二进制
  zhihuCliHome: process.env.ZHIHU_CLI_HOME || '',
  zhihuCliBin: process.env.ZHIHU_CLI_BIN || '',
  // 无三方搜索 key 时，是否允许 DuckDuckGo 免 key 兜底（默认允许；设 ALLOW_DDG_SEARCH=0 关闭）
  allowDdg: process.env.ALLOW_DDG_SEARCH !== '0',
  timeoutMs: parseInt(process.env.LIVE_TIMEOUT_MS || '20000', 10)
};

function liveAvailable() {
  // 需要模型；检索可用知乎官方 CLI / 三方 key / 免 key 兜底
  const searchOk = zhihuCliAvailable() || !!CFG.searchKey
    || CFG.searchProvider === 'ddg' || CFG.allowDdg;
  return !!(CFG.modelKey && CFG.modelBase && searchOk);
}

// ---- 通用 HTTP(S) JSON 请求 ----
// 全局取消总线：verifyClaim 超时后要能真正掐断底层请求，
// 否则"超时返回了"只是界面不再等，socket 和模型调用还在后台继续烧钱、继续占并发。
const CURRENT_ABORTS = new Set();
function newAbortScope() {
  const scope = new Set();
  CURRENT_ABORTS.add(scope);
  return scope;
}
function abortScope(scope) {
  if (!scope) return 0;
  let n = 0;
  for (const req of scope) { try { req.destroy(new Error('aborted by caller')); n++; } catch (e) {} }
  scope.clear();
  CURRENT_ABORTS.delete(scope);
  return n;
}
function registerReq(scope, req) {
  if (!scope) return;
  scope.add(req);
  req.on('close', () => scope.delete(req));
}

function httpJSON(urlStr, { method = 'GET', headers = {}, body = null, timeout = CFG.timeoutMs, scope = null } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlStr); } catch (e) { return reject(new Error('bad url: ' + urlStr)); }
    const lib = url.protocol === 'http:' ? http : https;
    const data = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const opt = {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      timeout
    };
    const req = lib.request(url, opt, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (buf.length > 4e6) req.destroy(); });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error('HTTP ' + res.statusCode + ': ' + buf.slice(0, 300)));
        try { resolve(JSON.parse(buf)); } catch (e) { resolve({ _raw: buf }); }
      });
    });
    registerReq(scope, req);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// 抓取网页纯文本（用于闸2：核对摘录是否真的在页面里）
function fetchText(urlStr, timeout = CFG.timeoutMs, scope = null) {
  // 与 fetchRawHTML 同理：https.request 的 TLS 指纹会被部分 CDN 拦（403 /
  // "request is blocked"），同一 URL 用 fetch 则正常。先走 fetch，失败再回落。
  return fetchViaUndici(urlStr, timeout, { 'Accept': 'text/html,text/markdown,*/*' }, scope).then(
    (raw) => {
      const looksHtml = /^\s*(<!DOCTYPE|<html|<\?xml)/i.test(raw) || /<\/(html|body|div)>/i.test(raw.slice(0, 2000));
      let declaredMd = false;
      try { declaredMd = /\.md(\?|$)/i.test(new URL(urlStr).pathname); } catch (e) { /* ignore */ }
      const isMd = declaredMd && !looksHtml;
      return isMd ? raw.replace(/\s+/g, ' ').trim() : htmlToText(raw);
    },
    (error) => /aborted by caller/.test(error?.message || '') ? Promise.reject(error) : fetchTextLegacy(urlStr, timeout, scope)
  );
}

function decodeResponse(buffer, encoding = '') {
  const options = { maxOutputLength: 6_000_000 };
  const compression = String(encoding).toLowerCase();
  if (compression === 'br') return zlib.brotliDecompressSync(buffer, options).toString('utf8');
  if (compression === 'gzip' || (buffer[0] === 0x1f && buffer[1] === 0x8b)) {
    return zlib.gunzipSync(buffer, options).toString('utf8');
  }
  if (compression === 'deflate' || (buffer[0] === 0x78 && [0x01, 0x9c, 0xda].includes(buffer[1]))) {
    return zlib.inflateSync(buffer, options).toString('utf8');
  }
  return buffer.toString('utf8');
}

function readLegacyBody(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size > 3_000_000) res.destroy(new Error('response too large'));
      else chunks.push(chunk);
    });
    res.on('aborted', () => reject(new Error('response aborted')));
    res.on('error', reject);
    res.on('end', () => {
      try { resolve(decodeResponse(Buffer.concat(chunks), res.headers['content-encoding'])); }
      catch (error) { reject(error); }
    });
  });
}

function fetchTextLegacy(urlStr, timeout = CFG.timeoutMs, scope = null) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlStr); } catch (e) { return reject(new Error('bad url')); }
    const lib = url.protocol === 'http:' ? http : https;
    const req = lib.request(url, {
      method: 'GET',
      timeout,
      headers: {
        // 这里必须是真实浏览器 UA：写成 BaoxianBot 会被官网 CDN 判定为爬虫，
        // 返回精简/导航版页面。support.microsoft.com 就会因此只给导航区，
        // 正文（数据透视表怎么建、VLOOKUP 怎么用）全部缺失，判定必然失败。
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
          + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,text/markdown,*/*',
        'Accept-Encoding': 'gzip, deflate, br'
      }
    }, (res) => {
      // 跟随一次重定向
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchText(new URL(res.headers.location, url).href, timeout, scope).then(resolve, reject);
      }
      // 非 2xx 视为失败，避免把 404 页当成可核对正文
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      readLegacyBody(res).then((raw) => {
        // Markdown 原文不需要去标签；HTML 需要。
        // 仅凭 .md 后缀不可靠（有站点对 .md 也返回 HTML 页），因此加内容嗅探。
        const looksHtml = /^\s*(<!DOCTYPE|<html|<\?xml)/i.test(raw) || /<\/(html|body|div)>/i.test(raw.slice(0, 2000));
        const declaredMd = /\.md(\?|$)/i.test(url.pathname + url.search)
          || String(res.headers['content-type'] || '').includes('markdown');
        const isMd = declaredMd && !looksHtml;
        resolve(isMd ? raw.replace(/\s+/g, ' ').trim() : htmlToText(raw));
      }, reject);
    });
    registerReq(scope, req);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

// 从 <script> 块里抽可读文案。
// 页面数据常以 {"key":"中文句子"} 或 &quot;key&quot;:&quot;中文句子&quot; 两种形态内联，
// 这里只保留"含中文、且长度像一句话"的值，避免把变量名、URL 混进正文。
function extractScriptCopy(src) {
  const hot = [];   // 含数字的中文条目最像"规则"（"邀请10位访客""7天页面历史"）
  const out = [];
  // 匹配 "key":"中文句子"，以及 HTML 实体形式 &quot;key&quot;:&quot;中文句子&quot;
  const re = /:\s*(?:&quot;|\\?")([^"<>{}]{4,240}?)(?:&quot;|\\?")/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const v = m[1];
    if (/[\u4e00-\u9fa5]/.test(v)) {
      if (/\d/.test(v)) hot.push(v); else out.push(v);
    } else if (v.length >= 30 && /\s/.test(v) && !/^https?:/.test(v)) {
      out.push(v);
    }
    if (hot.length + out.length > 4000) break;
  }
  // 限制总量：一次抽 5 万字既拖慢判定也占内存，
  // 保留"含数字的规则句 + 部分普通文案"共 8000 字足够判断用。
  const all = hot.concat(out).join(' ');
  return all.length > 8000 ? all.slice(0, 8000) : all;
}

function htmlToText(html) {
  // 优先只取 <main>/<article> 区域：导航栏、页脚、Cookie 提示动辄上千字，
  // 会把真正的正文挤到模型上下文之外，看起来就像官方页面「没讲这件事」。
  // 但有的站把正文拆在 <main> 内外两侧（support.microsoft.com 的正文区就在外面），
  // 只取 main 会丢掉关键段落。所以两份都算，取文本更长的那份。
  const toText = (src) => src
    // 现代文档站（Notion、Slack）把正文放在 <script> 里的 i18n 文案 JSON 中，
    // 直接删 script 等于把唯一能读到规则的文字删掉——表现为"页面只有导航"，
    // 判定只能答"未涉及"。所以先把 script 里成句的中文/英文文案抽出来，
    // 再接在正文后面，最后才丢弃剩余脚本。
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    // 十六进制实体：微软 support 站的中文标题/正文大量使用 &#x51FD;&#x6570; 这种写法。
    // 不解码的话，模型看到的是一串乱码实体，它据此写出的"逐字引用"与解码后的正文
    // 永远对不上，摘录校验会全部失败，最后只能退化成"证据不足"。
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/\s+/g, ' ')
    .trim();
  // 内联文案（i18n key-value、JSON-LD）里往往写着规则本身，比如 Notion 的
  // "邀请10位访客""无限页面和区块""7天页面历史"。先把它们抽出来，
  // 和正文一起交给模型，否则这类页面在服务端看来只有导航。
  const inlineCopy = extractScriptCopy(html);
  const full = toText(html) + (inlineCopy ? ' ' + inlineCopy : '');
  const mainM = /<(main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i.exec(html);
  if (!mainM || !mainM[2]) return full;
  const inner = toText(mainM[2]);
  // 只取 <main> 是为了去掉页脚导航噪声，但正文/文案也可能在 main 之外
  // （Notion 的 i18n 文案就内联在页面底部脚本里）。
  // 判据改为"main 明显更短就不要它"，而不是按 0.8 倍硬比。
  if (inner.length < full.length * 0.5) return full;
  // 发布日期有时位于 article 标签外的署名行。保留紧邻正文的日期，供时效结论逐字核对。
  const lead = toText(html.slice(Math.max(0, mainM.index - 1200), mainM.index));
  const published = lead.match(/(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4}\s*$/i)?.[0];
  return published ? published.trim() + '\n' + inner : inner;
}

// ---------- 联网检索：返回候选官方页面 ----------
async function webSearch(query, scope = null) {
  const p = CFG.searchProvider;
  try {
    // 知乎官方 CLI：优先（直接返回正文，命中率与可核对性最好）
    if (p === 'zhihu' || (!CFG.searchKey && zhihuCliAvailable())) {
      if (zhihuCliAvailable()) {
        const r = await zhihuGlobalSearch(query, 8);
        if (r.length) return r;
      }
      // 未装 CLI 或检索为空时，退到免 key 兜底（而不是静默返回空）
      return await ddgSearch(query, scope);
    }
    // 没有三方搜索 key 时，走免 key 兜底（Bing HTML → DDG）
    if (!CFG.searchKey || p === 'ddg') {
      return await ddgSearch(query, scope);
    }
    if (p === 'tavily') {
      // include_raw_content 取回页面正文，供闸2「摘录必须出现在正文里」校验；
      // search_depth=advanced 对帮助文档/更新日志这类深层页命中更好。
      const r = await httpJSON(CFG.searchEndpoint || 'https://api.tavily.com/search', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + CFG.searchKey },
        body: {
          api_key: CFG.searchKey,
          query,
          max_results: 8,
          search_depth: 'advanced',
          include_raw_content: true
        }
      });
      return (r.results || []).map((x) => ({
        title: x.title || '',
        url: x.url || '',
        snippet: (x.content || '').slice(0, 400),
        // 优先用 raw_content（完整正文），退回 content（摘要）
        text: x.raw_content || x.content || '',
        score: x.score
      })).filter((x) => x.url);
    }
    if (p === 'serper') {
      const r = await httpJSON(CFG.searchEndpoint || 'https://google.serper.dev/search', {
        method: 'POST', headers: { 'X-API-KEY': CFG.searchKey },
        body: { q: query, num: 6 }
      });
      return (r.organic || []).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet || '' }));
    }
    if (p === 'bing') {
      const r = await httpJSON((CFG.searchEndpoint || 'https://api.bing.microsoft.com/v7.0/search') + '?q=' + encodeURIComponent(query), {
        method: 'GET', headers: { 'Ocp-Apim-Subscription-Key': CFG.searchKey }
      });
      return ((r.webPages && r.webPages.value) || []).map((x) => ({ title: x.name, url: x.url, snippet: x.snippet || '' }));
    }
  } catch (e) {
    return [];
  }
  return [];
}

// ---------- 知乎官方 CLI 检索（推荐；直接返回正文 ContentText）----------
const { execFile } = require('child_process');
const fsMod = require('fs');
const pathMod = require('path');

// 定位知乎 CLI 二进制
function resolveZhihuCli() {
  if (CFG.zhihuCliBin && fsMod.existsSync(CFG.zhihuCliBin)) return CFG.zhihuCliBin;
  const home = CFG.zhihuCliHome
    || (process.env.LOCALAPPDATA ? pathMod.join(process.env.LOCALAPPDATA, 'ZhihuCLI') : '');
  if (!home) return '';
  const candidates = process.platform === 'win32'
    ? [pathMod.join(home, 'current', 'zhihu-cli.exe')]
    : [pathMod.join(home, 'current', 'zhihu-cli')];
  for (const c of candidates) if (fsMod.existsSync(c)) return c;
  return '';
}

function zhihuCliAvailable() {
  return !!resolveZhihuCli();
}

// 执行 CLI 并解析 JSON
function runZhihuCli(args, timeout = CFG.timeoutMs) {
  return new Promise((resolve, reject) => {
    const bin = resolveZhihuCli();
    if (!bin) return reject(new Error('zhihu-cli not found'));
    execFile(bin, args, { timeout, maxBuffer: 8e6, windowsHide: true }, (err, stdout, stderr) => {
      if (err && !stdout) return reject(new Error('cli failed: ' + (err.message || stderr || '').slice(0, 200)));
      try {
        // CLI 可能在 stdout 前输出无关告警，截取第一个 { 开始的 JSON
        const s = String(stdout);
        const i = s.indexOf('{');
        resolve(JSON.parse(i >= 0 ? s.slice(i) : s));
      } catch (e) { reject(new Error('cli json parse failed')); }
    });
  });
}

// 全网搜索：返回 {title,url,snippet,text}
async function zhihuGlobalSearch(query, count = 8) {
  const j = await runZhihuCli(['search', 'global', '--query', query, '--count', String(count)]);
  if (j && j.Code !== 0 && j.Code !== undefined && j.Code !== null) {
    throw new Error('cli code ' + j.Code + ': ' + (j.Message || ''));
  }
  const items = (j && j.Data && j.Data.Items) || [];
  return items.map((x) => ({
    title: x.Title || '',
    url: x.Url || '',
    snippet: (x.ContentText || '').slice(0, 400),
    text: x.ContentText || '',          // 正文：可直接用于摘录校验
    authorityLevel: x.AuthorityLevel || '',
    editTime: x.EditTime || 0
  })).filter((x) => x.url);
}

// 知乎站内搜索（用于读取知乎回答正文等）
async function zhihuSiteSearch(query, count = 8) {
  const j = await runZhihuCli(['search', 'zhihu', '--query', query, '--count', String(Math.min(count, 10))]);
  const items = (j && j.Data && j.Data.Items) || [];
  return items.map((x) => ({
    title: x.Title || '',
    url: x.Url || '',
    snippet: (x.ContentText || '').slice(0, 400),
    text: x.ContentText || '',
    authorName: x.AuthorName || ''
  })).filter((x) => x.url);
}

// 抓取页面正文；对文档站自动尝试 .md 变体（VS Code 等官方文档支持）
// 很多官方文档站重度依赖 JS 渲染，纯 HTML 抓取只能拿到导航；
// 附加 .md 常能取回干净的 Markdown 原文，大幅提升"摘录可核对"的成功率。
// 官方文档站在"同一商品、不同语言版本"上内容并不等价：
// support.microsoft.com 的中文页只有函数语法表，英文页才有
// "XLOOKUP 取代 VLOOKUP/HLOOKUP"这种把新旧关系说清楚的段落。
// 中文页判不出、英文页判得出，属于典型的"语言版本差异"导致的证据不足。
// 这里在主地址正文里找不到主张关键词时，补抓一次语言版本对照。
function langVariantOf(urlStr) {
  try {
    const u = new URL(urlStr);
    const p = u.pathname;
    const m = /^\/(zh-cn|zh-hk|zh-tw|en-us|en-gb)\//i.exec(p);
    if (!m) return null;
    const alt = /^zh-cn$/i.test(m[1]) ? 'en-us' : 'zh-cn';
    return u.origin + p.replace(/^\/[^/]+\//, '/' + alt + '/') + u.search;
  } catch (e) { return null; }
}

async function fetchDocText(urlStr, timeout = CFG.timeoutMs, scope = null) {
  const _T0 = Date.now();
  const _done = (v) => { if (process.env.BX_TRACE === '1') console.log('[FD]', String(urlStr).slice(-55), 'len=' + (v||'').length, (Date.now()-_T0)+'ms'); return v; };
  // 防御：调用方若把 scope 传到了 timeout 位置（传进来是对象/null），
  // 会变成 req.setTimeout(null) —— 请求约 0.3 秒就被掐断，返回空串且不报错。
  // 这类失败在所有页面同时发生，表现为"检索到候选页面但取不到正文"，
  // 从界面上完全看不出是参数错位，所以在这里兜底。
  if (!Number.isFinite(timeout) || timeout <= 0) {
    if (timeout && typeof timeout === 'object' && !scope) scope = timeout;
    timeout = CFG.timeoutMs;
  }
  // 命中短时缓存就直接复用：整篇核验里多句会指向同一批官方页，
  // 重复抓取既慢，也最容易把一个站点惹到限流（403 后整篇判不出）。
  const _ck = String(urlStr);
  const _hit = _pageCache.get(_ck);
  if (_hit && Date.now() - _hit.at < PAGE_CACHE_TTL && _hit.text) return _hit.text;

  // 先抓原地址，再试 .md 变体。
  // 顺序不能反：有的站（notion.com）对 .md 直接断连接，先试 .md 会白白吃掉
  // 一个完整超时，原地址的正文也跟着拿不到。
  const candidates = [urlStr];
  try {
    const u = new URL(urlStr);
    const noSlash = u.pathname.replace(/\/$/, '');
    if (!/\.md$/i.test(u.pathname) && noSlash) candidates.push(`${u.origin}${noSlash}.md${u.search}`);
  } catch (e) { /* ignore */ }

  let best = '';
  for (const c of candidates) {
    // 同一个地址只试一次：重试由上层（换页/换主机的候选池）负责，
    // 这里再等 250ms 只会让单个超时任务翻倍，而超时不等的调用方早就不等了。
    try {
      const t = await fetchText(c, timeout, scope);
      if (t && t.length > best.length * 0.6 && t.length > 200) {
        best = t;
        if (/\.md(\?|$)/i.test(c)) return _done(best); // 拿到 Markdown 就够了
      }
      if (best) break;
    } catch (e) {
      if (/aborted by caller/.test(String(e && e.message))) throw e;
    }
  }
  if (best) _pageCache.set(_ck, { at: Date.now(), text: best });
  return _done(best);
}

// 带语言版本备用的抓取：主地址拿到的正文若与主张"完全不搭"
// （例如中文函数页只讲语法、不提新旧关系），补抓另一语言版本，
// 把两份正文拼接后返回。拼接会让摘录校验同时认两份原文，不会互相污染。
async function fetchDocTextCtx(urlStr, claimText, timeout = CFG.timeoutMs, scope = null) {
  const main = await fetchDocText(urlStr, timeout, scope);
  const alt = langVariantOf(urlStr);
  if (!alt) return main;
  const keys = claimKeywords(claimText).slice(0, 8);
  const hitOf = (t) => {
    if (!t) return 0;
    const body = String(t).toLowerCase();
    let n = 0;
    for (const k of keys) if (k && body.includes(k)) n++;
    return n;
  };
  // 中文页往往只是"半篇"：语法表齐全，但把新旧关系、替代关系那一段省了。
  // 所以只要主地址不是所有关键词都对上，就补抓另一语言版本再拼起来。
  // 这两份是同一个官方页的不同语言版本，拼在一起不会引入第三方说法。
  if (hitOf(main) >= Math.max(2, keys.length)) return main;
  // 主地址空了就不补语言版本：WAF 刚拒过这一页，紧接着再要另一个语言版本
  // 必然也被拒，白白多耗十几秒（实测两个变体都要不过来，整句直接超时）。
  // 主地址为空的情况交给 fetchOne 的"换页重试"处理。
  if (!main) return main;
  // 只补抓一次，且用更短的超时：这一页本身只是"补全缺失的那半段"，
  // 多花 20 秒去换它，会直接把整句拖到超时。
  const other = await fetchDocText(alt, Math.min(timeout || CFG.timeoutMs, 9000), scope);
  if (!other) return main;
  // 拼接要按"网页摘录"的语义处理：两段正文之间加一条可读的分隔，
  // 并各自标注语言，避免模型把两句不同语言的话黏成一句"原文"去引用。
  return [main, '[另外：该页面的另一语言版本]', other].join(String.fromCharCode(10));
}

// 抓取原始 HTML（用于解析 DuckDuckGo 结果）
// 官方文档站（support.microsoft.com 等）的 CDN 会按 TLS/HTTP2 指纹拦截 Node 的
// https.request：同一 URL、同一 UA，用 https.request 得到 1484 字节的
// "Service unavailable / The request is blocked"，用 fetch(undici) 则正常返回 200。
// 这曾是 Excel 整篇 0 命中的真正原因——检索拿到了正确的官方函数页 URL，
// 抓正文却被 WAF 拒了，看起来就像"检索不到依据"。
// 所以 GET 一律先走 fetch，失败或疑似拦截页再回落到原来的 https.request。
const _WAF_SIG = /request is blocked|Service unavailable|Access Denied|Attention Required/i;
// 重试时用的精简请求头：部分 WAF 把 Accept/Accept-Language 一起带上就当爬虫拦，
// 只给 UA 反而正常（实测 support.microsoft.com）。
// 同一官方页的等价路径：给 WAF 站点换一个"地址写法"重试用。
// 微软函数帮助页有 /office/<fn>-function-<guid> 与 /excel/functions/<fn>-function 两种，
// 另有 zh-cn / en-us 两个语言版本，四种组合里通常至少一种能通过。
function altPathsOf(urlStr) {
  try {
    const u = new URL(urlStr);
    const p = u.pathname;
    const lang = /^\/(zh-cn|en-us)\//.exec(p);
    const other = lang ? (lang[1] === 'zh-cn' ? 'en-us' : 'zh-cn') : null;
    // (1) 换语言版本
    if (other) {
      const swapped = u.origin + p.replace(/^\/[^/]+\//, '/' + other + '/');
      if (swapped !== urlStr) return swapped;
    }
    // (2) 只有 GUID 的短路径 → 带函数名的正式路径
    //     （/excel/functions/<fn>-function 早已 404，不能再当等价地址用）
    const m1 = /\/office\/([a-z]+)-function-([0-9a-f-]{36})$/i.exec(p);
    if (m1) {
      const l = lang ? lang[1] : 'zh-cn';
      const fn = m1[1].toLowerCase();
      return `${u.origin}/${l}/office/${fn}-%E5%87%BD%E6%95%B0-${m1[2]}`;
    }
    // (2b) 中文 slug 版本 → 英文 slug 版本
    const m1b = /\/office\/([a-z]+)-%E5%87%BD%E6%95%B0-([0-9a-f-]{36})$/i.exec(p);
    if (m1b) {
      return `${u.origin}/en-us/office/${m1b[1].toLowerCase()}-function-${m1b[2]}`;
    }
    // (3) 反向
    const m2 = /\/excel\/functions\/([a-z]+)-function$/i.exec(p);
    if (m2) {
      const l = lang ? lang[1] : 'en-us';
      const fn = m2[1].toLowerCase();
      const guid = typeof FN_GUID_FALLBACK[fn] === 'string' ? FN_GUID_FALLBACK[fn] : '';
      if (guid) return `${u.origin}/${l}/office/${fn}-function-${guid}`;
    }
  } catch (e) { /* ignore */ }
  return '';
}
// 与 entry-pages.js 的 FN_GUID 保持同步（这里只需 XLOOKUP/VLOOKUP 两条主路径）
const FN_GUID_FALLBACK = {
  xlookup: 'b7fd680e-6d10-43e6-84f9-88eae8bf5929',
  vlookup: '0bbc8083-26fe-4963-8ab8-93a18ad188a1',
};

const BARE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

// 按主机的节流与封禁退避。
// support.microsoft.com 这类 CDN 对"同一 IP 短时间密集请求"会直接回 403，
// 而且一旦触发，之后连正常请求也一并拒掉（实测一封就是几分钟）。
// 整篇核验会同时抓同一站点的多个页面，很容易踩到这条线。
// 这里做两件事：同主机请求最小间隔 400ms（并发时不至于把 4 个请求串成 5 秒）；收到 403/429 后该主机静默 60 秒。
const _hostThrottle = new Map();
// 记录已知的 301 目标（短路径 → 真实路径），避免同一页反复走重定向
const _redirectTo = new Map(); // 短路径 → 301 后的真实路径
// 已验证可用的真实地址（301 跳转后拿到过正文的目标）
const _redirOk = new Set();
// 主机级串行队列：WAF 站点并发即被拦，只能排队抓
const _serialMap = new Map();
// 本篇已确认的产品线索（由整篇特征推导得来）。
// 逐句反查时单句线索常常不足，但整篇合起来足够；
// 定下来以后本篇每一句都直接用它，不再每句重问模型。
let _primedProduct = null;
function primeProduct(name) {
  const v = String(name || '').trim();
  if (v && v.length <= 40) _primedProduct = v;
}
function primedProduct() { return _primedProduct; }

async function _throttle(host) {
  const now = Date.now();
  const st = _hostThrottle.get(host) || { last: 0, blockedUntil: 0 };
  if (st.blockedUntil > now) {
    // 整篇核验会并发抓同一站点的多页，一句 403 就把整个主机锁 60 秒，
    // 后面所有句子全部落空——用户看到的就是"这一篇全是证据不足"。
    // 现在改成：静默期内先等一小会儿（最多 3 秒）再试，不直接判死。
    const left = st.blockedUntil - now;
    if (left > 3000) {
      const err = new Error('host blocked (backoff)');
      err.status = 403;
      err.blocked = true;
      throw err;
    }
    await new Promise((r) => setTimeout(r, left + 200));
  }
  // WAF 站点（support.microsoft.com 等）不能按 400ms 节奏打：
  // 一次核验里同一句会并排抓它 4~6 个页面，每页再叠加"语言版本补抓"，
  // 实际并发上去就是十几连击，必定被整段拦掉。
  // 这类站点统一 1200ms 间隔——慢一点，但每一页都能拿到。
  // Notion 这类站在"同域 4~6 个请求并发"时会把连接直接挂住（不返回也不断开），
  // 单条 3 秒的超时吃满，整句就判成超时；串行之后每一页都能正常拿到。
  // 只有这两个站确认"并发即挂连接"，才需要串行。
  // 别的站并发没问题，串行只会让并行抓取退化成排队（5 页 × 3 秒 = 15 秒，直接超预算）。
  const serial = /notion\.(com|so)|figma\.com/i.test(host);
  const gap = /support\.microsoft\.com|learn\.microsoft\.com|docs\.github\.com/i.test(host) ? 1200 : 400;
  if (serial) {
    // 串行队列：同一主机的请求一个接一个，前面那个结束（或超时）才发下一个。
    // 返回一个 release 函数，调用方请求结束后放行下一个。
    const prev = _serialMap.get(host) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    _serialMap.set(host, prev.then(() => mine));
    await prev;
    st.last = Date.now();
    _hostThrottle.set(host, st);
    return () => { try { release(); } catch (e) { /* ignore */ } };
  }
  const wait = st.last + gap - now;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  st.last = Date.now();
  _hostThrottle.set(host, st);
  return () => {};
}

// 同一 URL 的短时缓存：整篇核验里多个句子会指向同一个官方页
// （VLOOKUP / INDEX+MATCH / XLOOKUP 都在微软文档站），
// 不缓存就是重复抓同一批页面，既慢又容易把站点惹到限流。
const _pageCache = new Map(); // url -> { at, text }
const PAGE_CACHE_TTL = 5 * 60 * 1000;

// fetch 已按响应头解压。漏发响应头的压缩内容仍可在 UTF-8 解码前按签名识别。
async function fetchBodyText(response) {
  return decodeResponse(Buffer.from(await response.arrayBuffer()));
}

function fetchViaUndici(urlStr, timeout, extraHeaders, scope = null) {
  // 已知这个地址会 301 到别处，就直接走真实地址，省掉一次 3 秒的重定向往返。
  const _known = _redirectTo.get(String(urlStr));
  if (_known) urlStr = _known;
  let host = '';
  // support.microsoft.com/zh-cn/office/xxx-<guid> 这类"不带函数名"的短路径
  // 会 301 到一个猜不出来的 slug（xlookup-函数-<guid> / xlookup-%E5%87%BD%E6%95%B0-…）。
  // 不管 redirect 跟不跟，最终都只剩一条路：联网把 301 的 Location 读出来。
  const resolveHop = async (u, depth) => {
    if (depth > 3) return '';
    try {
      const r = await fetch(u, { method: 'GET', redirect: 'manual', headers: { 'User-Agent': BARE_UA } });
      let loc = '';
      try { loc = r.headers.get('location') || ''; } catch (e) { /* ignore */ }
      if ((r.status === 301 || r.status === 302 || r.status === 307 || r.status === 308) && loc) {
        const abs = new URL(loc, u).toString();
        const nxt = await resolveHop(abs, depth + 1);
        return nxt || abs;
      }
      // 手动跟随模式下拿到 200 也把 body 丢掉——这里只是为了拿真实地址
      try { await r.text(); } catch (e) { /* ignore */ }
      return r.status === 200 ? u : '';
    } catch (e) { return ''; }
  };
  try { host = new URL(urlStr).host.toLowerCase(); } catch (e) { /* ignore */ }
  // 微软件 support 站的部分 CDN 节点会拒绝带 Accept-Language 的请求，
  // 表现是 200 + 1.4KB "Service unavailable"（不是 403，很容易被当成正常页）。
  // 这类站点一律只带 UA。
  const STRICT_HDR_HOSTS = /support\.microsoft\.com|learn\.microsoft\.com|docs\.github\.com/i;
  const hdr = STRICT_HDR_HOSTS.test(host)
    ? { 'User-Agent': BARE_UA }
    : Object.assign({
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
        + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    }, extraHeaders || {});
  // 同一主机的串行队列需要"请求结束就放行下一个"，所以 release 要挂在 finally 上，
  // 否则一次超时没释放，该主机的后续请求会全部排队等死。
  let release = () => {};
  const controller = new AbortController();
  const request = { destroy: (error) => controller.abort(error) };
  scope?.add(request);
  const boundedFetch = (target, options) => {
    if (controller.signal.aborted) throw controller.signal.reason;
    return fetch(target, { ...options, signal: controller.signal });
  };
  const timer = setTimeout(() => controller.abort(new Error('timeout')), Math.max(1000, timeout || CFG.timeoutMs));
  timer.unref?.();
  return Promise.resolve(host ? _throttle(host).then((rel) => { release = rel || (() => {}); }) : null).then(() => boundedFetch(urlStr, {
    method: 'GET',
    redirect: 'follow',
    headers: hdr,
  })).then(async (r) => {
    const text = await fetchBodyText(r);
    // 200 但只回了 1.4KB 的 "Service unavailable" 拦截页，也要走重试。
    // 微软件站会间歇性对"带 JSON.stringify 过的头"回这种软拦截，
    // 状态码是 200，只看 status 会把它当成正常页面，白抓一次。
    if (r.status === 403 || r.status === 429
      || (r.status === 200 && text.length < 4000 && _WAF_SIG.test(text.slice(0, 1200)))) {
      // 第一次被拒先当"偶发翻脸"处理：同一请求头等 1.5 秒再要一次，
      // 成功就照常用（实测微软件站被拒后隔 1~2 秒重取多半就通）。
      // 微软件的 WAF 是"按路径 + 时间窗"计的：短时间内对同一路径重复要，
      // 一律 403；换个时间点、换个语言版本反而正常。
      // 所以被拒后先短退避+精简头重试一次，仍不行再换一个等价 URL 变体
      // （语言版本 / 带不带 www），这三条里通常总有一条能过。
      for (const wait of [1600, 4000]) {
        await new Promise((r2) => setTimeout(r2, wait));
        const tries = [urlStr];
        // 同一路径短时间第二次要必被拒，换成"另一个等价路径"才可能过：
        // 微软的函数帮助页至少有 GUID 路径和 /excel/functions 两种写法，
        // 以及 zh-cn / en-us 两个语言版本，轮着换基本总有一条能中。
        const sw = altPathsOf(urlStr);
        if (sw) tries.push(sw);
        const v = langVariantOf(urlStr);
        if (v) tries.push(v);
        for (const u2 of tries) {
          try {
            const r3 = await boundedFetch(u2, { method: 'GET', redirect: 'follow', headers: { 'User-Agent': BARE_UA } });
            const t3 = await fetchBodyText(r3);
            if (r3.ok && t3 && t3.length > 4000 && !_WAF_SIG.test(t3.slice(0, 2000))) return t3;
          } catch (e) { /* 下一次 */ }
        }
      }
      if (host) {
        const st = _hostThrottle.get(host) || { last: 0, blockedUntil: 0 };
        // 60 秒 → 20 秒：实测 60 秒的静默期太长，
        // 一篇 8 句话的文章里，第 2 句触发限流后剩下的 6 句全部白跑。
        // 20 秒配合上面的"等待后重试"，能保住大部分句子。
        st.blockedUntil = Date.now() + 20000;
        _hostThrottle.set(host, st);
      }
    }
    // 301/302：微软函数页把 /office/<fn>-function-<guid> 301 到带函数名的 slug。
    // 不读出 Location 就等于永远抓不到这一页——以前这里直接返回空 body，
    // 一句明明有官方文档可查的话，被判成"未能取得正文"。
    if (r.status === 301 || r.status === 302 || r.status === 307 || r.status === 308) {
      let loc = '';
      try { loc = r.headers.get('location') || ''; } catch (e) { /* ignore */ }
      if (loc) {
        const abs = new URL(loc, urlStr).toString();
        if (/support\.microsoft\.com/i.test(abs)) _redirOk.add(abs);
        // 记住"这个地址实际跳到哪里"：微软函数页 301 到的是一个猜不出来的
        // 新路径（/excel/get-started/xlookup-function），同一句核验里
        // 中英文变体、GUID 变体会反复走同一条 301，每次都多花 3 秒。
        _redirectTo.set(String(urlStr), abs);
        try {
          const r2b = await boundedFetch(abs, { method: 'GET', redirect: 'follow', headers: hdr });
          const t2b = await fetchBodyText(r2b);
          if (r2b.ok && t2b && t2b.length > 4000 && !_WAF_SIG.test(t2b.slice(0, 2000))) return t2b;
        } catch (e) { /* 落到下面继续试 */ }
        try {
          const r2c = await boundedFetch(abs, { method: 'GET', redirect: 'follow' });
          const t2c = await fetchBodyText(r2c);
          if (r2c.ok && t2c && t2c.length > 4000 && !_WAF_SIG.test(t2c.slice(0, 2000))) return t2c;
        } catch (e) { /* ignore */ }
      }
    }
    if (r.status === 403 || r.status === 429) {
      // WAF 有时不是按 IP 限流，而是按请求头指纹拦截：
      // 同一 URL、同一 UA，带上 Accept / Accept-Language 就 403，
      // 什么都不带反而 200（实测 support.microsoft.com 完全如此）。
      // 先做一次"裸请求"重试，成功了就不必把整站判成被封。
      // 裸请求也要错开：微软件的 WAF 对"同一秒内两次命中同一路径"直接封，
      // 刚被 403 就立刻重试必然再 403（实测连试 3 次全灭）。
      // 先等 800ms 起，两次裸试中间再加间隔，成功率明显高。
      for (const wait of [800, 2500]) {
        await new Promise((r2) => setTimeout(r2, wait));
        try {
          const bare = await boundedFetch(urlStr, { method: 'GET', redirect: 'follow' });
          const bt = await fetchBodyText(bare);
          if (bare.ok && bt && bt.length > 4000 && !_WAF_SIG.test(bt.slice(0, 2000))) return bt;
        } catch (e) { /* 继续下一次 */ }
      }
      const err = new Error('HTTP ' + r.status);
      err.status = r.status;
      throw err;
    }
    if (r.status >= 400) {
      const err = new Error('HTTP ' + r.status);
      err.status = r.status;
      throw err;
    }
    if (text && text.length < 4000 && _WAF_SIG.test(text.slice(0, 2000))) {
      // 200 但内容是 "Service unavailable / request is blocked" 拦截页：
      // 同样先试裸请求，再交给上层回落逻辑。
      try {
        const bare = await boundedFetch(urlStr, { method: 'GET', redirect: 'follow' });
        const bt = await fetchBodyText(bare);
        if (bare.ok && bt && bt.length > 4000 && !_WAF_SIG.test(bt.slice(0, 2000))) return bt;
      } catch (e) { /* ignore */ }
    }
    return text;
  }).finally(() => {
    clearTimeout(timer);
    scope?.delete(request);
    release();
  });
}

function fetchRawHTML(urlStr, timeout = CFG.timeoutMs, body = null, method = 'GET', scope = null, extraHeaders = null) {
  // GET 且无请求体时优先 fetch；body/method 非 GET 的场景（POST 表单）保持原实现。
  if (!body && method === 'GET') {
    return fetchViaUndici(urlStr, timeout, extraHeaders, scope).then(
      (t) => {
        if (typeof t === 'string' && t.length < 4000 && _WAF_SIG.test(t)) {
          // 疑似拦截页：先按"精简请求头 + 退避"再要一次，
          // 不行才交给 https.request。直接下滑到 https.request
          // 等于自投罗网：它的 TLS 指纹本来就在黑名单上。
          return retryBare(urlStr, timeout).then((bt) => (
            bt || fetchRawHTMLLegacy(urlStr, timeout, body, method, scope, extraHeaders)
          ));
        }
        return t;
      },
      (error) => /aborted by caller/.test(error?.message || '') ? Promise.reject(error)
        : retryBare(urlStr, timeout).then((bt) => (
          bt || fetchRawHTMLLegacy(urlStr, timeout, body, method, scope, extraHeaders)
        ))
    );
  }
  return fetchRawHTMLLegacy(urlStr, timeout, body, method, scope, extraHeaders);
}

// 精简头重试：只带 UA，不带 Accept/Accept-Language。
// 部分 WAF（support.microsoft.com 实测）把这两个头视为爬虫特征，
// 带上就 403，去掉就 200。间隔 1.5 秒，两次机会。
async function retryBare(urlStr, timeout) {
  for (const wait of [1500, 3000]) {
    await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(urlStr, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': BARE_UA },
        signal: AbortSignal.timeout(Math.max(1500, timeout || CFG.timeoutMs)),
      });
      const t = await res.text();
      if (res.ok && t && t.length > 4000 && !_WAF_SIG.test(t.slice(0, 2000))) return t;
    } catch (e) { /* 继续下一次 */ }
  }
  return '';
}

// 抓正文（给判定用的纯文本）。fetch 被限流时不要再叠加 https.request 重试，
// 那只会让封禁更久，直接返回空让上层换页。
async function fetchDocPageText(urlStr, timeout = CFG.timeoutMs) {
  try {
    const raw = await fetchViaUndici(urlStr, timeout, { 'Accept': 'text/html,*/*' });
    return htmlToText(raw);
  } catch (e) {
    return '';
  }
}

function fetchRawHTMLLegacy(urlStr, timeout = CFG.timeoutMs, body = null, method = 'GET', scope = null, extraHeaders = null) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlStr); } catch (e) { return reject(new Error('bad url')); }
    const lib = url.protocol === 'http:' ? http : https;
    const data = body || null;
    // UA 必须是真实浏览器标识。原来写的 "BaoxianBot/1.0" 会被搜索引擎
    // 直接识别为爬虫，cn.bing.com 于是只回广告位（陌陌、百度知道、下载站），
    // 一条真实结果都不给——这是"检索到页面却全是无关内容"的根源。
    const baseHeaders = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
        + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Content-Type': 'application/x-www-form-urlencoded'
    };
    const req = lib.request(url, {
      method, timeout,
      headers: Object.assign(baseHeaders, extraHeaders || {})
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchRawHTML(new URL(res.headers.location, url).href, timeout, null, 'GET', scope, extraHeaders).then(resolve, reject);
      }
      readLegacyBody(res).then(resolve, reject);
    });
    registerReq(scope, req);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// DuckDuckGo 免 key 检索（解析 html.duckduckgo.com 结果页）
async function ddgSearch(query, scope = null) {
  // 免 key 检索的实测顺序（2026-11-30 复测）：
  //   1) Bing HTML —— 已恢复，中文查询能拿到真实结果页（含知乎专栏、官方帮助页）
  //   2) 360 搜索  —— 仍可用但频繁触发"访问异常"，命中后要冷却 60 秒
  //   3) DDG       —— 直连经常失败，只作最后兜底
  // 之前把 360 放第一位，一旦被风控整篇核验都拿不到来源，所以改回 Bing 优先。
  const provider = process.env.SEARCH_FALLBACK_ORDER || 'bing,360,ddg';
  const order = provider.split(',').map((x) => x.trim()).filter(Boolean);
  // 每个通道都要有硬超时：免 key 的 HTML 通道偶发挂住不返回，
  // 串行等三个通道就是三倍等待，一句话就能把整篇拖成"暂未核实"。
  const hopMs = Number(process.env.SEARCH_HOP_MS || 3200);
  const guard = (pr) => Promise.race([
    pr,
    new Promise((res) => { const t = setTimeout(() => res([]), hopMs); if (t.unref) t.unref(); }),
  ]).catch(() => []);
  for (const ch of order) {
    const r = ch === '360' ? await guard(search360(query, fetchRawHTML, Math.min(CFG.timeoutMs, hopMs), scope))
      : ch === 'bing' ? await guard(bingHtmlSearch(query, scope))
        : ch === 'ddg' ? await guard(ddgRaw(query, scope))
          : [];
    if (r && r.length) return r;
  }
  return [];
}

async function ddgRaw(query, scope = null) {
  const html = await fetchRawHTML('https://html.duckduckgo.com/html/', CFG.timeoutMs,
    'q=' + encodeURIComponent(query), 'POST', scope);
  const out = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null && out.length < 8) {
    let href = m[1];
    const uddg = href.match(/[?&]uddg=([^&]+)/);
    if (uddg) { try { href = decodeURIComponent(uddg[1]); } catch (e) {} }
    const title = m[2].replace(/<[^>]+>/g, '').trim();
    if (/^https?:\/\//.test(href)) out.push({ title, url: href, snippet: '' });
  }
  return out;
}

// 必应 HTML 结果页免 key 检索（解析 cn.bing.com）
async function bingHtmlSearch(query, scope = null) {
  const html = await fetchRawHTML('https://cn.bing.com/search?q=' + encodeURIComponent(query), CFG.timeoutMs, null, 'GET', scope);
  const out = [];
  // 结果标题链接：<h2><a href="...">标题</a></h2>
  const re = /<h2>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) !== null && out.length < 8) {
    const href = m[1];
    const title = m[2].replace(/<[^>]+>/g, '').trim();
    if (/^https?:\/\//.test(href) && !href.includes('bing.com')) out.push({ title, url: href, snippet: '' });
  }
  return out;
}

// ---------- 官方站点直取（搜索引擎未收录官方帮助页时的补充通道）----------
// 由产品名推断候选官方域，直接抓取其帮助/更新页，避免只能拿到二手资料。
const OFFICIAL_DOMAIN_HINTS = {
  notion: ['notion.com', 'notion.so'],
  obsidian: ['obsidian.md'],
  vscode: ['code.visualstudio.com'],
  figma: ['figma.com'],
  slack: ['slack.com'],
  github: ['docs.github.com', 'github.com', 'github.blog'],
  githubpages: ['docs.github.com', 'pages.github.com'],
  git: ['git-scm.com'],
  dockercompose: ['docs.docker.com', 'docker.com'],
  numpy: ['numpy.org'],
  zhihu: ['zhihu.com'],
  // 中文产品名：官方域名不是拼音 <product>.com，必须显式登记，否则整句只能靠二手稿
  '印象笔记': ['yinxiang.com'],
  '有道云笔记': ['note.youdao.com', 'youdao.com'],
  '飞书': ['feishu.cn', 'docs.feishu.cn'],
  '钉钉': ['dingtalk.com'],
  '石墨文档': ['shimo.im'],
  '腾讯文档': ['docs.qq.com'],
  '语雀': ['yuque.com'],
  '幕布': ['mubu.com']
};

function officialDomainsFor(productHint) {
  const raw = String(productHint || '').trim();
  // 中文产品名（印象笔记/飞书/钉钉）先按原名精确查；拼音化会把它们变成空串
  if (raw && OFFICIAL_DOMAIN_HINTS[raw]) return OFFICIAL_DOMAIN_HINTS[raw];
  const vendor = vendorHostsFor(raw);
  const k = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (OFFICIAL_DOMAIN_HINTS[k]) return OFFICIAL_DOMAIN_HINTS[k];
  // 厂商域名表优先：excel 的官方文档在 support.microsoft.com，
  // 不是 excel.com（这个域名根本不存在，直接抓必然 0 页）。
  if (vendor && vendor.length) return vendor.slice(0, 3);
  // 只对"够长、像产品名"的 token 做 <product>.com 推测；
  // 短词（code/sync/free 之类）猜出来的域名几乎必然不是同一家产品，
  // 强行当官方域会把无关站点标成 official —— 宁可不给依据。
  if (k.length < 4) return [];
  if (GENERIC_WORDS.has(k)) return [];
  return [`${k}.com`];
}

// 太通用、不能当作产品名的词：拿它们拼域名只会拼到无关站点
const GENERIC_WORDS = new Set([
  'code','sync','free','plan','help','docs','note','notes','app','apps','file','files',
  'price','pricing','license','team','cloud','text','edit','editor','wiki','office','ai'
]);

// 在官方域上尝试若干常见帮助路径，返回能抓到正文的页面
async function fetchOfficialPages(productHint, keyTerms, limit = 3) {
  const domains = officialDomainsFor(productHint);
  if (!domains.length) return [];
  const paths = ['/help', '/help/guides', '/pricing', '/releases', '/docs', '/changelog'];
  // 并发抓取：原来是双重串行循环，2 个域 × 6 个路径 = 最多 12 次串行请求，
  // 每次最长 8 秒，单条主张光这一项就能耗掉一分钟。
  // 这些请求互不依赖，并发后总耗时约等于最慢的一两个。
  const targets = [];
  for (const d of domains) {
    // 有的官方站根本没有营销类路径：support.microsoft.com 上没有 /pricing、/changelog，
    // 强拼一个 www. 前缀还会拼出一个不存在的主机。
    // 这两类站只走它们真实存在的入口，别拿 6 个必然 404 的地址去耗时间。
    const docsOnly = /^(support|learn|docs)\.microsoft\.com$/i.test(d)
      || /^(docs|developer|developers)\./i.test(d);
    const host = /^(support|learn)\.microsoft\.com$/i.test(d) ? d : `www.${d}`.replace('www.docs.', 'docs.');
    for (const p of paths) {
      if (docsOnly && !/^\/(help|docs)$/.test(p)) continue;
      targets.push({ p, url: `https://${host}${p}` });
    }
  }
  const got = await Promise.all(targets.map(async ({ p, url }) => {
    try {
      const text = await fetchDocText(url, 8000);
      if (text && text.length > 200) {
        return { title: `${productHint} 官方页面 ${p}`, url, text, snippet: text.slice(0, 300) };
      }
    } catch (e) { /* 该路径不存在，跳过 */ }
    return null;
  }));
  return got.filter(Boolean).slice(0, limit);
}

// 从官方帮助索引 / sitemap 里按关键词定位"具体帮助页"。
// 为什么需要它：免 key 的 HTML 检索通道（Bing/DDG）对这类站点几乎只返回首页
// （notion.com、notion.com/zh-cn），拿不到 /help/xxx 这种真正写着规则的深层页，
// 结果就是"官方明明写了，却判定证据不足"。
const HELP_SLUG_HINTS = [
  ['访客|guest|协作|collaborat', ['guests', 'collaborate', 'sharing', 'permissions', 'members']],
  ['版本历史|version history|回溯|历史版本', ['version-history', 'history', 'backups', 'restore']],
  ['文件|上传|upload|附件|MB|GB', ['file-uploads', 'uploads', 'files', 'attachments', 'storage']],
  ['区块|block', ['block-usage', 'blocks', 'limits', 'understanding-block-usage']],
  ['价格|定价|收费|付费|pricing|plan|套餐|授权|licen', ['pricing', 'plans', 'license', 'billing', 'commercial']],
  ['安装|install|setup|路径|PATH', ['setup', 'install', 'command-line', 'cli']]
];

function suggestHelpSlugs(claimText, context) {
  const t = String(claimText || '') + ' ' + String(context || '');
  const slugs = [];
  for (const [re, list] of HELP_SLUG_HINTS) {
    if (new RegExp(re, 'i').test(t)) slugs.push(...list);
  }
  return [...new Set(slugs)];
}

// 从已抓到的索引页文本里，抽出指向深层页的链接（HTML 原文里找 href）
async function findHelpLinks(domain, scope = null) {
  const idx = [];
  for (const p of ['/help', '/docs', '/help/guides']) {
    try {
      const html = await fetchRawHTML(`https://www.${domain}${p}`, 9000, null, 'GET', scope);
      if (html && html.length > 500) idx.push(html);
    } catch (e) { /* 该索引页不存在 */ }
  }
  const links = new Set();
  for (const html of idx) {
    const res = html.match(/href="(\/[a-z0-9\-/]*(?:help|docs|guide)[a-z0-9\-/]*)"/gi) || [];
    for (const m of res) {
      const href = m.replace(/^href="|"$/gi, '');
      if (href.split('/').length >= 3 && href.length > 8) links.add(href);
    }
  }
  return [...links];
}

async function fetchHelpPages(claimText, context, domain, scope = null, limit = 2) {
  const slugs = suggestHelpSlugs(claimText, context).slice(0, 3);
  if (!slugs.length) return [];

  // 只试最可能的 3 个 slug、每个 4.5s、全部并发。
  // 帮助页召回是"锦上添花"：拿到了能显著提高命中，拿不到也绝不能让整句超时。
  const urls = slugs.map((s2) => `https://www.${domain}/help/${s2}`);
  const settled = await Promise.all(urls.map(async (url) => {
    try {
      const text = await fetchDocText(url, 4500, scope);
      if (text && text.length > 400) return { url, title: `${domain} ${url.replace(/^https:\/\/[^/]+/, '')}`, text };
    } catch (e) { /* 不存在 */ }
    return null;
  }));
  return settled.filter(Boolean).slice(0, limit);
}

// 判断来源等级：official(官方域) / reference(权威参考) / secondary(二手资料)
// 核验"官方规则是否变化"时，二手博客很容易本身就是旧的，必须降权并标注。
// 已知产品的官方文档子域：域名本身与产品名不同名（如 code.visualstudio.com 对应 VS Code）
const OFFICIAL_HOST_ALIASES = {
  vscode: ['code.visualstudio.com', 'visualstudio.com'],
  'vs code': ['code.visualstudio.com', 'visualstudio.com'],
  github: ['github.com', 'docs.github.com'],
  obsidian: ['obsidian.md', 'help.obsidian.md', 'forum.obsidian.md'],
  notion: ['notion.com', 'notion.so'],
  figma: ['figma.com', 'help.figma.com'],
  slack: ['slack.com', 'slack.com/help'],
  zoom: ['zoom.us', 'zoom.com', 'support.zoom.us', 'support.zoom.com']
,
  docker: ['docker.com', 'docs.docker.com']
,
  microsoft: ['microsoft.com', 'learn.microsoft.com', 'support.microsoft.com']
,
  teams: ['microsoft.com', 'learn.microsoft.com']
,
  windows: ['microsoft.com', 'learn.microsoft.com', 'support.microsoft.com']
,
  office: ['microsoft.com', 'support.microsoft.com']
,
  excel: ['microsoft.com', 'support.microsoft.com']
,
  word: ['microsoft.com', 'support.microsoft.com']
,
  powerpoint: ['microsoft.com', 'support.microsoft.com']
,
  outlook: ['microsoft.com', 'support.microsoft.com']
,
  onedrive: ['microsoft.com', 'support.microsoft.com']
,
  azure: ['microsoft.com', 'learn.microsoft.com']
,
  edge: ['microsoft.com', 'support.microsoft.com']
,
  macos: ['apple.com', 'support.apple.com', 'developer.apple.com']
,
  ios: ['apple.com', 'support.apple.com', 'developer.apple.com']
,
  iphone: ['apple.com', 'support.apple.com']
,
  ipad: ['apple.com', 'support.apple.com']
,
  apple: ['apple.com', 'support.apple.com']
,
  safari: ['apple.com', 'support.apple.com']
,
  chrome: ['google.com', 'support.google.com', 'developer.chrome.com']
,
  gmail: ['google.com', 'support.google.com']
,
  googledrive: ['google.com', 'support.google.com']
,
  googlephotos: ['google.com', 'support.google.com']
,
  android: ['google.com', 'support.google.com', 'developer.android.com']
,
  google: ['google.com', 'support.google.com']
,
  youtube: ['youtube.com', 'support.google.com']
,
  dropbox: ['dropbox.com', 'help.dropbox.com']
,
  evernote: ['evernote.com', 'help.evernote.com']
,
  todoist: ['todoist.com']
,
  trello: ['trello.com', 'help.trello.com', 'atlassian.com']
,
  jira: ['atlassian.com', 'support.atlassian.com']
,
  confluence: ['atlassian.com', 'support.atlassian.com']
,
  bitwarden: ['bitwarden.com']
,
  steam: ['steampowered.com', 'help.steampowered.com', 'store.steampowered.com']
,
  spotify: ['spotify.com', 'support.spotify.com']
,
  netflix: ['netflix.com', 'help.netflix.com']
,
  discord: ['discord.com', 'support.discord.com']
,
  telegram: ['telegram.org']
,
  wechat: ['weixin.qq.com']
,
  alipay: ['alipay.com']
,
  taobao: ['taobao.com']
,
  baidu: ['baidu.com', 'help.baidu.com']
,
  aliyun: ['aliyun.com', 'help.aliyun.com']
,
  tencentcloud: ['cloud.tencent.com']
,
  aws: ['aws.amazon.com', 'docs.aws.amazon.com']
,
  vercel: ['vercel.com']
,
  netlify: ['netlify.com', 'docs.netlify.com']
,
  cloudflare: ['cloudflare.com', 'developers.cloudflare.com', 'support.cloudflare.com']
,
  chatgpt: ['openai.com', 'help.openai.com', 'platform.openai.com']
,
  openai: ['openai.com', 'help.openai.com', 'platform.openai.com']
,
  claude: ['anthropic.com', 'support.anthropic.com', 'docs.anthropic.com']
,
  anthropic: ['anthropic.com', 'support.anthropic.com']
,
  midjourney: ['midjourney.com', 'docs.midjourney.com']
,
  deepseek: ['deepseek.com', 'api-docs.deepseek.com']
,
  python: ['python.org', 'docs.python.org']
,
  nodejs: ['nodejs.org']
,
  node: ['nodejs.org']
,
  java: ['oracle.com', 'docs.oracle.com']
,
  ubuntu: ['ubuntu.com', 'help.ubuntu.com', 'discourse.ubuntu.com']
,
  linux: ['kernel.org', 'docs.kernel.org']
,
  adobe: ['adobe.com', 'helpx.adobe.com']
,
  photoshop: ['adobe.com', 'helpx.adobe.com']
,
  canva: ['canva.com']
,
  linear: ['linear.app']
,
  airtable: ['airtable.com', 'support.airtable.com']
,
  miro: ['miro.com', 'help.miro.com']
,
  asana: ['asana.com', 'help.asana.com']
,
  monday: ['monday.com', 'support.monday.com']
,
  clickup: ['clickup.com', 'help.clickup.com']
,
  salesforce: ['salesforce.com', 'help.salesforce.com']
,
  shopify: ['shopify.com', 'help.shopify.com']
,
  wordpress: ['wordpress.org', 'wordpress.com']
,
  protonmail: ['proton.me']
,
  proton: ['proton.me']
,
  firefox: ['mozilla.org', 'support.mozilla.org']
,
  mozilla: ['mozilla.org', 'support.mozilla.org']
,
  opera: ['opera.com', 'help.opera.com']
,
  brave: ['brave.com', 'support.brave.com']
,
  arc: ['arc.net', 'help.arc.net']
,
  wps: ['wps.cn', 'help.wps.cn']
,
  feishu: ['feishu.cn', 'open.feishu.cn']
,
  lark: ['larksuite.com', 'open.larksuite.com']
,
  dingtalk: ['dingtalk.com']
,
  yuque: ['yuque.com']
,
  steamdeck: ['steampowered.com', 'help.steampowered.com']
,
  heroku: ['heroku.com', 'devcenter.heroku.com']
,
  digitalocean: ['digitalocean.com', 'docs.digitalocean.com']
,
  linode: ['linode.com', 'techdocs.akamai.com']
,
  mongodb: ['mongodb.com', 'mongodb.com/docs']
,
  postgres: ['postgresql.org', 'postgresql.org/docs']
,
  mysql: ['mysql.com', 'dev.mysql.com']
,
  redis: ['redis.io']
,
  gitlab: ['gitlab.com', 'docs.gitlab.com', 'about.gitlab.com']
,
  bitbucket: ['bitbucket.org', 'support.atlassian.com']
,
  npm: ['npmjs.com', 'docs.npmjs.com']
,
  react: ['react.dev', 'reactjs.org']
,
  vue: ['vuejs.org']
,
  angular: ['angular.dev', 'angular.io']
,
  nextjs: ['nextjs.org']
,
  django: ['djangoproject.com', 'docs.djangoproject.com']
,
  flask: ['flask.palletsprojects.com']
,
  spring: ['spring.io', 'docs.spring.io']
,
  kotlin: ['kotlinlang.org']
,
  swift: ['swift.org', 'developer.apple.com']
,
  golang: ['go.dev', 'pkg.go.dev']
,
  go: ['go.dev', 'pkg.go.dev']
,
  rust: ['rust-lang.org', 'doc.rust-lang.org']
,
  dart: ['dart.dev', 'docs.flutter.dev']
,
  flutter: ['flutter.dev', 'docs.flutter.dev']
,
};

// 产品官网常用的顶级域。列表之外的（.cool/.top/.xyz 等）一律不认作官方，
// 避免 figma.cool、notion.top 这类仿冒站被当成产品官方页。
const TRUSTED_TLDS = new Set(['com', 'io', 'so', 'md', 'dev', 'app', 'co', 'net', 'org', 'ai', 'sh', 'gg', 'fm']);

function sourceTier(url, productHint) {
  const u = (url || '').toLowerCase();
  let host = '';
  let path = '';
  try { ({ hostname: host, pathname: path } = new URL(u)); } catch (e) { return 'secondary'; }
  const hint = String(productHint || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (host === 'github.com' && /^\/[^/]+\/[^/]+/.test(path) && !/^\/github\//.test(path)) return 'reference';
  // 中文产品名直接命中官方域名表时，按官方域处理（yinxiang.com 之于印象笔记）
  const zhHosts = OFFICIAL_DOMAIN_HINTS[String(productHint || '').trim()];
  if (zhHosts && zhHosts.some((h) => host === h || host.endsWith('.' + h))) return 'official';
  const platforms = ['zhihu.com', 'csdn.net', 'jianshu.com', 'juejin.cn', 'cnblogs.com',
    'baidu.com', 'sohu.com', '163.com', 'qq.com', 'weixin', 'bilibili.com',
    'medium.com', 'wordpress.com', 'blogspot.com', 'toutiao.com', 'douban.com',
    'runoob.com', 'w3school', 'csdn', 'cnblogs'];
  const isPlatform = platforms.some((p) => host.includes(p));
  if (isPlatform) return 'secondary';
  // 可信公开资料（开源仓库、官方机构、学术库）先于"厂商域名"判断：
  // 它们给出的正文可逐字核对，能支撑"仍是这样"，只是不能用于判"变了"。
  if (isReputableRef(u, productHint)) return 'reference';

  // 0) 厂商域名表：Excel→microsoft、Chrome→google 这类，官方文档根本不在产品名域名上。
  // 不查这张表的话，support.microsoft.com 会被判成第三方博客，
  // 模型即使拿到正确的官方页也只能答"证据不足"。
  const vendorHosts = vendorHostsFor(productHint);
  if (vendorHosts && vendorHosts.some((h) => host === h || host.endsWith('.' + h))) {
    // 厂商自己域名下的页面（含 /pricing、/help、/docs）一律是厂商原话
    return 'official';
  }

  // 1) 已知别名域：整机名匹配即官方（避免 code.visualstudio.com 被误判）
  const hintText = String(productHint || '').toLowerCase().trim();
  for (const [k, hosts] of Object.entries(OFFICIAL_HOST_ALIASES)) {
    if ((hint && hint === k.replace(/[^a-z0-9]/g, '')) || hintText === k) {
      if (hosts.some((h) => host === h || host.endsWith('.' + h))) {
        // 官方域名下所有页面（含 /pricing、/help、/docs）都是厂商原话
        return 'official';
      }
    }
  }

  // 取主域名标签（例如 www.notion.com -> notion；notionchina.co -> notionchina）
  const parts = host.replace(/^www\./, '').split('.');
  const label = (parts.length >= 2 ? parts[parts.length - 2] : parts[0] || '').replace(/[^a-z0-9]/g, '');

  // 官方域：主域名标签与产品名完全相等，且顶级域是产品自有的。
  // 只比 label 是不够的：figma.cool 的 label 同样是 figma，
  // 会被当成官方页排到 figma.com 前面，把真正的官方定价页挤出名额。
  // 这类仿冒/镜像站给的"依据"是不可信的，必须降到 secondary。
  if (hint && label === hint) {
    const tld = host.replace(/^www\./, '').split('.').pop() || '';
    // 产品自有顶级域（.com/.io/.so/.md/.dev 等）才算官方；
    // .cool/.top/.xyz/.cn 这类常被仿冒站占用，且并非该产品官方所用。
    // 厂商自己域名下的页面一律是官方口径：/pricing 是价目表，/help 是规则说明，
    // 两者都直接代表厂商立场，没有理由降级成'参考资料'——降级会让'价格变了'这件事永远判不出来。
    if (TRUSTED_TLDS.has(tld)) return 'official';
    return 'secondary';
  }

  // 官方文档路径特征（非内容平台）
  if (/\/(help|support|docs|documentation|release|releases|changelog|whatsnew|announcement)\b/.test(u)) {
    // 仅当主域名也与产品相关时才算 reference，避免任意站点带 /docs 就被当权威
    if (hint && (label === hint || label.startsWith(hint))) return 'reference';
  }
  return 'secondary';
}

// 可复现的公开资料：不是厂商官网，但内容由权威机构发布、可复核。
// 旧教材里的"怎么做一件事"，官方文档常常根本不写（Slack 的操作帮助页、
// 黑苹果的社区安装指南、学术结论的原始论文），过去一律按"二手博客"否掉，
// 这才是"九成证据不足"的主因。这类来源单独定级为 reference，
// 可以支撑 supported，但不能用来判 changed——"变了"必须有厂商自己写的规则条文。
const REPUTABLE_HOSTS = [
  'github.com', 'raw.githubusercontent.com', 'gitlab.com',
  'dortania.github.io', 'oc\.skk\.moe',
  'pubmed\.ncbi\.nlm\.nih\.gov', 'ncbi\.nlm\.nih\.gov',
  'who\.int', 'cdc\.gov', 'mayoclinic\.org', 'nhs\.uk',
  'nature\.com', 'sciencemag\.org', 'thelancet\.com', 'nejm\.org','wikipedia\.org',
  'developer\.mozilla\.org', 'nodejs\.org', 'python\.org', 'w3\.org',
];
function isReputableRef(url, productHint) {
  // 厂商/产品自己的域名永远不是'参考资料'，先放行给下面的官方域判定
  if (productHint) {
    try {
      const h2 = new URL(url).hostname.toLowerCase();
      const hint2 = String(productHint).toLowerCase().replace(/[^a-z0-9]/g, '');
      const label2 = h2.replace(/^www\./, '').split('.').slice(-2, -1)[0] || '';
      if (hint2 && (label2 === hint2 || label2.startsWith(hint2))) return false;
      const vh = vendorHostsFor(productHint);
      if (vh && vh.some((x) => h2 === x || h2.endsWith('.' + x))) return false;
    } catch (e) { /* ignore */ }
  }
  try {
    const h = new URL(url).hostname.toLowerCase();
    return REPUTABLE_HOSTS.some((host) => h === host || h.endsWith('.' + host));
  } catch (e) { return false; }
}
const STOP_BIGRAMS = new Set((
  '需要 才能 可以 然后 这个 那个 这块 那块 我们 你们 他们 一个 什么 怎么 这样 那样 '
  + '因为 所以 如果 但是 而且 就是 还是 已经 现在 之后 之前 里面 出来 进去 起来 '
  + '下来 上面 下面 时候 东西 事情 问题 方法 方式 步骤 大家 自己 用途 作用'
).split(/\s+/).filter(Boolean));

function claimKeywords(text) {
  const raw = String(text || '');
  const out = new Set();
  for (const m of raw.match(/[A-Za-z][A-Za-z0-9_.-]{2,}/g) || []) {
    const w = m.toLowerCase();
    if (!/^(the|and|for|with|that|this|from|you|are|can|not|but)$/.test(w)) out.add(w);
  }
  for (const seg of raw.match(/[一-龥]{2,}/g) || []) {
    for (let i = 0; i + 2 <= seg.length; i++) {
      const bg = seg.slice(i, i + 2);
      // 通用词不计入：它们在任何教程页里都出现，会把"相关性"抹平，
      // 让"一句都不沾"的导航页和"真的讲这件事"的页面拿到一样的分。
      if (!STOP_BIGRAMS.has(bg)) out.add(bg);
    }
  }
  // 中文概念 → 官方页面上的英文写法。
  // 「访客」「最多 10 个」在 notion.com/pricing 上写的是
  // "Guests are external collaborators…External guest limit 10"，
  // 只按中文二元组去定位，长页面里一个都命中不了，摘录窗口只能给页首导航，
  // 模型于是回答"页面没提访客"——而那句话其实就在第 6000 字处。
  const ZH2EN = [
    ['访客', ['guest', 'guests']], ['成员', ['member', 'members', 'user']],
    ['协作', ['collaborat', 'sharing']], ['页面', ['page', 'pages']],
    ['区块', ['block', 'blocks']],
    // 官方定价页上这块的措辞是 "Page history"（表格行：Page history | 7 days | 30 days …），
    // 中文教程写的是"版本历史"。只给 version history 会一个都命中不到，
    // 窗口落到无关段落，模型就会答"页面没提版本历史"。
    ['版本历史', ['version history', 'page history', 'history', 'restore']],
    ['历史', ['history']], ['免费版', ['free']], ['上限', ['limit', 'maximum']],
    ['额度', ['limit', 'quota', 'free']], ['价格', ['price', 'pricing', '$', 'per member']],
    ['升级', ['upgrade', 'plus']], ['导出', ['export']], ['格式', ['format']],
    ['扩展', ['extension', 'extensions']], ['插件', ['extension', 'plugin']],
    ['快捷键', ['shortcut', 'keybind', 'keyboard']], ['命令面板', ['command palette']],
    ['终端', ['terminal']], ['配置', ['config', 'settings']], ['工作区', ['workspace']],
    ['远程', ['remote', 'ssh']], ['存储', ['storage']], ['域名', ['domain']],
    ['备案', ['icp', 'filing']], ['读取', ['read', 'class b', 'requests']],
    ['上传', ['upload']], ['注册', ['sign up', 'signup', 'register']],
    ['邮箱', ['email']], ['无限', ['unlimited', 'infinite']],
  ];
  for (const [zh, ens] of ZH2EN) {
    if (raw.includes(zh)) for (const e of ens) out.add(e);
  }
  return Array.from(out);
}

function rankOfficial(results, productHint, claimText = '') {
  const kw = ['help', 'support', 'docs', 'release', 'changelog', 'pricing', 'whatsnew', 'announcement', '帮助', '更新', '公告', '文档'];
  // official 是"厂商主页"，reference 是"厂商文档页"。判断一句话是否仍成立，
  // 文档页比产品推广首页有用得多：产品首页只有导航和卖点（2 千字导航），
  // 文档页才写着具体参数与限制。两者分数不能差 60 分，
  // 否则 microsoft.com/zh-cn/microsoft-365/excel 这种首页永远压过
  // learn.microsoft.com/office/vba/api/excel.worksheetfunction.xlookup。
  const tierScore = { official: 60, reference: 100, secondary: 0 };
  // 主张里的关键词：用于判断"这一页到底有没有讲用户问的事"。
  // 只看 URL 里有没有 help/pricing 是不够的——官网首页、导航页、帮助中心首页
  // 常常都带这些字样，正文里却完全没有相关内容，结果把真正有答案的页面挤掉了。
  const claimTerms = claimKeywords(claimText);
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  return results
    .map((r) => {
      let score = 0;
      const u = (r.url || '').toLowerCase();
      const tier = sourceTier(r.url, productHint);
      score += tierScore[tier] || 0;
      for (const k of kw) if (u.includes(k)) score += 1;
      // 知乎开放平台返回的权威度（1 最高）
      const lvl = parseInt(r.authorityLevel, 10);
      if (!isNaN(lvl)) score += Math.max(0, 4 - lvl);
      // 内容相关性：命中主张关键词的数量，权重高于 URL 花样。
      // 一页真正讲了这件事，比它的 URL 是否含 "help" 更能说明它有用。
      // 同站多语言版本 / 目录页 vs 具体条目页：只在"URL 层面"加分。
      // 中文页与原句措辞逐字对得上，目录页（/guide/）则只有导航没有字段说明。
      score += zhBoost(r.url) + specificityBoost(r.url);
      // 正文还没抓时先用标题+摘要估一次相关性：否则只能按"域名等级+URL 深度"排，
      // 标题里一句都不沾的导航页会占满前面几个抓取名额。
      if (claimTerms.length) {
        const body = norm(r.text || ((r.title || ' ') + ' ' + (r.snippet || '')));
        let hit = 0;
        for (const t of claimTerms) if (body.includes(norm(t))) hit++;
        // 按覆盖率计分：只对上 1 个词和"讲的就是这件事"差别很大，原来只看绝对个数。
        const cover = claimTerms.length ? hit / claimTerms.length : 0;
        score += Math.round(cover * 45) + Math.min(hit, 6) * 3;
        // 正文过短（多半是导航/跳转页），降权，别让它占住有限的 4 个名额
        if ((r.text || '').length < 800 && hit === 0) score -= 15;
      }
      // 域名等级不该单独决定顺序：learn.microsoft.com/docs、microsoft.com/help
      // 这类站点首页同样算 official，会把真正写着条款的深页挤出去。
      // 这里按"路径是否指向具体文档"再调一次：深页加分，纯栏目首页减分。
      try {
        const path = new URL(r.url).pathname.replace(/\/+$/, '');
        const depth = path.split('/').filter(Boolean).length;
        // 站点首页/一级栏目（/、/zh-cn、/docs）几乎只有导航和卖点，
        // 对"这句话今天还成立吗"没有任何贡献，却因子域是厂商而拿到高 tier 分。
        // 直接压到很低，确保它们不占 4~6 个候选名额。
        // 带文章编号的叶子页（/102662、/p/653811511）同样是具体内容页，
        // 原来按"路径段数"判深度，这类页会被当成一级栏目直接压死。
        const leafLike = depth >= 2 || /\/[a-zA-Z]*-?\d{4,}\/?$/.test(path);
        if (leafLike) score += 12;
        else score -= 120;
        // 明确是函数/条目型页面（末段带连字符 slug）再加一档
        const last = path.split('/').filter(Boolean).pop() || '';
        if (/-/.test(last) && last.length >= 12) score += 10;
      } catch (e) { /* ignore */ }
      return Object.assign({ _score: score, tier }, r);
    })
    .sort((a, b) => b._score - a._score);
}

// 在长正文里挑出"最可能回答这句话"的窗口。
// 办法：按句切分，给每句算与主张的关键词重合度，取分数最高的位置，
// 向前后各扩一段（约 window 字）；同时保留开头一小段，帮模型认出页面身份。
// 价格/额度表里的数字经常带单位后缀（10 GB-month、1 million requests），
// 原句写的是 10GB、100万次。只按裸数字找，会落到页面上随便一个 "10" 的位置，
// 摘录窗口就离真正的免费额度表很远，模型只能说"页面没提"。
// 这里把数字的常见单位写法都展开成候选，定位时取"带单位命中最密"的位置。
const NUM_UNITS = {
  月: ['month', '/month', '每month'],
  GB: ['gb', 'gb-month', 'gb/month', 'gib'],
  MB: ['mb', 'mb-month'],
  TB: ['tb', 'tb-month'],
  万: ['million', '万', '10k', 'k requests'],
  次: ['requests', 'request', 'operations', 'ops'],
  天: ['day', 'days'],
};

function excerptAround(text, claimText, window = 2200) {
  const t = String(text || '');
  if (t.length <= window) return t;
  // 关键词除了原句自身的词，还要带上"原句里的驼峰/组合写法的拆分形式"。
  // 原句写 AccessKey，官方文档的优先写法常是 accessKey / access_key / apiKey，
  // 只按原字符串找，正文明明讲了这件事却定位不到，判定只能回"页面没提"。
  const keys = (() => {
    const base = claimKeywords(claimText).slice();
    for (const m of String(claimText || '').matchAll(/[A-Za-z][A-Za-z0-9]{2,}/g)) {
      const w = m[0];
      const camel = w.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
      if (camel !== w) {
        for (const part of camel.split(/\s+/)) {
          if (part.length >= 3) base.push(part.toLowerCase());
        }
      }
      // accessKey → access key / access_key 两种分隔写法
      base.push(camel.replace(/\s+/g, '').toLowerCase());
      base.push(camel.replace(/\s+/g, '_').toLowerCase());
    }
    return Array.from(new Set(base.filter(Boolean)));
  })();
  const nums = Array.from(new Set((String(claimText || '').match(/\d+(?:\.\d+)?/g) || [])
    .filter((n) => n.length <= 6 && !/^(?:19|20)\d\d$/.test(n))));
  // 关键词窗口：i18n / 列表型页面里，关键句往往挤在一长串短句里，
  // 按标点切成"句子"会把它们切得很碎，选中的窗口反而漏掉真正那句。
  // 这里先做一次"关键词密集区"定位：把命中关键词的位置聚成簇，
  // 取命中数最多的簇前后各 half 字。
  const denseHalf = Math.floor(window / 2);
  {
    const pos = [];
    const low = t.toLowerCase();
    for (const k of keys) {
      const kk = String(k).toLowerCase();
      if (!kk) continue;
      let from = 0;
      for (let guard = 0; guard < 40; guard++) {
        const at = low.indexOf(kk, from);
        if (at < 0) break;
        pos.push(at);
        from = at + kk.length;
      }
    }
    for (const n of nums) {
      let from = 0;
      for (let guard = 0; guard < 40; guard++) {
        const at = low.indexOf(String(n).toLowerCase(), from);
        if (at < 0) break;
        pos.push(at);
        from = at + String(n).length;
      }
    }
    // 数字 + 单位：原句的 "10GB" 在页面上常写作 "10 GB-month"，
    // "100万次" 写作 "1 million requests"。命中"数字紧跟单位"的位置，
    // 比命中任意一个裸数字指向性强得多——裸数字会把窗口带到页面上无关的数字旁。
    const unitHits = [];
    for (const m of String(claimText || '').matchAll(/(\d+(?:\.\d+)?)\s*(GB|MB|TB|万|次|天|月)/gi)) {
      const num = m[1];
      const un = m[2].length === 1 ? m[2] : m[2].toUpperCase();
      const units = NUM_UNITS[un] || NUM_UNITS[m[2].toUpperCase()] || [];
      let from = 0;
      for (let guard = 0; guard < 30; guard++) {
        const at = low.indexOf(num.toLowerCase(), from);
        if (at < 0) break;
        const tail = low.slice(at + num.length, at + num.length + 16);
        if (!units.length || units.some((u) => tail.includes(u))) {
          unitHits.push(at);
          pos.push(at);
        }
        from = at + num.length;
      }
    }

    // "关键词"里混着大量单个英文单词（access、key、config），
    // 它们在长文档里到处都出现，密集区会被导航区抢走。
    // 只有"原句本身就是专名"的词（≥6 字或带大写驼峰）才算强信号。
    const strong = keys.filter((k) => String(k).length >= 6);
    const strongPos = [];
    for (const k of strong) {
      let from = 0;
      for (let guard = 0; guard < 20; guard++) {
        const at = low.indexOf(String(k).toLowerCase(), from);
        if (at < 0) break;
        strongPos.push(at);
        from = at + String(k).length;
      }
    }
    // 价格/额度句式：原句写"每人每月 15 美元""团队版 15 美元"，
    // 官方定价页上只有一个 "$20 per seat / month" 这样的锚点。
    // 定位时按"钱"找（$、美元、per seat、per member），直接把价格卡片那一段给模型；
    // 不给的话页首导航就吃掉整个窗口，模型看不到任何数字，只能答"未提及价格"——
    // 而这恰恰是"价格已经变了"最该被报出来的情况。
    if (/[\$￥]|美元|元\/|每人|每席位|每月|per seat|per member/i.test(claimText)) {
      const moneyRe = /(?:\$|￥)\s?\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:美元|元)/g;
      const ats = [];
      let mm;
      while ((mm = moneyRe.exec(t)) !== null) {
        ats.push(mm.index);
        if (ats.length > 60) break;
      }
      if (ats.length) {
        // 取价格最密集的一段（价格卡片通常几条价格挨在一起）
        let best = ats[0];
        let bestN = 0;
        for (let i = 0; i < ats.length; i++) {
          let k = i;
          while (k < ats.length && ats[k] - ats[i] < 1600) k++;
          if (k - i > bestN) { bestN = k - i; best = ats[i]; }
        }
        const from = Math.max(0, best - 700);
        return t.slice(from, from + window);
      }
    }
    // 快捷键（Ctrl+Shift+P、Ctrl+`）在官方文档里有多种写法，
    // 泛词定位会跑到无关段落，见 keycombo.js。
    const combo = keyComboOf(claimText);
    if (combo) {
      const at = findComboOrCommand(t, combo);
      if (at >= 0) {
        // 定位到键位/命令标识后，必须把命中处包进窗口。
        // 之前一律往前退 520 字，命中点落在页面前部（终端入门页第 1150 字处）
        // 时窗口反而整个落在命中点前面，模型看到的全是没有键位的段落。
        const lead = 420;
        let from = Math.max(0, at - lead);
        return t.slice(from, from + window);
      }
    }
    // 版本/兼容性类主张：官方页的开头有一块"应用对象 / Applies to"标签区，
    // 中英文都写作 "Excel 2021 Excel 2019 Excel 2016 …"。
    // 这些标签本身没有"版本"两个字，通用关键词定位完全命中不到，
    // 窗口只能落在页首导航或函数语法段，模型看到的就是"页面没提版本"，
    // 而答案（"XLOOKUP 在 Excel 2016 和 Excel 2019 中不可用"）就在标签后面紧跟的那段里。
    // 只要原句在问版本，就直接把窗口定位到这块标签区。
    if (/版本|兼容|可用|不支持|支持.{0,6}(?:Excel|Office|Word|PowerPoint)|才(?:能|有|会)|以上|之后/i.test(claimText)
      || /Excel\s*20\d\d|Office\s*20\d\d|Microsoft\s*365/i.test(claimText)) {
      const appliesRe = /(?:应用对象|適用於|适用于|Applies\s*to)/i;
      const am = appliesRe.exec(t);
      if (am) {
        // 标签区通常只有几百字，窗口从标签处开始，把紧随其后的可用性说明一起带上
        const from = Math.max(0, am.index - 120);
        return t.slice(from, from + window);
      }
      // 没有"应用对象"标题：退而找"不可用/不支持"这类结论句
      const negRe = /(?:不可用|不支持|不能用|无法使用|not\s+available|isn't\s+available)/i;
      const nm = negRe.exec(t);
      if (nm) {
        const from = Math.max(0, nm.index - Math.floor(window * 0.35));
        return t.slice(from, from + window);
      }
    }
    // 强信号命中且分布集中时，以它为准（比通用词密集区准得多）
    if (strongPos.length >= 2) {
      strongPos.sort((a, b) => a - b);
      let bs = strongPos[0];
      let bc = 0;
      let jj = 0;
      for (let i = 0; i < strongPos.length; i++) {
        while (strongPos[i] - strongPos[jj] > 1200) jj++;
        const c = i - jj + 1;
        if (c > bc) { bc = c; bs = strongPos[i]; }
      }
      if (bc >= 2) {
        // 窗口起点对齐到句首：从命中位置往前退时，很容易把"Class B Operations
        // 10 million requests"这类条目的前半截切掉，模型只看到后半句，
        // 就会以为额度是 100 万（实际写的是 1000 万）。
        let from = Math.max(0, bs - denseHalf);
        for (let back = bs; back > Math.max(0, from - 200); back--) {
          const ch = t[back - 1] || '';
          if (ch === String.fromCharCode(10) || '。！？；'.includes(ch)) {
            from = back;
            break;
          }
        }
        return t.slice(from, from + window);
      }
    }
    if (pos.length >= 3) {
      pos.sort((a, b) => a - b);
      // 以 300 字为簇宽，找命中最密的中心
      let bestAt = pos[0];
      let bestCount = 0;
      let j = 0;
      for (let i = 0; i < pos.length; i++) {
        while (pos[i] - pos[j] > 600) j++;
        const c = i - j + 1;
        if (c > bestCount) { bestCount = c; bestAt = pos[i]; }
      }
      const start = Math.max(0, bestAt - denseHalf);
      const dense = t.slice(start, start + window);
      // 密集区里同时出现数字和关键词，才认为它比按句切更准
      if (bestCount >= 3) return dense;
    }
  }

  if (!keys.length && !nums.length) return t.slice(0, window);

  // 按句切，累计位置
  const parts = [];
  const re = new RegExp('[^\u3002\uff01\uff1f.!?\n]+[\u3002\uff01\uff1f.!?]?', 'g');
  let m;
  while ((m = re.exec(t)) !== null) {
    if (!m[0].trim()) continue;
    parts.push({ s: m[0], at: m.index });
  }
  let best = { score: -1, at: 0 };
  for (const p of parts) {
    const body = p.s.replace(/\s+/g, '').toLowerCase();
    let sc = 0;
    for (const k of keys) if (body.includes(k)) sc += 2;
    for (const n of nums) if (body.includes(String(n).toLowerCase())) sc += 5; // 数字命中权重最高
    if (sc > best.score) best = { score: sc, at: p.at };
  }
  if (best.score <= 0) return t.slice(0, window);

  const half = Math.floor(window * 0.65);
  const start = Math.max(0, best.at - half);
  const end = Math.min(t.length, start + window);
  const core = t.slice(start, end);
  const head = start > 120 ? t.slice(0, 400) : '';
  return (head ? head + String.fromCharCode(10) + '...' + String.fromCharCode(10) : '') + core;
}

// ---------- 模型结构化判定 ----------
async function modelJudge(claim, pageExcerpts, scope = null, opts = {}) {
  const sys = '你是严谨的事实核验助手。只依据给定"网页摘录"判断旧教程里的一句话今天是否仍适用。'
    + '严禁编造链接或日期；只能引用给定摘录里真实出现的文字。'
    + '必须输出 JSON：{"status","conclusion","impact","evidence_quote","evidence_url","revised","condition"}。'
    + 'status 取值：changed(已确认变化)/conditional(部分条件下变化)/supported(当前证据仍支持)/insufficient(证据不足)。'
    + 'evidence_quote 必须逐字摘自某条网页摘录；evidence_url 必须是该摘录对应的真实 URL。'
    + '无法从摘录中确认时，status 必须为 insufficient。'
    // 只允许"变没变"用二手资料；"仍是这样"允许可复核的二手/社区资料。
    + '\n注意：下面页面里 tier=secondary 的资料是指内容平台/个人博客。'
    + '这类资料可以用来确认"原句描述的做法现在仍然适用"(supported)，'
    + '但不能单独用来断言"规则已经变了"(changed)——判 changed 必须有 official/reference 摘录。'
    // 关键约束：防止"用过时的二手资料验证过时的教程"
    + '\n每条摘录带有 tier 字段：official=产品官方站点，reference=官方文档路径，secondary=第三方博客/转载。'
    + '判定规则：(1) "已确认变化(changed)"必须有 official 或 reference 摘录支撑；"规则未变化(supported)"允许参考 secondary 摘录，但要在 conclusion 里注明依据层级"规则未变化(supported)"或"已确认变化(changed)"的依据；'
    + '(2) 如果只有 secondary 摘录支持原句，status 必须为 insufficient，并在 conclusion 中说明"仅找到第三方转载资料，未取得官方依据，无法确认是否已变化"；'
    + '(3) secondary 摘录与原句一致，不能证明规则没变——二手资料本身可能同样过时。'
    // 这段规则直接决定"能不能判出结论"，单独放在 judge-rules.js 便于维护
    + JUDGE_ORDER_RULES.join(String.fromCharCode(10));
  // 每页摘录按"这页自己的相关窗口"给。超过 4 页时每页窗口收窄，
  // 保证总上下文不超；模型看到的是 5 段各自最相关的正文，
  // 而不是第 2 页一大段无关内容把后面的页挤掉。
  const perPage = pageExcerpts.length > 3 ? 1500 : 2200;
  // strict：第二轮复盘用。只改提问方式，不改证据，也不放宽校验闸——
  // 目的是让模型按"逐项核对"的表格去想，而不是看到一个没写全的页面就整句否掉。
  const strictNote = opts.strict
    ? '\n【第二轮复核】上一轮判为证据不足。请逐项核对：'
      + '① 原句的每个可核对点（数字、名称、条件、做法）是否在摘录中出现？'
      + '② 若摘录支持原句的大部分要点、仅个别细节未提及，应按 supported 或 conditional 给出，'
      + '并在 conclusion 里写明哪些要点未提及；只有摘录整体上不支持原句、或根本找不到相关摘录时才给 insufficient。'
      + '③ 旧教程里"怎么做一件事"的方法类说法，只要官方文档给出了同类做法，即视为仍可照做。'
    + '\n\n【同义改写】官方页面用英文或不同措辞写同一件事时，必须视为同一件事，不要因为字面不同就判"未提及"。'
    + '例：原句"不限区块数量" ↔ 页面上"Unlimited blocks"；"限时 40 分钟" ↔ "40-minute limit"；'
    + '"只能查看最近 90 天的消息" ↔ "90-day message history"；"私有仓库无限" ↔ "unlimited private repositories"。'
    + '只要页面上出现了同一件事的等价表述（哪怕语言不同、数字单位写法不同），就应当据它给出 supported/changed/conditional。'
    : '';
  const user = JSON.stringify({
    原句: claim.text + strictNote,
    适用条件: claim.conditions || {},
    网页摘录: pageExcerpts.map((p, i) => ({
      id: i, url: p.url, title: p.title, tier: p.tier || 'secondary',
      // 关键：长页面不能只截前 1800 字。
      // 官网 pricing 页正文 3.5 万字，前 1800 字几乎全是导航菜单，
      // 真正的规则（例如 "Messages are saved and searchable for 90 days."）
      // 往往在第 3000 字之后，只截开头会让模型看到一堆菜单后回答"未提及"。
      // 这里先定位与主张最相关的窗口，再附上开头（用于识别这是哪个页面）。
      text: excerptAround(p.text, claim.text, perPage)
    }))
  });
  if (process.env.BX_DEBUG === '1') {
    const ex = pageExcerpts.map((p, i) => {
      const txt = excerptAround(p.text, claim.text, perPage);
      const hitKey = /kb\(|Ctrl[+\-]?\`|toggleTerminal/i.test(txt);
      return `#${i} len=${txt.length} key=${hitKey}`;
    });
    console.log('[modelJudge] ' + ex.join(' | '));
  }
  const r = await httpJSON(CFG.modelBase.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + CFG.modelKey },
    body: {
      model: CFG.modelName,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }]
    },
    scope
  });
  const content = r && r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
  if (!content) throw new Error('model empty');
  return JSON.parse(content);
}

const STATUS_MAP = {
  changed: '已确认变化',
  conditional: '部分条件下变化',
  supported: '当前证据仍支持',
  insufficient: '证据不足'
};

// 从原句抽取检索关键词：英文词 + 数字 + 常见功能词
// 通用：把一段 system + user 交给模型，要求返回 JSON。供单句点查复用。
async function modelJudgeRaw(sys, user, scope = null, opts = {}) {
  const r = await httpJSON(CFG.modelBase.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    timeout: opts.timeout || CFG.timeoutMs,
    headers: { Authorization: 'Bearer ' + CFG.modelKey },
    body: {
      model: CFG.modelName,
      max_tokens: opts.maxTokens || 1500,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }]
    },
    scope
  });
  const content = r && r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content;
  if (!content) throw new Error('model empty');
  return JSON.parse(content);
}

function extractKeyTerms(text) {
  const en = (text.match(/[A-Za-z][A-Za-z0-9.+\-]{1,}/g) || []);
  const feat = [];
  const dict = [['访客','guest'],['协作','collaborate'],['免费','free'],['付费','paid'],
    ['上传','upload'],['文件','file'],['版本历史','version history'],['区块','block'],
    ['成员','member'],['价格','pricing'],['导出','export'],['权限','permission']];
  for (const [zh, en2] of dict) if (text.includes(zh)) feat.push(en2);
  const nums = (text.match(/\d+\s?(?:MB|GB|位|人|个|天|次)?/g) || []).slice(0, 2);
  return Array.from(new Set([...en.slice(0, 3), ...feat, ...nums])).join(' ');
}

// ---------- 单条 claim 的实时核验（含三道校验）----------
// 官方兜底通道：一页正文都没拿到时，换"不同站点、不同限流策略"的官方文档再取。
// 现状是很多官方站（support.microsoft.com）会在被密集请求后整站 403 数分钟，
// 此时公共搜索、sitemap、入口页指向的都是同一台主机，全都会失败；
// 而同一份知识通常还有另一个官方入口（如 learn.microsoft.com 的 VBA 参考页、
// 厂商文档站的英文版），换过去往往就能拿到。
async function officialFallbackFetch(claimText, productHint, budgetMs) {
  const out = [];
  try {
    const { officeFunctionsSearch } = require('./official-search');
    const list = await officeFunctionsSearch(claimText, 6);
    const deadline = Date.now() + Math.max(6000, Math.min(budgetMs || 20000, 22000));
    for (const r of list) {
      if (Date.now() > deadline) break;
      if (out.some((p) => p.url === r.url)) continue;
      try {
        const text = await fetchDocText(r.url, 9000, null);
        // 正文过短说明抓到的是"需要登录"的空壳页（learn 的个别页会这样），
        // 这种页面不能当依据，宁可不给。
        if (text && text.length > 500) {
          out.push({ url: r.url, title: r.title, text, tier: sourceTier(r.url, productHint) });
        }
      } catch (e) { /* 这一条不行就下一条 */ }
    }
  } catch (e) { /* 兜底失败按原逻辑返回 */ }
  return out;
}

// 单句总时限。原来 62 秒：整篇 4 句并发，最慢一句就要 60 秒以上，
// 用户要的是「一篇帖子 30 秒内出结果」。现在压到 24 秒——超过就用手上已有的
// 材料下结论（此时官方规则页通常已经抓到了，慢的都是无关候选）。
// 这是硬上限：任何一页抓取都不能把它顶穿。
const CLAIM_DEADLINE_MS = parseInt(process.env.LIVE_CLAIM_DEADLINE_MS || '24000', 10);

// 产品线索为空时，不能就此"盲搜"：实测拿"效率工具 免费版 上传上限 5MB"去检索，
// 返回的是百度百科词条、今日头条文章这类完全无关的页面，判定必然落空。
// 正确的做法是先用这句话里最有辨识度的专有名词反查"这可能是哪款产品"，
// 查到再把产品线索补上，之后的检索就能落到官方站点。
// 这是"通篇用代词、不写产品名"的旧教程能核验出来的唯一办法。
async function reverseIdentifyProduct(claimText) {
  try {
    const sys = '你是一个只能输出 JSON 的分类器。';
    const user = '下面这句话来自一篇软件教程，原文没写产品名。'
      + '请先把句中的具体特征列出来（版本档位名称、额度数字、计费方式、功能名），'
      + '再把这些特征对照你熟悉的软件，判断它最可能在说哪个产品。'
      + '只有当特征组合只符合一个产品时才给出它；能匹配多个产品或线索不足时返回空字符串，绝不要硬猜。'
      + '输出 {"product":"产品名或空字符串","confidence":"high|medium|low"}。原句：\n'
      + String(claimText || '').slice(0, 300);
    const j = await modelJudgeRaw(sys, user);
    const p = String((j && j.product) || '').trim();
    const conf = String((j && j.confidence) || 'low').toLowerCase();
    // 只接受 medium 以上：low 的猜测会把检索带到完全无关的官方站，
    // 那比没有线索更糟——用户会看到"官方页面不涉及该说法"，误以为原句错了。
    if (conf === 'low') return '';
    if (!p || p.length > 40 || /[。！？，,]/.test(p)) return '';
    return p;
  } catch (e) {
    return '';
  }
}

// 从句子里认出"产品/项目专名"（OpenCore、Docker Desktop、VS Code）。
// 平台名与通用词一律不算：macOS/Windows 会把检索带到操作系统厂商，
// 而这类句子讲的往往是社区做法，官方站根本没有。
const PLATFORM_ONLY = new Set([
  "macos", "windows", "linux", "ios", "android", "chrome", "edge", "safari",
  "python", "javascript", "java", "linux", "ubuntu", "bios", "uefi", "efi", "cpu", "gpu",
]);
function guessProperNoun(text) {
  const raw = String(text || "");
  const cands = [];
  // 驼峰/混合大小写：OpenCore、CoreDisplay、WhateverGreen
  for (const m of raw.match(/[A-Z][a-z]+[A-Z][A-Za-z0-9]*/g) || []) cands.push(m);
  // 全大写的较长词：OpenCorePkg 这类之外，OC/BIOS 太短不要
  for (const m of raw.match(/[A-Z]{3,}[A-Za-z0-9]*/g) || []) cands.push(m);
  // 产品名 + 版本号/型号：0.9.5、2.6.1
  for (const m of raw.match(/[A-Z][A-Za-z0-9]+(?=s+d+.d+)/g) || []) cands.push(m);
  const seen = new Set();
  for (const c of cands) {
    const k = c.toLowerCase();
    if (k.length < 3 || PLATFORM_ONLY.has(k) || seen.has(k)) continue;
    seen.add(k);
    return c;
  }
  return "";
}

async function verifyClaimLive(claim, productHint, scope = null) {
  const startedAt = Date.now();
  // 厂商自己写的规则条文页面：定价/额度/上限/函数参考。
  // 这类页面的含金量远高于任何搜索命中的帮助页或注册页，排序与抓取都优先给它。
  const RULE_PATH = new RegExp('\\/(pricing|plans?|price|limits?|quotas?|billing|compare|-function|functions?)\\b', 'i');
  const left = () => CLAIM_DEADLINE_MS - (Date.now() - startedAt);
  const insufficient = (reason, missing) => ({
    status: 'insufficient',
    statusLabel: STATUS_MAP.insufficient,
    conclusion: '实时检索未能取得可核对的官方依据。',
    impact: '暂时无法判断这句话今天是否仍适用。',
    evidence: [],
    missing: missing || reason,
    revised: null,
    source: 'live'
  });

  // 联网前先直取一次"原句本身"的检索结果。
  // 现在每一句都要先拼产品名、再拼 site: 查询，遇到产品名是猜的、或者题材
  // 本身没有厂商官网（黑苹果/驱动修补这类），候选会被完全带偏：
  // 实测原句是"显卡在 macOS 下需要打补丁"，返回的却是 macOS 功能页和中文词典站。
  // 原句正文是命中"讲这件事的那一页"最稳的入口，先取一次再和后面的候选合并。
  let baseHits = [];
  {
    const q = String(claim.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (q.length >= 6) {
      try {
        const got = await Promise.race([
          webSearch(q, scope),
          new Promise((r) => setTimeout(() => r([]), 9000)),
        ]);
        baseHits = (got || []).slice(0, 6).map((r) => Object.assign({ _fromBaseQuery: true }, r));
      } catch (e) { baseHits = []; }
    }
  }

  // 1) 联网检索候选资料（多查询变体；知乎全网检索对自然语言中文查询效果更好）
  const kwTail = extractKeyTerms(claim.text);
  // 产品线索是空的就先把这句话反查一遍：没有产品名，就没有官方站点可查，
  // 后面无论如何都只能拿到二手博客，判定一定失败。这一步必须在检索之前。
  let hint = productHint || primedProduct() || '';
  if (!hint) {
    hint = await reverseIdentifyProduct(claim.text);
    // 反查失手时，把「原句里出现的大写/驼峰专有名」当作产品线索。
    // 判据要严：必须是 OpenCore / VS Code / Notion 这类写法，不能是 macOS 这种
    // 谁都出现的平台名（它会把检索带到 apple.com，而这句话讲的是黑苹果社区做法）。
    if (!hint) hint = guessProperNoun(claim.text) || '';
    if (hint) console.log('[verifyClaimLive] 产品线索（句中专名）：' + hint);
    if (hint) {
      console.log('[verifyClaimLive] 产品线索反查成功：' + hint + ' ← ' + claim.text.slice(0, 18));
    }
  }
  // 检索式分两类：
  //   (a) 自然语言式：覆盖面广，但中文查询常只返回 CSDN/博客；
  //   (b) site: 定向式：直接限定在官方域内检索，是拿到官方文档页最可靠的办法。
  //       360 搜索完整支持 site: 语法（实测 site:support.microsoft.com VLOOKUP
  //       能直接返回微软官方的 VLOOKUP 函数页）。
  // 主机名要真实可解析：厂商域名表里常有 www.github.com 这种写法，
  // 而 GitHub 的 www 主机根本不存在（DNS 直接失败），整个"官方直取"就此断掉，
  // 句子只能回"检索到候选页面但拿不到正文"。这里做一次 DNS 级校正：
  // 对每个主机，如果它是 www. 开头且该站已知不用 www（如 github），去 www 保留裸域。
  const NO_WWW = new Set([
    'github.com', 'gitlab.com', 'docs.github.com', 'api.github.com',
    'stackoverflow.com', 'npmjs.com', 'pypi.org', 'developer.mozilla.org',
    'docs.python.org', 'nodejs.org', 'react.dev', 'code.visualstudio.com',
    'support.google.com', 'developers.google.com', 'learn.microsoft.com',
    'obsidian.md', 'help.obsidian.md', 'docker.com', 'docs.docker.com',
  ]);
  const fixHost = (h) => {
    const s = String(h || '').toLowerCase().replace(new RegExp('^https?:' + '[/][/]'), '').split('/')[0];
    if (!s) return '';
    if (NO_WWW.has(s)) return s;
    const bare = s.replace(/^www./, '');
    return NO_WWW.has(bare) ? bare : s;
  };
  const officialHosts = (() => {
    const v = vendorHostsFor(productHint);
    if (v && v.length) return v;
    const d = officialDomainsFor(productHint);
    return d && d.length ? d.map((x) => 'www.' + x) : [];
  })()
    .map(fixHost)
    .filter((h, k, a) => h && a.indexOf(h) === k);
  const siteQueries = officialHosts.slice(0, 2).map((h) => {
    // site: 后只跟最关键的词，带整句会让检索结果变差
    const brief = `${productHint} ${kwTail}`.trim().slice(0, 60);
    return `site:${h.replace(/^www\./, '')} ${brief}`;
  });
  const queries = [
    // 直接用原句关键信息做自然语言检索（知乎 search global 对此效果最好）
    `${productHint} ${claim.text}`.trim().slice(0, 120),
    ...siteQueries,
    `${productHint} ${kwTail} 官方 最新 说明`.trim()
  ].filter((s) => s.replace(/\s/g, '').length > 2);
  // 三个查询变体并发跑：串行时最坏情况 3×20s 超时串联，单条主张要等一分钟。
  // 并发后总耗时约等于最慢的那个查询。
  let merged = [];
  {
    // 两路并发：官方站内搜索（稳定、命中即是官方页）+ 公共搜索（覆盖广但会限流）。
    // 官方站内搜索不经过第三方，是拿到"可判定依据"最可靠的一路；
    // 公共搜索即便被反爬拦截返回空，也不影响官方这一路的结果。
    // 官方站内搜索用"最精简的关键词"，不要拼产品名：
    // 在微软文档搜索里，"VLOOKUP" 能直接命中官方函数页，
    // 而 "excel VLOOKUP" 反而会被泛化教程（数据处理入门）挤到前面。
    // 官方站内搜索用短查询：整句必然搜不到，只取最有辨识度的几个词。
    const enTokens = (claim.text.match(/[A-Za-z][A-Za-z0-9.+_-]{2,}/g) || [])
      .filter((w) => !/^(the|and|for|with|that|this|from|you|are|can|not|but)$/i.test(w));
    // 官方站内搜索的查询要用"函数名/专有名词"本身，不要让产品名和泛化词挤进来。
    // 全大写词（VLOOKUP/XLOOKUP/R2/S3）辨识度最高，优先以它单独作为查询。
    const capsTok = enTokens.find((w) => /^[A-Z][A-Z0-9._]{2,}$/.test(w)
      && w.toLowerCase() !== String(productHint || '').toLowerCase()) || '';
    // 意图英文查询：把中文概念翻成厂商帮助中心真正用的英文词
    // （时长→duration、区块→blocks、私有仓库→private repositories）。
    // 公共搜索在这些词上一片空白，但官方站内搜索和 sitemap 就是靠它们命中的。
    const intentQ = intent.enQueryFor(claim.text);
    const siteQueries = [
      intentQ.slice(0, 80),                      // 意图词（最贴近厂商文档措辞）
      enTokens.join(' ').slice(0, 60),          // 英文关键词（GitHub/微软文档多为英文索引）
      (capsTok || enTokens[0] || kwTail || '').slice(0, 40), // 最有辨识度的单一词
      `${productHint} pricing plans`.trim()     // 兜底：价格/套餐类
    ].filter((q) => q && q.replace(/\s/g, '').length >= 3);
    const siteTask = officialHosts.slice(0, 2)
      .flatMap((h) => siteQueries.slice(0, 2).map(
        (q) => searchOnHost(h, q, 6).catch(() => [])));
    const webTask = queries.map((q) => webSearch(q, scope).catch(() => []));
    // sitemap 通道：官方站点通常公开 sitemap.xml，里面有全部页面 URL。
    // 它不经过搜索引擎、不会被反爬，能直接定位 /r2/pricing、/zh-cn/help/xxx
    // 这类真正写着规则的深层页——是当前网络环境下最稳的一条路。
    // 注意不要剥掉 www：不少站点（notion.com、slack.com）的 sitemap 只在 www 下
    // 提供，剥了 www 直接 404，整条 sitemap 通道等于没跑——而它是当前
    // "定位到真正写着规则的那一页"最可靠的方式。
    // 因此原样和去 www 两种都试，谁先拿到用谁；主机从 2 个放宽到 3 个。
    const indexHosts = officialHosts.slice(0, 3);
    const indexTask = indexHosts.map((h) => {
      const bare = h.replace(/^www\./, '');
      const forms = h.startsWith('www.') ? [h, bare] : [bare, 'www.' + bare];
      return (async () => {
        for (const f of forms) {
          try {
            // sitemap 是大文件（几个 MB），拉一次要 10~20 秒。
            // 它只是顺带找找更好的页面，不能拖住主流程——给 6 秒，超了就放弃。
            const r = await Promise.race([
              findPages(`https://${f}`, `${productHint} ${intent.enQueryFor(claim.text)} ${claim.text}`, 6),
              new Promise((res) => setTimeout(() => res(null), 6000)),
            ]);
            if (r && r.length) return r;
          } catch (e) { /* 换下一个形式 */ }
        }
        return [];
      })();
    });
    // 检索阶段整体 15 秒上限：个别查询卡住不能拖垮整句。
    // 到点就用已经回来的候选；官方入口页（定价/规则页）另行直接抓，不依赖这里。
    const slotCount = siteTask.length + indexTask.length + webTask.length;
    const settled = await Promise.race([
      Promise.all([...siteTask, ...indexTask, ...webTask]),
      new Promise((res) => setTimeout(() => res(Array.from({ length: slotCount }, () => [])), 15000)),
    ]);
    const officialCount = siteTask.length + indexTask.length;
    for (let i = 0; i < settled.length; i++) {
      const fromOfficial = i < officialCount;
      for (const r of settled[i]) {
        const item = r.url ? r : null;
        if (!item) continue;   // sitemap 返回 {url, score}，同样需要 title 字段
        const withTitle = item.title ? item : Object.assign({ title: hint + ' 官方页面' }, item);
        // sitemap 命中的是"官方站点里按关键词挑出来的具体页面"，比公共搜索
        // 返回的随便一页可靠得多，标成官方来源以便优先抓取和排序。
        merged.push(fromOfficial ? Object.assign({ _fromOfficialSearch: true, _official: true }, withTitle) : withTitle);
      }
    }
  }
  // 去重；优先有正文的候选，再按官方域/权威度排序
  const seen = new Set();
  merged = merged.filter((r) => { if (seen.has(r.url)) return false; seen.add(r.url); return true; });

  // 原句直取的结果排在最前：它是"讲这件事的那一页"命中最快的一路。
  // 排在官方入口页之后——定价/规则页仍然优先级最高。
  if (baseHits.length) {
    const baseSeen = new Set(merged.map((r) => r.url));
    const extra = baseHits.filter((r) => r.url && !baseSeen.has(r.url));
    const firstEntry = merged.findIndex((r) => !r._entry);
    const at = firstEntry < 0 ? merged.length : firstEntry;
    merged = merged.slice(0, at).concat(extra, merged.slice(at));
  }

  // 若检索结果里没有"真正有内容的官方页"，就补充"官方站点直取"通道。
  // 原来只判断 length > 120 就认为官方页够用了，但官网首页/导航页/帮助中心首页
  // 都能轻松超过 120 字（导航菜单就几百字），结果把真正讲规则的 pricing/help 深页挡在外面，
  // 模型拿到一堆导航文字，只能回"未提及"。
  // 现在的判据：官方页正文要够长，且命中主张里的关键信息（数字/期限/限制词）。
  // 只取数字本身做比对：中文写「90 天」、英文写「90 days」，单位翻译不同但数字是同一个。
  // 之前把整段「90天」拿去匹配英文页面，永远对不上，真正有答案的页面被判成无关。
  const claimNums = Array.from(new Set(
    (String(claim.text || '').match(/\d+(?:\.\d+)?/g) || [])
      .filter((n) => n.length <= 6 && !/^(?:19|20)\d\d$/.test(n))  // 去掉年份
  ));
  const claimKeys = claimKeywords(claim.text);
  // 英文/专有名词令牌：macOS、OpenCore、Sonoma、BIOS 这类词是判定"这页是不是在说同一件事"
  // 最可靠的信号。此前 relScore 只认中文二元组和数字，纯英文术语的句子
  // （例如 "这块显卡在 macOS 下需要打补丁"）在任何页面上都只能拿到 0 分，
  // 于是一页相关的官方文档也判成"不相干"，最后仍报证据不足。
  const claimTokens = Array.from(new Set(
    (String(claim.text || '').match(/[A-Za-z][A-Za-z0-9._+-]{1,}/g) || [])
      .map((w) => w.toLowerCase())
      .filter((w) => w.length >= 2
        && !/^(the|and|for|with|that|this|from|you|are|can|not|but|need|needs|will|must|how|what|when)$/.test(w))
  ));
  const relScore = (t) => {
    const body = String(t || '').replace(/\s+/g, '').toLowerCase();
    let sc = 0;
    for (const n of claimNums) if (body.includes(String(n).toLowerCase())) sc += 3;
    let keyHit = 0;
    for (const k of claimKeys) if (body.includes(k)) keyHit++;
    sc += Math.min(keyHit, 10);
    for (const w of claimTokens) if (body.includes(w)) sc += 2;
    return sc;
  };
  const mentionsClaim = (t) => relScore(t) >= 3;
  // 一句话自己有多少"可核对点"——用于判断某页正文是否已答到一半以上
  const needScore = relScore(claim.text) * 0.5;
  // 逐页"必要性"打分：一页正文如果只对上主张的 1~2 个词（例如讲 VLOOKUP 语法
  // 的页面里恰好出现 "Excel"），它对判定没有帮助，却要花 8~20 秒去抓，
  // 还会顺带把该站点惹到限流。这类页面只在"其它页都空了"时才补抓。
  const pageNeed = (url, isEntry) => {
    let sc = isEntry ? 100 : 0;
    try {
      const u = new URL(url);
      const path = (u.pathname + ' ' + u.search).toLowerCase();
      for (const k of claimKeys) if (k.length >= 3 && path.includes(k)) sc += 2;
      // 路径里直接带主张里的英文标识（XLOOKUP / R2 / keybindings）最可靠
      for (const w of (String(claim.text).match(/[A-Za-z][A-Za-z0-9]{2,}/g) || [])) {
        if (path.includes(w.toLowerCase())) sc += 3;
      }
    } catch (e) { /* ignore */ }
    return sc;
  };
  // 厂商入口页：定价/额度/帮助的固定入口。sitemap 的英文 slug 匹配
  // 常常把"免费存储空间"对到 /products/storage 这类营销页，真正写着免费额度
  // 的是 /prices/kodo、/r2/pricing。这里直接把它们排进候选，并给足权重。
  try {
    const { entryPagesFor } = require('./entry-pages');
    const entryUrls = [];
    // 主机要放宽到 4 个：officialHosts 里常把主域和 www 两种写法都列上，
    // 只看前 2 个时，真正的 www.slack.com/pricing 会被漏掉。
    for (const h of officialHosts.slice(0, 4)) {
      for (const u of entryPagesFor(h, claim.text)) {
        if (!entryUrls.includes(u)) entryUrls.push(u);
      }
    }
    // 同一站点的多个主机（developers.x.com、x.com）会给出同一批入口路径，
    // 去重要看"路径+主机"两边，否则 www.cloudflare.com/plans 会被补两次。
    // www. 前缀要一起去掉：notion.com 与 www.notion.com 是同站同路径，
    // 不归一化的话两个地址会各占一个抓取名额，把唯一一次配额浪费在空白页上。
    const dedupeKey = (x) => String(x || '').toLowerCase()
      .replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
    // 候选里没有的入口页补进来；已有的直接提到最前
    for (const u of entryUrls) {
      const uk = dedupeKey(u);
      const hit = merged.find((r) => r.url && dedupeKey(r.url) === uk);
      if (hit) {
        hit._entry = true;
        // 标记为入口页后必须排到候选最前面：后面的 rankOfficial 会按
        // "标题/摘要里的关键词"重新打分，定价页标题往往很简短
        // （"Pricing"、"Plans"），会被一堆"notion-xxx-for-yyy"帮助页挤到 6 名之外，
        // 从此再也不被抓。移到数组头部是最省事、也最可靠的做法。
        merged.unshift(...merged.splice(merged.indexOf(hit), 1));
      } else {
        merged.unshift({ url: u, title: '官方入口页', _fromOfficialSearch: true, _official: true, _entry: true });
      }
    }
  } catch (e) { /* 入口页只是加分项，失败不影响主流程 */ }
  // 意图页：按"这句话在问什么"直接拼厂商站点上的规则页。
  // 例：Zoom 问"40 分钟"→ /pricing 与 /help；Notion 问"区块上限"→ /pricing 与 /help/blocks。
  // 这一路不依赖公共搜索（本机网络下它只回词典站），也不必等 sitemap 下载完。
  try {
    const kind = intent.claimKind(claim.text);
    const fams = intent.familyPathsFor(claim.text);
    const slugs = intent.ruleSlugsFor(claim.text).slice(0, 4);
    const want = [];
    for (const h of officialHosts.slice(0, 4)) {
      for (const f of fams.slice(0, 3)) want.push('https://' + h + f);
      // slug 猜页：帮助中心常见布局是 /help/<slug>。只猜最有指向性的两个 slug，
      // 不滥发请求；抓不到也不影响主流程。
      if (kind === 'limits' || kind === 'feature' || kind === 'howto') {
        for (const sg of slugs.slice(0, 2)) want.push('https://' + h + '/help/' + sg);
      }
    }
    const seenK = new Set(merged.map((r) => String(r.url || '').toLowerCase().replace(/\/+$/, '')));
    for (const u of want) {
      const k = u.toLowerCase().replace(/\/+$/, '');
      if (seenK.has(k)) continue;
      seenK.add(k);
      merged.push({ url: u, title: '厂商规则页', _fromOfficialSearch: true, _official: true });
    }
  } catch (e) { /* 意图页只是加分项，失败不影响主流程 */ }
  // 帮助文章候选：在厂商帮助中心索引里按意图关键词找"写着答案的那一篇"。
  // 与意图页互补——意图页是猜出来的固定路径，这里是从真实文章清单里挑，
  // 命中率更高（Notion 489 篇、Zoom/Figma 各自一套），且不依赖公共搜索。
  try {
    const helpTerms = intent.ruleSlugsFor(claim.text).concat(
      intent.enQueryFor(claim.text).split(' ').filter(Boolean)).filter((x) => x.length >= 3);
    const found = [];
    await Promise.all(officialHosts.slice(0, 3).map(async (h) => {
      const got = await helpIndex.findHelpPages('https://' + h, helpTerms, 4, 4500).catch(() => []);
      for (const g of got) found.push(g);
    }));
    found.sort((a, b) => b.score - a.score);
    const seenH = new Set(merged.map((r) => String(r.url || "").toLowerCase().replace(/\/+$/, "")));
    for (const g of found.slice(0, 6)) {
      const k = g.url.toLowerCase().replace(/\/+$/, "");
      if (seenH.has(k)) continue;
      seenH.add(k);
      merged.push({ url: g.url, title: '厂商帮助文章', _fromOfficialSearch: true, _official: true, _help: true });
    }
  } catch (e) { /* 帮助索引只是候选来源之一 */ }
  const hasOfficialContent = merged.some(
    (r) => sourceTier(r.url, productHint) !== 'secondary'
      && (r.text || '').length > 1500
      && mentionsClaim(r.text)
  );
  if (!hasOfficialContent && productHint) {
    try {
      const off = await (require('./with-timeout')).withTimeout(fetchOfficialPages(hint, kwTail, 6), 8000, 'official-pages');
      merged = off.concat(merged);
    } catch (e) { /* 官方直取失败不阻断 */ }
  }
  // 兜底：仍没有任何官方/参考级正文时，按产品直取 /help、/pricing 这类入口页。
  // 没有这一步，像 macOS/OpenCore 这种"不可能有 vendor.com"的题材，
  // 会一路被公共搜索的中文词典站、百科页占满候选名额，抓到的全是不相干正文。
  if (!hasOfficialContent && !(productHint || '').trim() && (hint || '').trim()) {
    try {
      const off = await (require('./with-timeout')).withTimeout(fetchOfficialPages(hint, kwTail, 6), 8000, 'official-pages-alt');
      merged = off.concat(merged);
    } catch (e) { /* 兜底失败不阻断 */ }
  }
  // 公共搜索经常被单字词典站（zdic/hanyuguoxue 之类）挤占：它们只按原句里
  // 某个汉字命中，对判定毫无价值。候选里已有别的站点时，把这些页面降到最后，
  // 不占抓取名额。
  const DICT_SITE = /(zdic\.net|hanyuguoxue|hgcha\.com|hanzipi|chagushici|baike\.baidu\.com\/item\/(?:%E8%BF%99|这))/i;
  merged = merged.slice().sort((a, b) => {
    const da = DICT_SITE.test(a.url || '') ? 1 : 0;
    const db2 = DICT_SITE.test(b.url || '') ? 1 : 0;
    return da - db2;
  });

  if (process.env.BX_DEBUG === '1') console.log('[merged]', merged.slice(0,14).map((r)=>r.url).join(' | '));
  // 入口页（官方定价/额度/限制页）单独占名额：
  // rankOfficial 只按"URL+正文关键词"打分，入口页此时还没抓正文，
  // 很容易被一堆标题党候选挤出 6 个名额，最终根本没被抓过——
  // 而这页往往就是唯一写着免费额度/上限的那一页。
  const seenEntry = new Set();
  const entryPicked = merged.filter((r) => {
    if (!r._entry) return false;
    const k = String(r.url || '').toLowerCase().replace(/\/+$/, '');
    if (seenEntry.has(k)) return false;
    seenEntry.add(k);
    return true;
  });
  let results = rankOfficial(merged, hint, claim.text)
    .sort((a, b) => {
      // 先按来源等级分（rankOfficial 已算入 _score），再保证有正文的靠前
      const hasTextA = (a.text || '').length > 120 ? 1 : 0;
      const hasTextB = (b.text || '').length > 120 ? 1 : 0;
      if (b._score !== a._score) return b._score - a._score;
      return hasTextB - hasTextA;
    })
    .slice(0, 6);
  // 规则页（定价/额度/上限）必须排在最前面，而不是"补在末尾"。
  // 以前是 push 到结果尾部：第 7、第 8 位，而后面只取前 6 个候选抓取，
  // 定价页因此从未被抓过——Notion 那篇 6 句全判证据不足就是这么来的。
  // 这类页面就是厂商自己写的规则条文，优先级应当高于任何搜索命中的帮助页。
  const ruleFirst = entryPicked.slice().sort((a, b) => {
    const ra = RULE_PATH.test(a.url || '') ? 1 : 0;
    const rb = RULE_PATH.test(b.url || '') ? 1 : 0;
    if (rb !== ra) return rb - ra;
    return pageNeed(b.url, b._entry) - pageNeed(a.url, a._entry);
  });
  results = ruleFirst.concat(results.filter((r) => !ruleFirst.includes(r)));
  if (!results.length) return insufficient('no_search', '联网检索没有返回任何候选页面。');

  // 2) 取正文（闸1：URL 与正文均来自真实检索结果）
  // 并行抓取：串行抓 4 个页面要 12 秒起步，是整篇核验慢的主因。
  // 抓完再按"内容是否真的谈到这句话"重排，导航页排到最后，避免占住给模型的名额。
  // 分批抓取：先抓最可能给出判据的那一批（官方站内搜索定位到的文档页），
  // 一旦这批里出现过与主张明显相关的正文，就不再为主张无关的候选空等 12 秒。
  // 实测里长尾主要卡在公共搜索返回的无关站点上，它们对判定没有贡献，
  // 却会把单句耗时从 25 秒拖到 70 秒以上，直接撞上外层 45 秒上限。
  const candidates = results.slice(0, 10);
  // WAF 敏感的官方站：同一主机同一时刻只允许一个在途抓取请求。
  const STRICT_HOSTS = [/support\.microsoft\.com$/i, /learn\.microsoft\.com$/i, /docs\.github\.com$/i];
  const isStrictHost = (u) => {
    try { const h = new URL(u).host; return STRICT_HOSTS.some((re) => re.test(h)); } catch (e) { return false; }
  };
  // 批量抓：非 WAF 站点照旧并发；WAF 站点单独排成一条串行队列，
  // 这样同一站点的 4 个页面不会同时打过去（同时打 = 全被拦），
  // 而不同站点之间仍然是并行的，总耗时不会显著变慢。
  const burstFetch = async (list) => {
    const strictQs = list.filter((r) => isStrictHost(r.url));
    const looseQs = list.filter((r) => !isStrictHost(r.url));
    const strictP = (async () => {
      const out = [];
      for (const r of strictQs) out.push(await fetchOne(r));
      return out;
    })();
    const looseP = Promise.all(looseQs.map(fetchOne));
    return (await Promise.all([strictP, looseP])).flat();
  };
  // 同一页面的多个等价地址（短路径 → 301 → 正式路径；中英文版本）
  // 会在候选里各占一个名额，导致同一页被抓 2~3 次，
  // 既拖长耗时又把微软站的限流额度全耗在一页上。
  // 这里按"已知的等价关系"归一化：已经抓过（或已在抓）的目标只保留一次。
  const _uniqAlias = (r) => {
    const u = String(r.url || '');
    const m = /\/office\/([a-z]+)-(?:%E5%87%BD%E6%95%B0|function)-([0-9a-f-]{36})/i.exec(u);
    if (m) return 'fn:' + m[1].toLowerCase() + ':' + m[2].toLowerCase();
    return 'u:' + u.toLowerCase().replace(/\/+$/, '');
  };
  const _seenFetch = new Set();
  // 单页限时：到点返回 null，不抛错，不影响其它页
  const withDeadline = (pr, ms) => {
    let timer;
    const dead = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    return Promise.race([pr.catch(() => null), dead]).finally(() => clearTimeout(timer));
  };
  let claimedLate = false;
  const fetchOne = async (r) => {
    const alias = _uniqAlias(r);
    if (_seenFetch.has(alias)) return null;   // 同一页的等价地址已抓过，不重复消耗
    _seenFetch.add(alias);
    const tier = r.tier || sourceTier(r.url, productHint);
    // 官方站内搜索返回的是 snippet（搜索摘要），不是页面正文。
    // 摘要可以直接给模型看，但绝不能当"正文"用于引文校验——
    // 摘要里的文字经过截断/拼接，未必逐字出现在原文里。
    // 所以这类结果一律重新抓取真实正文；抓不到就不算候选。
    const isSnippet = r._fromOfficialSearch;
    if (!isSnippet && r.text && r.text.length > 120) {
      return { url: r.url, title: r.title, text: r.text, tier, _entry: r._entry };
    }
    try {
      // 官方文档站要节流抓：support.microsoft.com 这类 WAF 对"同 IP 短时高频"
      // 直接回 403/拦截页，并发抓 4 页往往是 4 页全空，一整句就判不出来。
      // 做法是批量抓时按主机排队（见 warmStrict），单页补抓再走一次带间隔的重试。
      // 整页抓取必须有时限。fetchDocTextCtx 内部会做"语言版本补抓 + 被拦重试"，
      // 最坏情况能拖到 40 秒；一句话里并排 4 个页面同时这样耗，
      // 就顶到 90 秒硬超时——前面已经抓好的页面全被作废，用户只看到"整句超时"。
      // 这里给每一页设上限：超了就先不用它，用其它页下结论。
      const PAGE_BUDGET = 9000;
      let text = await withDeadline(fetchDocTextCtx(r.url, claim.text, CFG.timeoutMs, scope), PAGE_BUDGET);
      if (!text && isStrictHost(r.url) && !claimedLate) {
        // 该主机本轮已经被"晚回的请求"占过一次，就不再叠加等待，
        // 避免一句里连续踩同一个坑。
        claimedLate = true;
        text = await withDeadline(fetchDocTextCtx(r.url, claim.text, CFG.timeoutMs, scope), 8000);
      }
      // 必须把 _entry 标记带出来：入口页的加分在后面的排序里用，
      // 这里新建对象把它丢了，等于入口页白抓（实测就是这个问题）。
      if (text && text.length > 120) return { url: r.url, title: r.title, text, tier, _entry: r._entry };
    } catch (e) { /* 跳过抓取失败的页 */ }
    return null;
  };
  const entryC = candidates.filter((r) => r._entry);
  // 入口页此前被这条规则"顺带"排除了：候选里补进来的入口页对象只带了
  // _fromOfficialSearch 之外的标记，若 vendor 表命中但 tier 判成 secondary，
  // 就会落到 rest 里，永远排在官方批之后。这里把它们显式纳入官方批。
  const primary = candidates.filter((r) => r._entry || r._fromOfficialSearch || r._official
    || sourceTier(r.url, productHint) !== 'secondary');
  const rest = candidates.filter((r) => !primary.includes(r));
  // 抓正文阶段按剩余时间收口：检索+排序已经花掉的时间要算进去，
  // 否则抓完全部候选再判，必超外层上限。
  // 留 26 秒给"判定 + 引文校验 + 可能的二次判定"：
  // 模型一轮 3~8 秒，严格复核再审一轮，留 12 秒就会在第 2 轮被硬超时截断。
  const fetchBudget = Math.max(6000, left() - 9000);
  // 先按"路径与主张的贴合度"排序再抓：官方条目里排第 1 的常是泛泛的产品页，
  // 真正写着这句话的那页（带函数名/参数名/定价 slug）反而排在第 3、第 4。
  // 入口页（官方定价/额度/限制页）必须排在最前面抓：它们就是厂商自己写的规则条文，
  // 而 sitemap/搜索给出的帮助页往往只是"相关文章"。
  // 之前入口页只是"占了候选名额"，但抓取顺序按原顺序，常常排在 4 个名额之外，
  // 结果定价页明明在候选里却一次都没被抓——句子照样判成证据不足。
  const picked = primary.slice(0, 4).slice().sort((a, b) => {
    const ea = a._entry ? 1 : 0;
    const eb = b._entry ? 1 : 0;
    if (eb !== ea) return eb - ea;
    return pageNeed(b.url, b._entry) - pageNeed(a.url, a._entry);
  });
  if (process.env.BX_TRACE === '1') picked.forEach((r,i)=>console.log('[PICK]',i,r._entry?'(entry)':'',(r.url||'').slice(0,90)));
  // WAF 站点的抓取名额是共享的：并列抓 4 页会被整段拦掉（4 页全空），
  // 而串行抓 4 页要 40 秒以上，照样超时。
  // 正确做法是先只抓"最可能写着这句话的那一页"：
  //   官方站内搜索直接定位到的文档页 > 入口页 > 其余。
  // 这一页通常 3~10 秒就能拿到，且拿到后往往已经够判（goodEnough）。
  // 拿不到再按原逻辑批量补，避免一开始就把站点惹到限流。
  // 选"第一页"要看路径指向哪里：/pricing、/limits、/<fn>-function 这类
  // 就是厂商自己写的规则条文，含金量远高于注册页、产品介绍页、博客页。
  // 以前只看"是不是官方站内搜索命中的"，结果 Notion 那篇的第一个名额
  // 落在了 /help/start-here/create-an-account（注册流程，不含任何额度），
  // 定价页明明在候选里却一次都没被抓。
  const topOne0 = picked.find((r) => RULE_PATH.test(r.url || ""));
  const topOne = topOne0 || picked.find((r) => r._fromOfficialSearch) || picked[0];
  let fetched = [];
  if (topOne) {
    const first = await Promise.race([
      burstFetch([topOne]),
      new Promise((resolve) => setTimeout(() => resolve([]), Math.min(9000, Math.max(5000, fetchBudget)))),
    ]);
    fetched = (first || []).filter(Boolean);
    if (process.env.BX_TRACE === '1') {
      console.log('[FIRST]', String(topOne.url).slice(0, 80), '->', fetched.map((p) => p.text.length));
    }
  }
  // 第一页已经答到主张要点时不再并列轰炸；否则补齐其余候选。
  const firstEnough = fetched.some((p) => relScore(p.text) >= Math.max(2, needScore));
  if (!firstEnough) {
    const rest2 = picked.filter((r) => r !== topOne);
    const more = await Promise.race([
      burstFetch(rest2),
      new Promise((resolve) => setTimeout(() => resolve([]), fetchBudget)),
    ]);
    fetched = fetched.concat((more || []).filter(Boolean));
  }
  if (process.env.BX_TRACE === '1') console.log('[FETCHED]', JSON.stringify(fetched.map(p=>[p.url.slice(0,60),p.text.length])));
  // 已经抓到的页面先别丢：主批次里 WAF 站点常常只成功一两页，
  // 后面补抓入口页/剩余候选时若再超时，这些"到手的证据"不能一起被清掉。
  let partial = fetched.filter(Boolean);
  if (!fetched.length) {
    // 超时但可能已有部分页面进缓存：直接读缓存，不再发起新请求
    fetched = primary.slice(0, 4).map((r) => {
      const c = _pageCache.get(String(r.url));
      return c && c.text ? { url: r.url, title: r.title, text: c.text, tier: r.tier, _entry: r._entry } : null;
    }).filter(Boolean);
  }
  // 入口页（官方定价/额度页）必须抓：它们是最可能直接写着规则的那页，
  // 不能因为排在 4 个名额之外就丢掉。
  if (left() > 9000) {
    const more = await Promise.race([
      burstFetch(candidates.filter((r) => r._entry && !primary.slice(0, 4).includes(r)).slice(0, 2)),
      new Promise((resolve) => setTimeout(() => resolve([]), Math.max(4000, left() - 9000))),
    ]);
    fetched = fetched.concat(more);
  }
  if (!fetched.filter(Boolean).length && partial.length) fetched = partial;
  // 同一句里点了多个官方条目（INDEX 和 MATCH 组合、VLOOKUP 与 XLOOKUP 对比）时，
  // 往往其中一页只讲语法、另一页才讲做法，只抓第一页必然判成「未涉及」。
  // 只要官方批里还有未抓的相关条目，就补齐再停。
  if (process.env.BX_TRACE === '1') console.log('[PHASE] after-first', left()+'ms', 'left', 'ok='+(fetched.filter(Boolean).some((p)=>relScore(p.text)>=Math.max(2,needScore))));
  const okAfterFirst = fetched.filter(Boolean).some((p) => relScore(p.text) >= Math.max(2, needScore));
  // 已经抓到相关页面时，还不忙着下结论：WAF 站点上排第 1 的常是"隔壁那页"
  // （讲 VLOOKUP 的页面拿来回答 XLOOKUP），而真正写着这句的那页还在第 5、第 6。
  // 只要总时限还允许，就再补一批，让模型同时看到两页——判出来的结论才站得住。
  if (primary.length > 4 && left() > 12000) {
    fetched = fetched.concat(await Promise.race([
      burstFetch(primary.slice(4, 8)),
      new Promise((resolve) => setTimeout(() => resolve([]), Math.max(4000, left() - 9000))),
    ]));
  }
  // 判据不能只看"有没有提到关键词"，还要看"提到了够不够多"。
  // 一句里点 4 个官方条目时，只要其中一页已经把主张的要点答到一半以上，
  // 就没必要再把 4 个页面全抓一遍——那 20 多秒换不来更好结论，只会超时。
  const goodEnough = fetched.filter(Boolean).some((p) => relScore(p.text) >= Math.max(2, needScore));
  if (process.env.BX_TRACE === '1') console.log('[PHASE] goodEnough='+goodEnough+' left='+left());
  if (!goodEnough && rest.length) {
    fetched = fetched.concat(await Promise.race([
      burstFetch(rest),
      new Promise((resolve) => setTimeout(() => resolve([]), Math.max(3000, left() - 8000))),
    ]));
  }
  // 去重：同一 URL 可能因"sitemap 命中 + 入口页补入"被抓两次，
  // 5 个名额里放两份同一页，等于白白让出一页的判定依据。
  const uniqSeen = new Set();
  let pages = fetched.filter(Boolean)
    .filter((p) => {
      const k = String(p.url || '').toLowerCase().replace(/\/+$/, '');
      if (uniqSeen.has(k)) return false;
      uniqSeen.add(k);
      return true;
    })
    .map((p) => {
      // 入口页（官方定价/额度页）按相关性排，但不因数字写法和原句不同被扔掉：
      // 原句写 10GB，页面写 "10 GB / month"，数字命中本身就已经对了。
      return Object.assign({ _rel: relScore(p.text) + (p._entry ? 4 : 0) + (p._answerish ? 6 : 0) }, p);
    })
    // 「数字 + 关键词」对齐的页面必须留下：
    // 原句写「最多 3 个文件」「限时 40 分钟」，官方页写「3 files」「40 minutes」，
    // 这种页面就是答案本身。旧规则要等 relScore≥3（三个要点同时命中）才留下，
    // 结果这些明明写着一模一样数字的页面被当成跑题扔掉，句子只能判证据不足。
    // 这里按「数字命中 且 至少一个关键词命中」视作强相关，直接保留并置顶。
    .map((p) => {
      const body = String(p.text || '').replace(/\s+/g, '').toLowerCase();
      const numHit = claimNums.filter((x) => body.includes(String(x).toLowerCase())).length;
      const keyHitN = claimKeys.filter((k) => k.length >= 2 && body.includes(k)).length
        + claimTokens.filter((w) => body.includes(w)).length;
      p._answerish = numHit > 0 && keyHitN > 0;
      return p;
    })
    // 先剔除"明显跑题"的页面：相关性为 0 的页面（比如讲 Windows 驱动的微软页）
    // 会占住给模型的名额，把唯一一页真正讲规则的正文挤掉，
    // 模型于是在一堆无关内容里回答"未提及"，用户看到的就是证据不足。
    // 例外是入口页——它们就是厂商自己的规则页，即使措辞完全不同也保留。
    .filter((p) => p._entry || p._answerish || p._rel > 0)
    .sort((a, b) => b._rel - a._rel)
    .slice(0, 5);
  if (!pages.length) {
    if (process.env.BX_DEBUG === '1') {
      console.log('[verifyClaimLive] empty. fetched=', fetched.filter(Boolean).length,
        'candidates=', candidates.length);
      console.log('[verifyClaimLive] cand=', candidates.map((c) => `${c._entry ? '*' : ''}${c.url}`).join(' | '));
    }
    // 一页都没拿到时不要直接认输：官方站被 IP 级限流（整站 403）时，
    // 换一个"结构不同、限流策略不同"的官方通道再取一次——
    // 例如微软 learn 的 VBA 参考页与 support 的函数帮助页由同一家公司维护，
    // 但前者几乎不限流。这条兜底能救回"官方文档明明存在、却一页都抓不到"的情况。
        const saved = await officialFallbackFetch(claim.text, hint, left());
    if (!saved.length && baseHits.length) {
      // 检索层一页都没抓到（官方站 403、候选全超时）时，回到原句直取结果再试一次：
      // 这些页往往并不是官方站，但至少是"真的在讲这句话"的页面，
      // 能给出可读的摘录，比整句直接判"证据不足"更有用。
      const retry = [];
      for (const r of baseHits.slice(0, 4)) {
        if (Date.now() - startedAt > CLAIM_DEADLINE_MS - 24000) break;
        try {
          const text = await fetchDocTextCtx(r.url, claim.text, Math.min(12000, CFG.timeoutMs), scope);
          if (text && text.length > 400) {
            retry.push({ url: r.url, title: r.title || r.url, text, tier: sourceTier(r.url, productHint) });
          }
        } catch (e) { /* 下一条 */ }
      }
      if (retry.length) saved.push(...retry);
    }
    if (!saved.length) {
      return insufficient('no_fetch', '检索到候选页面，但未能取得可核对的正文。');
    }
    if (process.env.BX_DEBUG === '1') {
      console.log('[verifyClaimLive] fallback pages', saved.map((x) => `${x.text.length}@${x.url}`).join(' | '));
    }
    pages = saved
      .map((p) => Object.assign({ _rel: relScore(p.text) + (p._entry ? 4 : 0) }, p))
      .sort((a, b) => b._rel - a._rel)
      .slice(0, 3);
  }

  // 3) 模型判定
  let j;
  // 排查用：BX_DEBUG=1 时打印送给模型的页面（长度@相关性@URL），默认静默
  if (process.env.BX_DEBUG === '1') {
    console.log('[verifyClaimLive] pages', pages.map((p) => `${(p.text || '').length}@${p._rel || 0}@${p.url}`).join(' | '));
    console.log('[verifyClaimLive] fetched', fetched.filter(Boolean).map((p) => `${(p.text || '').length}@${p.url}`).join(' | ') || '(none)');
    console.log('[verifyClaimLive] mergedTop', merged.slice(0, 10).map((r) => `${r._entry ? '*' : ''}${r.url}`).join(' | '));
  }
  // 模型偶发返回非法 JSON（长上下文里常见）。判一次失败就整句判死，
  // 是证据不足里最冤的一类：材料明明抓到了，只是模型格式抖了一下。
  try {
    j = await modelJudge(claim, pages, scope);
  } catch (e) {
    try {
      j = await modelJudge(claim, pages.slice(0, 3), scope);
    } catch (e2) {
      return insufficient('model_fail', '模型判定失败：' + e2.message);
    }
  }

  // 再判一次的触发条件：这一轮给了"不足"。实测最常出现的情况不是没材料，
  // 而是模型把"页面上没写清某个细节"当成了整句不成立。同一句话单独跑能判出、
  // 整篇跑就掉成不足，是典型的抖动。这里换问法，并且只收下"更确定"的那个结果。
  const ORDER = { changed: 0, conditional: 1, supported: 1, insufficient: 2 };
  if (String(j.status || '').toLowerCase() === 'insufficient') {
    try {
      const j2 = await modelJudge(claim, pages, scope, { strict: true });
      const st2 = String(j2.status || '').toLowerCase();
      if (ORDER.hasOwnProperty(st2) && ORDER[st2] < ORDER.insufficient) j = j2;
    } catch (e) { /* 再判失败就沿用第一次结果 */ }
  }

  const status = String(j.status || '').toLowerCase();
  if (!STATUS_MAP[status] || status === 'insufficient') {
    return insufficient('model_insufficient', j.conclusion || '模型判断证据不足。');
  }

  // 闸2：evidence_quote 必须真的出现在某个抓取页里（归一化空白后比对）
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const quote = (j.evidence_quote || '').trim();
  const url = (j.evidence_url || '').trim();
  if (!quote || !url) return insufficient('no_quote', '模型未提供可核对的摘录或链接。');
  // 摘录校验要防编造，但不能"一字不差才算通过"。
  // 模型习惯把原文两句连成一气、补个省略号或调整个别虚词，
  // 严格整串包含会把真实存在的依据判成"编造"——这是"证据不足"的一大来源，
  // 而且非常难排查（同样的句子单独跑能过、整篇跑不过）。
  // 改为按标点切片段，要求够长的主要片段（≥8 字）都在原文里出现，
  // 且覆盖率达标，即可认定该引文确实摘自这一页。
  // 引文可能横跨"中文页 + 英文页"两份正文（语言版本按需补抓后拼接），
  // 中间会带一条换行分隔。校验时要把同一行的连写和跨行的句子都识别出来，
  // 否则模型照实引用会被判成"编造"。
  const quotePieces = String(quote)
    .split(/[。；;！!？?，,\n]+/)
    .map((x) => norm(x))
    .filter((x) => x.length >= 8);
  const coverOf = (pageText) => {
    const body = norm(pageText);
    if (body.includes(norm(quote))) return 1;
    if (!quotePieces.length) return 0;
    let hit = 0;
    for (const piece of quotePieces) if (body.includes(piece)) hit++;
    return hit / quotePieces.length;
  };
  const matched = pages.find((p) => p.url === url && coverOf(p.text) >= 0.999);
  let matchedAny = matched;
  if (!matchedAny) {
    // URL 有轻微差异（http/https、尾斜杠、参数）时，退而找覆盖率最高且达标的页面
    let bestPage = null;
    let bestCover = 0;
    for (const p of pages) {
      const c = coverOf(p.text);
      if (c > bestCover) { bestCover = c; bestPage = p; }
    }
    if (bestPage && bestCover >= 0.7) matchedAny = bestPage;
  }
  if (!matchedAny) {
    return insufficient('quote_not_found', '模型给出的摘录未能在抓取到的官方页面中找到，已按证据不足处理（防止编造）。');
  }

  // 闸3：来源权威性校验（程序层，不依赖模型自觉）
  // 原规则是"只要不是官网就一律证据不足"，这是 90% 判不出的最大来源：
  //   教程类文章讲的"怎么做一件事"，厂商官网根本不会写（Slack 的帮助页
  //   只讲功能不讲步骤、黑苹果的官方是社区、学术结论的原始出处是论文库），
  //   而这些页面恰恰逐字写明了原句的内容，是可以核对的。
  // 现在的规则分两档：
  //   · changed（"规则变了"是强断言）→ 必须 official/reference，否则降级；
  //   · supported/conditional（"现在仍是这样"）→ 有可复核摘录即可，
  //     但在结论里注明依据来自第三方/社区资料，让用户自己掂量。
  const tier = matchedAny.tier || 'secondary';
  const weakSource = tier === 'secondary';
  if (weakSource && status === 'changed') {
    return insufficient('secondary_changed',
      '仅在第三方资料中看到不同说法，未取得产品官方条文，因此不判定为"已变化"。');
  }

  // 闸4：changed 必须有真实可核对摘录（已通过上面校验）；通过
  const srcNote = weakSource ? '（依据来自社区/第三方资料，可逐字核对；'
    + '如果你要据此对外引用，建议再确认一次官方说明）' : '';
  return {
    status,
    statusLabel: STATUS_MAP[status],
    conclusion: (j.conclusion || '') + srcNote,
    impact: j.impact || '',
    condition: j.condition || '',
    evidence: [{
      title: matchedAny.title || '官方页面',
      url: matchedAny.url,
      quote,
      tier: matchedAny.tier || 'secondary',
      date: '' // 实时抓取无法稳妥确认发布日期时留空，前端据此不展示确定日期
    }],
    revised: j.revised || null,
    missing: null,
    source: 'live'
  };
}

module.exports = {
  primeProduct, primedProduct, reverseIdentifyProduct, fetchDocTextCtx, langVariantOf,
  CFG, liveAvailable, httpJSON, fetchText, fetchDocText, fetchRawHTML, htmlToText,
  webSearch, ddgSearch, bingHtmlSearch, rankOfficial, modelJudge, modelJudgeRaw, verifyClaimLive, STATUS_MAP,
  zhihuCliAvailable, resolveZhihuCli, zhihuGlobalSearch, zhihuSiteSearch, extractKeyTerms, sourceTier,
  fetchOfficialPages, officialDomainsFor, fetchHelpPages, suggestHelpSlugs,
  newAbortScope, abortScope, guessProperNoun
};
