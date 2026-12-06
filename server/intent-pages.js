// server/intent-pages.js —— 先认清"这句话在问哪一类事实"，再去找对应那一页
//
// 为什么需要这一层：
//   过去所有句子都按同一套候选去找页面，于是"Zoom 免费版会议限时 40 分钟"
//   和"Figma 免费版能建 3 个文件"都被送去抓厂商的 /pricing。
//   可这两件事在厂商站点上根本不是同一页：
//     · Zoom 的 40 分钟写在帮助中心文章（support.zoom.com/hc/...）
//     · Figma 的 3 个文件写在 /pricing 的功能对比表
//     · Notion 的区块上限写在帮助文档，pricing 页只写"含全部功能"
//   抓错页 = 模型只能回答"页面没提" = 证据不足。这是"九成证据不足"最硬的成因。
//
// 这一层做的是"意图 → 页面族"的映射：
//   限制/额度类 → limits、quotas、duration、blocks、seats…
//   价格/免费类 → pricing、plans、billing、free
//   操作/步骤类 → help、docs、guide、keybindings…
// 同时给出对应的**英文检索词**，因为厂商的帮助中心、sitemap slug 几乎都是英文。
'use strict';

// 中文概念 → 英文规则词。用于 sitemap slug 匹配、站内搜索、入口页拼接。
const CONCEPT = [
  // —— 额度与限制 ——
  [/时长|限时|分钟|小时/, ['duration', 'minutes', 'time-limit', 'meetings']],
  [/会议|参会|会议号/, ['meetings', 'meeting']],
  [/区块|block/i, ['blocks', 'block-limit']],
  [/席位|坐席|人数|成员.*(?:数|上限)/, ['seats', 'members', 'users']],
  [/消息|聊天记录|历史记录/, ['messages', 'history', 'message-history']],
  [/存储|空间|容量/, ['storage', 'space']],
  [/文件|上传/, ['files', 'uploads', 'upload-limit']],
  [/项目|仓库/, ['projects', 'repositories']],
  [/私有仓库/, ['private-repositories', 'repositories']],
  [/访客|游客/, ['guests', 'guest', 'visitors']],
  [/额度|配额|上限|限制|最多|不超过/, ['limits', 'quotas', 'restrictions']],
  [/次数|调用|请求|API/i, ['requests', 'rate-limit', 'api-limits', 'calls']],
  [/设备|端|客户端/, ['devices', 'device']],
  [/并发|同时/, ['concurrent', 'simultaneous']],
  [/带宽|流量/, ['bandwidth', 'traffic']],
  // —— 价格与套餐 ——
  [/免费|白嫖/, ['free', 'free-plan', 'free-tier']],
  [/价格|定价|收费|多少钱|美元|年费|月费/, ['pricing', 'plans', 'price', 'billing']],
  [/商业|商用|企业|公司/, ['commercial', 'business', 'enterprise']],
  [/学生|教育|学术/, ['education', 'student']],
  [/开源|非营利|公益/, ['open-source', 'nonprofit', 'charity']],
  [/版权|授权|许可|license/i, ['license', 'licensing', 'terms']],
  // —— 操作与功能 ——
  [/快捷(?:键|方式)|按键|组合键/, ['shortcut', 'shortcuts', 'keyboard-shortcuts', 'keybindings']],
  [/命令面板|命令行/, ['command-palette', 'commands', 'cli']],
  [/设置|配置|偏好/, ['settings', 'preferences', 'configuration']],
  [/同步|备份/, ['sync', 'backup']],
  [/导出|下载/, ['export', 'download']],
  [/数据库|视图|看板|画廊|日历/, ['database views', 'gallery calendar board layout']],
  [/子页面|访客/, ['subpages', 'guest permissions']],
  [/参数|精确匹配|近似匹配|返回列|查找区域/, ['lookup syntax', 'range_lookup exact approximate match']],
  [/分享|协作|共享/, ['share', 'sharing', 'collaboration']],
  [/安装|部署|升级/, ['install', 'installer', 'deploy', 'upgrade']],
  [/更新|版本|自动更新/, ['update', 'updates', 'release', 'changelog']],
  [/插件|扩展|市场/, ['extensions', 'marketplace', 'plugins']],
  [/注册|登录|账号/, ['sign-up', 'account', 'login']],
  [/加密|隐私|安全/, ['security', 'privacy', 'encryption']],
  [/退款|取消|退订/, ['refund', 'cancellation']],
  [/发票|付款|支付/, ['payment', 'invoice', 'billing']],
];

// 句子类型：决定该抓"规则页"还是"帮助文章"
function claimKind(text) {
  const t = String(text || '');
  const hasNumber = /\d/.test(t);
  const isLimit = /(?:最多|不超过|上限|限制|只能|仅|限|最多可|至多|不少于|至少)/.test(t)
    || /(?:只(?:能|可|支持)|最多|上不封顶|不限)/.test(t);
  const isPrice = /(?:免费|价格|定价|收费|多少钱|美元|元|年费|月费|付费|订阅)/.test(t);
  const isRule = /(?:必须|需要购买|禁止|不允许|可以商用|商用)/.test(t);
  const isHowTo = /(?:先|然后|接着|点击|打开|选择|输入|按|拖|进入|设置里)/.test(t);
  const isFeature = /(?:支持|提供|具备|可以|能够|允许)/.test(t);
  if (isPrice || isRule) return 'pricing';
  if (isLimit && hasNumber) return 'limits';
  if (isHowTo) return 'howto';
  if (isLimit) return 'limits';
  if (isFeature) return 'feature';
  return 'fact';
}

// 该句最该去的页面 slug（英文），用于拼候选 URL / 匹配 sitemap
function ruleSlugsFor(text) {
  const t = String(text || '');
  const kind = claimKind(t);
  const out = [];
  const push = (x) => { if (x && !out.includes(x)) out.push(x); };
  for (const [re, slugs] of CONCEPT) {
    if (re.test(t)) slugs.forEach(push);
  }
  if (kind === 'pricing') ['pricing', 'plans'].forEach(push);
  if (kind === 'limits') ['limits', 'quotas', 'pricing'].forEach(push);
  if (kind === 'howto') ['help', 'docs', 'guide'].forEach(push);
  return out;
}

// 英文检索词：给站内搜索 / sitemap 用。中文概念换成英文，
// 专有名词（产品名、驼峰词）原样保留。
function enQueryFor(text) {
  const t = String(text || '');
  const words = new Set();
  for (const m of t.match(/[A-Za-z][A-Za-z0-9.+_-]{1,}/g) || []) {
    const w = m.toLowerCase();
    if (w.length >= 2 && !/^(the|and|for|with|that|this|from|you|are|can|not|but|need|must)$/.test(w)) {
      words.add(w);
    }
  }
  for (const [re, slugs] of CONCEPT) {
    if (re.test(t)) slugs.slice(0, 2).forEach((s) => words.add(s));
  }
  return [...words].join(' ').slice(0, 120);
}

// 厂商帮助中心常见的"文章家族"入口（相对路径），按意图挑选
const FAMILY_PATHS = {
  limits: ['/help', '/hc/en-us', '/support', '/docs/limits', '/pricing'],
  pricing: ['/pricing', '/plans', '/pricing-faq', '/help'],
  howto: ['/help', '/docs', '/hc/en-us', '/support', '/guide'],
  feature: ['/features', '/help', '/docs', '/pricing'],
  fact: ['/help', '/docs', '/pricing'],
};

function familyPathsFor(text) {
  return FAMILY_PATHS[claimKind(text)] || FAMILY_PATHS.fact;
}

module.exports = { claimKind, ruleSlugsFor, enQueryFor, familyPathsFor, CONCEPT };
