// server/site-index.js —— 官方站点 sitemap 索引检索
//
// 为什么需要：官方站点的"站内搜索"很多是前端 JS 渲染的
// （Cloudflare developers、Notion help 都是），直接请求 HTML 拿不到结果；
// 而公共搜索引擎在当前网络下又全部被反爬或只返回广告。
// 但几乎每个官方文档站都公开 sitemap.xml —— 里面有全部页面 URL，
// 直连可达、不经过任何第三方、不会被限流。
// 拿 sitemap 按"URL 里的关键词"匹配，往往能直接定位到
// /r2/pricing、/pricing、/help/xxx 这类真正写着规则的深层页。
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const cache = new Map(); // origin -> { at, urls }
const pending = new Map();
const TTL = 10 * 60 * 1000;   // sitemap 内容变化很慢，缓存 10 分钟

async function getText(url, timeout = 15000) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept': 'application/xml,text/xml,text/plain,*/*' },
    signal: AbortSignal.timeout(timeout)
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

function extractLocs(xml) {
  const out = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?([^<\]]+?)(?:\]\]>)?\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1].trim());
  return out;
}

// 递归展开 sitemap index（最多两层，避免站点把索引套太深）
async function collectUrls(entryUrl, depth = 0) {
  const xml = await getText(entryUrl);
  const locs = extractLocs(xml);
  const isIndex = /<sitemapindex/i.test(xml);
  if (!isIndex) return locs;
  if (depth >= 2) return [];
  // 子 sitemap 往往按语言/板块拆开，前几个可能就是 es-es、ja-jp。
  // 只取前 8 个会漏掉真正需要的中文/英文帮助页（Notion 的 353 个 help 页
  // 就分散在靠后的子 sitemap 里），所以放宽上限，但并发抓取。
  const preferred = locs.filter((u) => /(?:^|\/)(?:zh|en)(?:-|\/|_)/i.test(u));
  const others = locs.filter((u) => !preferred.includes(u));
  const origin = new URL(entryUrl).origin;
  const children = [...preferred, ...others].filter((url) => sameOrigin(url, origin)).slice(0, 18);
  const nested = await Promise.all(children.map((u) => collectUrls(u, depth + 1).catch(() => [])));
  return nested.flat();
}

/**
 * 取某个站点的所有页面 URL（带缓存）
 * @param {string} origin 例如 https://developers.cloudflare.com
 */
function sameOrigin(url, origin) {
  try { return new URL(url).origin === origin; }
  catch { return false; }
}

async function documentIndex(origin) {
  const text = await getText(`${origin}/llms.txt`, 3500);
  if (/^\s*<(?:!doctype|html)/i.test(text)) return [];
  return [...text.slice(0, 400000).matchAll(/\]\((https?:\/\/[^\s)]+)\)/g)]
    .map((match) => match[1]).filter((url) => sameOrigin(url, origin) && !/\.txt(?:\?|$)/i.test(url));
}

async function collectIndex(key) {
  let urls = [];
  try {
    const nonempty = async (promise) => {
      const entries = await promise;
      if (!entries.length) throw new Error('Empty index');
      return entries;
    };
    urls = await Promise.any([nonempty(collectUrls(`${key}/sitemap.xml`)), nonempty(documentIndex(key))]);
  } catch { /* Try conventional split sitemap names when neither main index exists. */ }
  for (const c of urls.length ? [] : [`${key}/sitemap_index.xml`, `${key}/sitemap-0.xml`]) {
    try {
      const got = await collectUrls(c);
      if (got.length) { urls = got; break; }
    } catch (e) { /* 试下一个 */ }
  }
  // 只留同域链接，去掉图片/附件
  return [...new Set(urls.filter((u) => sameOrigin(u, key) && !/\.(?:png|jpe?g|gif|svg|webp|pdf|zip|css|js|ico)(?:\?|$)/i.test(u)))];
}

async function sitemapUrls(origin) {
  const key = new URL(origin).origin;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.urls.length ? TTL : 60000)) return hit.urls;
  if (pending.has(key)) return pending.get(key);
  const request = collectIndex(key).then((urls) => {
    cache.set(key, { at: Date.now(), urls });
    return urls;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

// 中文/英文关键词 → 适合在 URL 里匹配的 slug 片段
function slugTerms(query) {
  const raw = String(query || '');
  const out = new Set();
  for (const m of raw.match(/[A-Za-z][A-Za-z0-9]{1,}/g) || []) out.add(m.toLowerCase());
  // 两字母的产品名（R2、S3、S1）在 URL 里精确出现才有意义，
  // 但它们在正文里往往很短、容易被后续过滤掉，这里单独保留。
  for (const m of raw.match(/[A-Z][0-9]/g) || []) out.add(m.toLowerCase());
  const map = {
    '价格': ['pricing', 'plans'], '定价': ['pricing', 'plans'], '收费': ['pricing'],
    '免费': ['free', 'pricing'], '额度': ['pricing', 'limits', 'quotas'],
    '限制': ['limits', 'restrictions', 'quotas'], '上限': ['limits', 'quotas'],
    '协作': ['collaborat', 'sharing', 'members'], '访客': ['guest', 'guests'],
    '版本历史': ['version-history', 'history'], '历史': ['history'],
    '文件': ['files', 'uploads'], '上传': ['upload', 'uploads'],
    '消息': ['message', 'messages'], '存储': ['storage'],
    '函数': ['function', 'functions'], '插件': ['extension', 'plugin'],
    '快捷键': ['shortcut', 'keybind', 'keyboard'], '命令': ['command'],
    '安装': ['install', 'setup'], '配置': ['config', 'settings', 'setup'],
    '工作区': ['workspace', 'workspaces'], '终端': ['terminal'],
    // 以下是"官方文档里一定有、但中文措辞与 URL slug 完全不沾边"的高频功能词。
    // 不加映射的话，像"按 Ctrl+Shift+P 打开命令面板"这类句子在 sitemap 里
    // 只能匹配到 ctrl/shift 两个词，永远落不到 /docs/configure/keybindings。
    '命令面板': ['keybind', 'command-palette', 'commands'], '面板': ['palette', 'panel'],
    '扩展': ['extension', 'extensions', 'marketplace'], '市场': ['marketplace'],
    '搜索': ['search'], '替换': ['replace'], '调试': ['debug'],
    '远程': ['remote', 'ssh'], '部署': ['deploy', 'deployment'],
    '同步': ['sync'], '主题': ['theme', 'themes'], '字体': ['font', 'fonts'],
    '账户': ['account', 'accounts'], '登录': ['signin', 'sign-in', 'login'],
    '导出': ['export'], '导入': ['import'], '分享': ['share', 'sharing'],
    '工作表': ['worksheet', 'worksheets', 'sheets'], '数据透视表': ['pivottable', 'pivot-table', 'pivot'],
    '图表': ['chart', 'charts'], '公式': ['formula', 'formulas'],
    '打印': ['print'], '模板': ['template', 'templates'],
    '团队': ['team', 'teams'], '成员': ['member', 'members', 'users'],
    '安全': ['security'], '权限': ['permission', 'permissions', 'roles'],
    '备份': ['backup', 'backups'], '恢复': ['restore', 'recovery'],
    '带宽': ['bandwidth'], '流量': ['traffic'], '缓存': ['cache', 'caching'],
    '域名': ['domain', 'domains'], '证书': ['certificate', 'ssl', 'tls'],
    '密钥': ['key', 'keys', 'token'], '接口': ['api', 'apis'],
  };
  for (const [zh, ens] of Object.entries(map)) {
    if (raw.includes(zh)) for (const e of ens) out.add(e);
  }
  // 中文连写词（免费额度、存储空间、自定义域名）在 map 里没有条目，
  // 但官方页的 slug 讲的正是这件事（/pricing/、/custom-domains/）。
  // 只在句子里出现"规则类"字样时才补价格/限制页——这类页面才是写规则的正文页。
  // 绝不能把单字放进关键词参与评分：单字几乎每页都命中，排序会变成随机。
  const RULE = /(?:免费|价格|定价|额度|限制|上限|收费|收费|备案|容量|配额|套餐|多少钱|收费)/;
  const SUBJECT = [
    ['存储', ['storage']], ['空间', ['storage', 'space']],
    ['域名', ['domain', 'domains']], ['访客', ['guest', 'guests']],
    ['页面', ['page', 'pages']], ['区块', ['block', 'blocks']],
    ['账号', ['account', 'accounts']], ['会员', ['member', 'members', 'plan']],
    ['计划', ['plan', 'plans', 'pricing']], ['压缩', ['compress', 'compression']],
    // 「个人版不限区块」这类句子，官方页写的是 Unlimited blocks，slug 里是 blocks；
    // 只补 pricing 会漏掉真正写着额度的那一页。
    ['区块', ['block', 'blocks']], ['数量', ['blocks', 'limits']],
    ['分钟', ['meetings', 'duration', 'minutes']], ['会议', ['meetings', 'meeting']],
    ['时长', ['duration', 'minutes', 'limits']], ['私有仓库', ['repositories', 'private']],
    ['仓库', ['repository', 'repositories']], ['席位', ['seats']], ['不限', ['unlimited', 'limits']],
    ['终端', ['terminal']], ['插件', ['extension', 'plugin', 'extensions']],
    ['上传', ['upload', 'uploads']], ['下载', ['download', 'downloads']],
  ];
  if (RULE.test(raw)) {
    for (const e of ['pricing', 'plans', 'price', 'prices', 'limits', 'quota', 'quotas', 'billing']) out.add(e);
    // 国内厂商的"对象存储"其实就是存储空间，价格页叫 /prices/kodo
    if (raw.includes('对象存储') || raw.includes('存储')) out.add('kodo');
    for (const [zh, ens] of SUBJECT) if (raw.includes(zh)) for (const e of ens) out.add(e);
  }
  // 短产品名（r2/s3）保留；其余太短的关键词（a/of 之类）丢掉
  return [...out].filter((t) => t.length >= 3 || /^[a-z]\d$/.test(t));
}

/**
 * 在站点 sitemap 里按关键词找最相关的页面
 * @returns [{url, score}]
 */
async function findPages(origin, query, limit = 6) {
  const urls = await sitemapUrls(origin).catch(() => []);
  if (!urls.length) return [];
  const terms = slugTerms(query);
  if (!terms.length) return [];
  // 产品名本身（可含数字：r2、s3、xlookup）在路径里出现，说明这页讲的就是这个产品。
  // 不单独加权的话，"R2 免费额度" 会因为 r2 只有两个字符被过滤掉，
  // 最后挑出 /cloudflare-one/tutorials/r2-logs/ 这种只是提到 r2 的无关教程。
  const productTokens = new Set();
  for (const m of String(query || '').match(/[A-Za-z][A-Za-z0-9]{1,}/g) || []) {
    const t = m.toLowerCase();
    if (t.length >= 2) productTokens.add(t);
  }
  const scored = [];
  for (const u of urls) {
    const path = u.slice(origin.length).toLowerCase();
    // 非中文/英文的语言版本（/es-es/、/ja-jp/、/de-de/）内容相同但读起来没用，
    // 而且会把真正的中文/英文页挤掉。
    if (/^\/(?!(?:zh|en)(?:-|\/))[a-z]{2}-[a-z]{2}(?:-|\/)/i.test(path)) continue;
    let sc = 0;
    for (const t of terms) {
      if (!path.includes(t)) continue;
      // r2/s3 这类两字产品名，命中路径段（/r2/）比命中长词更有指向性
      if (/^[a-z]\d$/.test(t) && new RegExp('(?:^|/)' + t + '(?:/|-|$)').test(path)) sc += 5;
      else sc += t.length >= 6 ? 3 : 2;
    }
    if (!sc) continue;
    // 产品名命中路径段（/r2/、/kv/、/picgo/）额外加权。
    // "R2 免费额度" 会把 path 里所有含 r2 的页都算命中（r2-logs、r2/buckets/…），
    // 这些都是"顺带提到"，真正回答额度的是 /r2/pricing/。只有路径段完全等于
    // 产品名、或段以产品名开头（r2-pricing）才说明这页在讲该产品本身。
    for (const t of productTokens) {
      const re = new RegExp('(?:^|/)' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[/-])');
      if (re.test(path)) { sc += 6; break; }
    }
    // 深层页优先：/r2/pricing 比 /r2 更能回答具体问题
    const depth = path.split('/').filter(Boolean).length;
    sc += Math.min(depth, 3);
    // 语言偏好：同一篇帮助文档常有 /zh-cn、/zh-tw、/en-gb、/es 多份。
    // 内容一样但用户读的是中文，且中文页的措辞才和原句对得上（"访客""免费"）。
    // 简体中文最高，其它中文次之，非中文再降一档，避免同一页的多个语言版本
    // 把给模型的 4 个名额全占掉。
    if (/^\/zh-cn(?:\/|$)/.test(path) || !/^\/[a-z]{2}(?:-[a-z]{2,4})?(?:\/|$)/.test(path)) sc += 6;
    else if (/^\/zh/.test(path)) sc += 2;
    else if (/^\/(?:en|zh-hans)/.test(path)) sc += 1;
    else sc -= 3;
    scored.push({ url: u, score: sc });
  }
  scored.sort((a, b) => b.score - a.score);
  // 去重：同一条路径只保留一个
  const seen = new Set();
  const out = [];
  for (const s of scored) {
    const k = s.url.replace(/\/$/, '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { sitemapUrls, findPages, slugTerms };
