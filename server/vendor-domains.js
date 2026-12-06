// server/vendor-domains.js —— 产品 → 厂商官方域名映射
// 核验时，"官方依据"才是能定论的关键。很多产品的官方文档并不在 <产品>.com 上：
//   Excel/Word/PowerPoint → support.microsoft.com、learn.microsoft.com
//   Chrome/Gmail/Android  → support.google.com、developer.chrome.com
//   Photoshop/Premiere    → helpx.adobe.com
// 只按"域名标签等于产品名"判断，这些官网页会被误判成第三方博客，
// 模型拿到正确页面也只能回答"证据不足"——这正是整类文章判不出结论的原因。
'use strict';

// key 用小写、去空格的产品名；value 是官方主机名（含子域）
const VENDOR_DOMAINS = {
  // 微软系
  excel: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  word: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  powerpoint: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  outlook: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  onedrive: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  teams: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  windows: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  edge: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  sharepoint: ['support.microsoft.com', 'learn.microsoft.com', 'microsoft.com'],
  azure: ['learn.microsoft.com', 'azure.microsoft.com', 'microsoft.com'],
  // Google 系
  chrome: ['support.google.com', 'developer.chrome.com', 'chromium.org', 'chrome.google.com'],
  gmail: ['support.google.com', 'mail.google.com'],
  youtube: ['support.google.com', 'youtube.com'],
  android: ['developer.android.com', 'support.google.com'],
  'google drive': ['support.google.com', 'drive.google.com'],
  sheets: ['support.google.com'],
  docs: ['support.google.com'],
  'google maps': ['support.google.com', 'maps.google.com'],
  gemini: ['support.google.com', 'deepmind.google'],
  // Adobe 系
  photoshop: ['helpx.adobe.com', 'adobe.com'],
  premiere: ['helpx.adobe.com', 'adobe.com'],
  illustrator: ['helpx.adobe.com', 'adobe.com'],
  lightroom: ['helpx.adobe.com', 'adobe.com'],
  acrobat: ['helpx.adobe.com', 'adobe.com'],
  // 开发 / 云服务
  git: ['git-scm.com'],
  github: ['docs.github.com', 'github.com', 'github.blog'],
  docker: ['docs.docker.com', 'docker.com'],
  dify: ['docs.dify.ai', 'dify.ai'],
  sqlite: ['sqlite.org'],
  'davinci resolve': ['www.blackmagicdesign.com', 'blackmagicdesign.com'],
  '中国载人航天': ['www.cmse.gov.cn', 'cmse.gov.cn'],
  kubernetes: ['kubernetes.io'],
  vercel: ['vercel.com'],
  netlify: ['docs.netlify.com', 'netlify.com'],
  cloudflare: ['developers.cloudflare.com', 'cloudflare.com', 'support.cloudflare.com'],
  'cloudflare r2': ['developers.cloudflare.com', 'cloudflare.com'],
  aws: ['docs.aws.amazon.com', 'aws.amazon.com'],
  'amazon s3': ['docs.aws.amazon.com', 'aws.amazon.com'],
  aliyun: ['help.aliyun.com', 'aliyun.com'],
  qiniu: ['developer.qiniu.com', 'qiniu.com'],
  tencent: ['cloud.tencent.com', 'cloud.tencent.com.cn'],
  // 常用工具
  picgo: ['docs.picgo.app', 'picgo.app'],
  jsdelivr: ['www.jsdelivr.com'],
  prettier: ['prettier.io'],
  notion: ['www.notion.com', 'notion.com'],
  figma: ['help.figma.com', 'figma.com'],
  obsidian: ['help.obsidian.md', 'obsidian.md'],
  'vs code': ['code.visualstudio.com'],
  vscode: ['code.visualstudio.com'],
  eslint: ['eslint.org'],
  webpack: ['webpack.js.org'],
  vite: ['vitejs.dev', 'vite.dev'],
  react: ['react.dev', 'reactjs.org'],
  vue: ['vuejs.org'],
  python: ['docs.python.org', 'python.org'],
  node: ['nodejs.org'],
  postgresql: ['postgresql.org'],
  npm: ['docs.npmjs.com', 'npmjs.com'],
  wordpress: ['wordpress.org', 'wordpress.com'],
  nasa: ['nasa.gov'],
  shopify: ['help.shopify.com', 'shopify.com'],
  canva: ['canva.com', 'help.canva.com'],
  zoom: ['support.zoom.us', 'zoom.us'],
  discord: ['support.discord.com', 'discord.com'],
  telegram: ['telegram.org'],
  wechat: ['weixin.qq.com'],
  weixin: ['weixin.qq.com'],
};

// 官方站点的"文档路径"特征：命中的算 reference（同样可作依据）
const DOC_PATH = /\/(docs?|help|support|learn|api|reference|guide|tutorial|faq|kb|articles?|releases?|changelog|whatsnew|update)\b/;

function vendorHostsFor(productHint) {
  const k = String(productHint || '').toLowerCase().trim();
  if (!k) return null;
  if (VENDOR_DOMAINS[k]) return VENDOR_DOMAINS[k];
  const compact = k.replace(/[^a-z0-9]/g, '');
  if (!compact) return null;
  for (const [name, hosts] of Object.entries(VENDOR_DOMAINS)) {
    if (name.replace(/[^a-z0-9]/g, '') === compact) return hosts;
  }
  return null;
}

module.exports = { VENDOR_DOMAINS, DOC_PATH, vendorHostsFor };
