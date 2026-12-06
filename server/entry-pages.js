// server/entry-pages.js —— 厂商官方站点的"入口页"识别
// sitemap 通道能定位到具体帮助页，但很多厂商的定价/规则页不讲人话：
//   七牛云的对象存储价格页是 https://www.qiniu.com/prices/kodo
//   阿里云是 /price/...，Cloudflare 是 /r2/pricing
// 只看 slug 里的英文词，永远把"存储空间"对到 /products/storage 这种营销页，
// 真正写着免费额度的 /prices/kodo 反而排不上。这里维护一份"入口页"名单。
'use strict';

// 域名 → 该站"规则/价格/帮助"入口页（相对路径）
const ENTRY_PAGES = {
  'www.qiniu.com': ['/prices/kodo', '/products/kodo'],
  'qiniu.com': ['/prices/kodo', '/products/kodo'],
  'www.cloudflare.com': ['/plans/'],
  'developers.cloudflare.com': ['/r2/pricing/', '/r2/platform/limits/'],
  'help.aliyun.com': ['/zh/oss/product-overview/billing-overview', '/zh/oss/product-overview/overview'],
  'www.aliyun.com': ['/price/oss', '/product/oss'],
  'cloud.tencent.com': ['/document/product/436', '/pricing/1'],
  // 顺序即优先级：注册/登录页几乎不含任何规则条文，放在最前会占掉唯一的抓取名额，
  // 而真正写着额度与期限的是 /pricing。定价页必须排第一。
  'www.notion.com': ['/pricing', '/help/start-here/create-an-account', '/signup'],
    // 这些站点的主路径就是规则页，且公共搜索对它们基本无解：
    // Bing 会把整句里的 'pricing' 当词条返回词典站，360 出验证码，Sogou 弹验证码。
    // 实测 /pricing 能直接拿到写着免费额度与期限的正文（Slack 11.9k 字、Zoom 4.3k 字、
    // GitHub 17.6k 字），这是当前网络环境下最可靠的一路。
    'www.slack.com': ['/pricing', '/help'] ,
    'slack.com': ['/pricing', '/help'],
    'www.zoom.us': ['/pricing', '/products/meetings/zoom-free-meetings'],
    'zoom.us': ['/pricing'],
    'www.figma.com': ['/pricing/', '/pricing-faq/'],
    'figma.com': ['/pricing/', '/pricing-faq/'],
    'github.com': ['/pricing', '/features/actions'],
    'www.github.com': ['/pricing'],
    'www.docker.com': ['/pricing', '/product/desktop'],
    'docker.com': ['/pricing'],
    'obsidian.md': ['/pricing', '/license', '/commercial-license'],
    'www.obsidian.md': ['/pricing'],
    'www.dropbox.com': ['/plans'],
    'www.atlassian.com': ['/software/jira/pricing', '/software/confluence/pricing'],
    'www.google.com': ['/search/docs/about'],
    'support.google.com': ['/drive/answer/176027'],
  'notion.com': ['/pricing', '/help/start-here/create-an-account', '/signup'],
  'www.notion.so': ['/pricing'],
  'notion.so': ['/pricing'],
  // Excel 函数帮助：support.microsoft.com 的路径就是函数名小写，
  // 直接给出来，比让 sitemap 去猜快得多，也避开公共搜索的一堆教程站。
  'support.microsoft.com': ['/zh-cn/office/xlookup', '/en-us/office/xlookup', '/zh-cn/office/vlookup', '/zh-cn/office/hlookup'],
  'code.visualstudio.com': ['/docs/configure/keybindings'],
  'docs.picgo.app': ['/zh/gui/guide/config', '/zh/gui/guide/'],
  'picgo.app': ['/zh/'],
  'www.jsdelivr.com': ['/'],
};

// 句子里提到某类能力时，入口页里带这些 slug 的优先
const CAPABILITY_HINTS = {
  pricing: ['pric', 'price', 'plan', 'billing', 'quota', 'limit', 'free'],
  help: ['help', 'docs', 'doc', 'guide', 'tutorial', 'faq', 'kb'],
};

// 站点内部"关键词 → 具体页面"映射：这类页面在 sitemap 里 slug 与本句措辞
// 完全对不上，但内容恰恰写的就是这件事。例如 PicGo 的 accessKey/secretKey
// 只出现在 /zh/gui/guide/config（图形界面设置页），而 sitemap 打分把它
// 排到第 5、公共搜索也搜不到。直接给"句子里点到这些词"的情况指定入口。
const TOPIC_ENTRY = [
  {
    re: /21\.1\b|\bMCP\b|AI\s*(?:assistants?|助手)|\bCodex\b/i,
    hosts: ['www.blackmagicdesign.com'],
    paths: ['/media/partial/release/20260908-03', '/support/partial/llm-release-notes-summary'],
  },
  {
    re: /\b(?:color|fusion|qualifier|mask|color grading)\b|调色|节点|遮罩|跟踪|色轮/i,
    hosts: ['www.blackmagicdesign.com'],
    paths: ['/products/davinciresolve/color', '/products/davinciresolve/fusion'],
  },
  {
    re: /\bWAL\b|隔离级别|并发(?:读写|写入)|日志模式/i,
    hosts: ['sqlite.org'],
    paths: ['/wal.html', '/isolation.html'],
  },
  {
    re: /线程|threadsafe|threading mode/i,
    hosts: ['sqlite.org'],
    paths: ['/threadsafe.html'],
  },
  {
    re: /\bdocker[\s-]+compose\b|\bCompose\s*[vV]?[125]\b/i,
    hosts: ['docs.docker.com'],
    paths: ['/reference/cli/docker/compose/up/', '/compose/support-and-feedback/faq/'],
  },
  {
    re: /\bpip3?\s+install\s+docker-compose\b|(?=.*\bcompose\b)(?:安装|预装|自带|集成|install|bundled|integrated)/i,
    hosts: ['docs.docker.com'],
    paths: ['/compose/install/linux/', '/compose/install/'],
    urls: ['https://www.docker.com/blog/announcing-compose-v2-general-availability/'],
  },
  {
    re: /\bvenv\b|virtual environment|虚拟环境/i,
    hosts: ['docs.python.org'],
    paths: ['/3/library/venv.html'],
  },
  {
    re: /\b(?:import\s+imp|distutils)\b|\bimp 模块/i,
    hosts: ['docs.python.org'],
    paths: ['/3.12/whatsnew/3.12.html'],
  },
  {
    re: /\b(?:np\.float_|np\.complex_|np\.string_|NumPy\s+2(?:\.0)?)\b/i,
    hosts: ['numpy.org'],
    paths: ['/doc/2.0/release/2.0.0-notes.html', '/doc/2.0/numpy_2_0_migration_guide.html'],
  },
  {
    re: /\b(?:git\s+status|working tree status)\b/i,
    hosts: ['git-scm.com'],
    paths: ['/docs/git-status'],
  },
  {
    re: /\b(?:npm\s+ci|npm-ci|package-lock\.json)\b/i,
    hosts: ['docs.npmjs.com'],
    paths: ['/cli/v11/commands/npm-ci/'],
  },
  {
    re: /GitHub Pages|pages site/i,
    hosts: ['docs.github.com'],
    paths: ['/en/pages/getting-started-with-github-pages/about-github-pages'],
  },
  {
    re: /(?=.*(?:密码|password))(?=.*(?:HTTPS|\bGit\b|push|推送))/i,
    hosts: ['docs.github.com'],
    paths: ['/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github'],
    urls: ['https://github.blog/news-insights/company-news/token-authentication-requirements-for-api-and-git-operations/'],
  },
  {
    re: /\bdocker\s+(?:(?:image|buildx)\s+)?build\b|\bDockerfile\b/i,
    hosts: ['docs.docker.com'],
    paths: ['/reference/dockerfile/', '/build/concepts/overview/'],
  },
  {
    re: /\bdocker\s+(?:container\s+)?run\b/i,
    hosts: ['docs.docker.com'],
    paths: ['/reference/cli/docker/container/run/'],
  },
  {
    re: /\bdocker\s+(?:image\s+)?pull\b|(?:下载|拉取).{0,18}(?:镜像|image)/i,
    hosts: ['docs.docker.com'],
    paths: ['/reference/cli/docker/image/pull/'],
  },
  {
    re: /客户端.{0,35}服务端|\bdockerd\b|docker\s+(?:daemon|demon)|client[-– ]server/i,
    hosts: ['docs.docker.com'],
    paths: ['/engine/'],
  },
  {
    re: /(?:任何|任意|无论).{0,22}(?:环境|架构|平台)|跨平台|\b(?:arm64|amd64|multi[- ]platform|run everywhere)\b/i,
    hosts: ['docs.docker.com'],
    paths: ['/build/building/multi-platform/'],
  },
  {
    re: /\bcgroups?\b|(?:限制|上限).{0,15}(?:内存|CPU)|(?:内存|CPU).{0,15}(?:限制|上限)|--memory|--cpus/i,
    hosts: ['docs.docker.com'],
    paths: ['/engine/containers/resource_constraints/'],
  },
  {
    re: /私有仓库|private repositor/i,
    hosts: ['docs.github.com'],
    paths: ['/en/get-started/learning-about-github/githubs-plans', '/en/repositories/creating-and-managing-repositories/about-repositories'],
  },
  {
    re: /(?:结构化)?模式匹配|\bmatch\b.{0,25}\bcase\b/i,
    hosts: ['docs.python.org'],
    paths: ['/3/reference/compound_stmts.html', '/3/whatsnew/3.10.html'],
  },
  {
    // 配置类：在设置里填 AccessKey / SecretKey / token
    re: /(?:AccessKey|SecretKey|SecretId|Access[_\s]?Key|配置|设置|密钥|token)/i,
    hosts: ['docs.picgo.app'],
    paths: ['/zh/gui/guide/config', '/zh/core/guide/config'],
  },
  {
    re: /(?:七牛|qiniu|对象存储|存储空间|免费额度)/i,
    hosts: ['docs.picgo.app'],
    paths: ['/zh/gui/guide/config'],
  },
  {
    // 账号/注册类：官方的"创建账户"帮助页，sitemap 常漏
    re: /(?:注册|sign\s*up|创建账号|创建账户|开户|邮箱)/i,
    hosts: ['www.notion.com', 'notion.com'],
    paths: ['/help/start-here/create-an-account', '/signup'],
  },
  {
    re: /#N\/A|找不到.{0,8}(?:查找值|匹配)|no (?:match|result)/i,
    hosts: ['support.microsoft.com'],
    paths: ['/en-us/excel/how-to-correct-a-n-a-error'],
  },
  {
    re: /(?:lookup|查找).{0,45}(?:性能|速度|变慢|performance|slow)|性能|变慢|performance/i,
    hosts: ['support.microsoft.com'],
    paths: [],
    urls: ['https://learn.microsoft.com/en-us/office/vba/excel/concepts/excel-performance/excel-tips-for-optimizing-performance-obstructions'],
  },
  {
    // Excel 函数：函数名就是路径末段
    re: /(?:XLOOKUP|VLOOKUP|HLOOKUP|INDEX|MATCH|SUMIF|COUNTIF)/i,
    hosts: ['support.microsoft.com'],
    fnPaths: true,
  },
  {
    // 快捷键 / 命令面板
    re: /(?:Ctrl\+|快捷键|命令面板|keybinding|command\s*palette)/i,
    hosts: ['code.visualstudio.com'],
    paths: ['/docs/configure/keybindings', '/docs/reference/default-keybindings'],
  },
];

// support.microsoft.com 函数帮助页的固定文章 ID（路径末段的 GUID）。
const FN_GUID = {
  xlookup: 'b7fd680e-6d10-43e6-84f9-88eae8bf5929',
  vlookup: '0bbc8083-26fe-4963-8ab8-93a18ad188a1',

};

function hostsOf(host) {
  return String(host || '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
}

function sameHost(a, b) {
  const strip = (h) => String(h || '').toLowerCase().replace(/^www\./, '');
  return strip(a) === strip(b);
}

/**
 * 取某站点的候选入口页 URL
 * @param {string} host 主机名（可带 www）
 * @param {string} claimText 原句，用来挑"价格类"还是"文档类"入口
 * @returns {string[]}
 */
function entryPagesFor(host, claimText) {
  const h = hostsOf(host);
  const text = String(claimText || '');
  const wantPrice = /(?:免费|价格|定价|额度|限制|上限|收费|容量|配额|套餐|多少钱|升级|版本|付费|账单)/.test(text);
  const price = [];
  const other = [];

  // 1) 按话题直接指定（命中率最高，优先）
  for (const rule of TOPIC_ENTRY) {
    if (!rule.re.test(text)) continue;
    if (!rule.hosts.some((x) => sameHost(x, h))) continue;
    if (rule.fnPaths) {
      // 函数名即路径：中英文各一份，路径末段就是函数名小写
      const fns = String(text).match(/\b(XLOOKUP|VLOOKUP|HLOOKUP|INDEX|MATCH|SUMIFS?|COUNTIFS?)\b/gi) || [];
      for (const fn of Array.from(new Set(fns.map((x) => x.toLowerCase())))) {
        // support.microsoft.com 的函数页路径里带 GUID，没有 GUID 的短路径一律 404。
        // 这张表就是这些 GUID（官方文章 ID），命中就直取，不必再绕搜索。
        // 实际测试：规范地址 /excel/functions/<fn>-function 在微软站上更容易被 WAF 拦，
        // 带 GUID 的 /office/<fn>-function-<guid> 反而稳定返回 200。所以 GUID 路径优先，
        // 规范地址只作备用。
        // 微软函数帮助页的路径现在要求"函数名 + GUID"同时出现（xlookup-函数-<guid>）。
        // 只有 GUID 的短路径会 301，而 /excel/functions/<fn>-function 早已 404。
        // 抓这一页必须用带 slug 的写法，否则整篇 Excel 类教程都没有官方页可依据。
        const guid = FN_GUID[fn];
        if (guid) {
          price.unshift(`https://${h}/zh-cn/office/${fn}-%E5%87%BD%E6%95%B0-${guid}`);
          price.unshift(`https://${h}/en-us/office/${fn}-function-${guid}`);
        }
        // 只有 GUID 的短路径留作备用：抓取层会跟随 301 拿到真实地址
        if (guid) {
          price.push(`https://${h}/zh-cn/office/${fn}-function-${guid}`);
          price.push(`https://${h}/en-us/office/${fn}-function-${guid}`);
        }
      }
      continue;
    }
    for (const url of rule.urls || []) price.unshift(url);
    for (const p of rule.paths) price.unshift(`https://${h}${p}`);
  }

  // 2) 站点级入口名单
  for (const [k, list] of Object.entries(ENTRY_PAGES)) {
    if (!sameHost(k, h)) continue;
    for (const p of list) {
      const isPrice = CAPABILITY_HINTS.pricing.some((w) => p.includes(w));
      const url = `https://${h}${p}`;
      // 讲价格时先放价格页；讲功能时把价格页往后排（但仍保留，很多功能限制写在定价页）
      if (wantPrice && isPrice) price.push(url);
      else other.push(url);
    }
  }
  const out = price.concat(other);
  return Array.from(new Set(out)).slice(0, 4);
}

module.exports = { ENTRY_PAGES, TOPIC_ENTRY, entryPagesFor };
