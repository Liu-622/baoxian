'use strict';

// server/fact-check.js
//
// 两件事：
//   1) 判断"这句话该不该去核"（checkable）
//   2) 把信息密集但句号稀少的页面（定价表、额度表）切成可打分的块（splitInfoBlocks）
//
// 为什么要第 2 件事：Notion 定价页去掉标签后是一整条长文本，
// "Plus* $10 per seat / month"前后都没有句号，整页只切出 1 行。
// 一行就无法按关键词排序，答案明明在正文里，模型却只看到开头那段导航，
// 于是"价格是多少"永远判成"未提及"。

// 过渡句、寒暄、水话：不承载任何可核内容，识别阶段就该丢掉
const BOILERPLATE = [
  /^(那么|所以|因此|总之|综上|另外|此外|其实|当然|不过|话说回来)[，,、]?$/,
  /^(大家好|你好|hello|hi|谢邀|第一次|新手|先说结论|说几个|废话不多说|话不多说|先说两句)/i,
  /^(点赞|收藏|关注|转发|求赞|一键三连|码字不易|觉得有用|手动doge)/i,
  /(以上|就是这些|差不多就这些|大概就是这样)[。！!]?$/,
  /^(那么问题来了|说到这里|回到正题|言归正传)[，,]?/,
  // 常见的开场白：只做铺垫，不含任何可核信息
  /^(很多新手|不少新手|很多人|有不少人|经常有人|总有人)(问|会问|私信)/,
  /^(先说|首先|第一点|第二点|最后一点)[，,]?(?=[^。]{0,6})/,
];

// 纯观点/感受：没有"世界上的哪个状态"可以对照，天然不判对错
const PURE_OPINION = /我觉得|我认为|在我看来|个人认为|更喜欢|更好用|不好用|很难用|太贵了|不值|推荐大家|建议你|建议大家|说真的|说实话/;

// 明确的个人经历：讲的是"我身上发生过什么"，无法外部核实
const PURE_EXPERIENCE = /^(我|我们)(当时|那会|当年|之前|曾经|第一次|用|试|买|装|跑|做过)|亲测|实测过/;

// 可核对的外部事实特征：限制 / 价格 / 功能 / 规则 / 操作要求
const CHECKABLE = [
  /\d+(?:\.\d+)?\s*(?:美元|元|块|¥|\$|MB|GB|TB|KB|条|次|天|个|页|人|%|小时|分钟)/,
  /(免费版|付费版|专业版|个人版|团队版|企业版|基础版|教育版|试用|订阅|套餐|年付|月付|会员)/,
  /(最多|最少|至多|至少|上限|下限|额度|限制|配额|不得超过|不能超过|只能|仅支持|不支持|支持)/,
  /(必须|需要先|默认是|默认|会自动|不会自动|设置为?)/,
  /(版本|更新|升级|下线|取消|改为|调整|新增|移除|停用)/,
  /(功能|界面|入口|按钮|菜单|设置|导出|导入|分享|同步|协作|权限)/,
  /(价格|收费|涨价|降价|免费|付费)/,
  /[A-Za-z][A-Za-z0-9+#._-]{2,}/, // 产品名/函数名/命令名
];

function isBoilerplate(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (t.length < 8) return true;
  const hasSubject = /[A-Za-z]{2,}|[\u4e00-\u9fa5]{2,}/.test(t);
  if (BOILERPLATE.some((re) => re.test(t)) && !/\d/.test(t) && t.length < 30) return true;
  return !hasSubject;
}

const CONCRETE_RULES = [
  /(?:最多|至少|上限|下限|额度|配额|不限|无限)[^。！？]{0,28}(?:\d|不限|无限|文件|区块|块|访客)|(?:\d+(?:\.\d+)?\s*(?:MB|GB|美元|元|个文件|块|天)|[一二三四五六七八九十\d]+个参数)/i,
  /(?:参数|版本历史|组件库|共享库|菜单|按钮|权限|访问|导出|安装|同步|数据库)[^。！？]{0,50}(?:保留|只|不能|可用|支持|格式|看见|能看到|路径|默认|精确|近似|返回|\d)/i,
  /(?:默认|不支持|仅支持|只能|不限|无限)[^。！？]{0,28}(?:版本|平台|使用|网页|客户端|区块|块|查|格式|\d|Windows|Linux)/i,
  /(?:VLOOKUP|XLOOKUP|INDEX\+\s*MATCH)[^。！？]{0,45}(?:参数|查找|精确匹配|近似匹配|#N\/A|指定列号)/i,
  /(?:版本|套餐|平台|订阅版)[^。！？]{0,32}(?:可以|能|不能|不支持)(?:直接)?(?:用|使用|运行)\s*[\p{L}\d]{2,}/iu,
  /(?:被[^。！？]{0,20}收购|取消[^。！？]{0,20}限制|停止支持|下架|已弃用|市场份额)/,
  /(?:可以|支持)[^。！？]{0,20}(?:用表格|用浏览器|在浏览器|切换[^。！？]{0,8}视图)|(?:Windows|Linux|Mac|安卓|iOS)[^。！？]{0,25}(?:桌面版|网页版|客户端)/i,
  /(?:变慢|慢)[^。！？]{0,45}(?:整列引用|查找区域)|(?:发布|共享)[^。！？]{0,18}(?:组件库|共享库)|(?:组件库|共享库)[^。！？]{0,24}(?:发布|共享|免费版)/,
  /(?:默认|必须|需要|点击|选择)[^。！？]{0,24}(?:命令|菜单|安装目录|环境变量|设置项)|(?:价格|费用)[^。！？]{0,24}(?:每月|每年|年付|月付)/,
  /访客[^。！？]{0,25}(?:能看到|可见|权限)|(?:页面|文件|成员)数量[^。！？]{0,9}(?:不限|限制|上限)|只有笔记本和标签/,
  /(?:不填|省略|留空)[^。！？]{0,16}(?:默认|返回)|(?:否则|反之)[^。！？]{0,16}(?:返回|报错|无效|\d)|(?:支持|导出)[^。！？]{0,35}(?:PNG|JPG|SVG|PDF|Markdown|HTML)|(?:导出|支持)[^。！？]{0,20}\d+x/i,
  /(?:发布于|自[^。！？]{0,16}起生效|自[^。！？]{0,16}起施行|实施日期|适用范围|申报期限)[^。！？]{0,24}(?:\d|限于|仅限|不得|须|要求)/,
  /(?:可以|能够|支持|允许|禁止|不得)[^。！？]{0,22}(?:私有仓库|公开仓库|创建账号|多继承|多个基类|模式匹配|离线使用)|(?:新增|引入|支持)[^。！？]{0,24}(?:match\s*[/ ]\s*case|结构化模式匹配)/i,
  /^docker(?:[ -]compose)\s+[a-z][a-z-]+(?:\s|$)/i,
  /(?:个人版|基础版|免费账户|学生版|基础功能)\s*(?:免费|收费|免注册)[。！]?$/,
  /(?:(?:\d{4}年|\d{4}-\d{1,2}-\d{1,2})[^。！？]{0,32}(?:成立|公布|通过|生效|启用|停产|发射|签署)|(?:平均|直径|面积|人口|产量|海拔|距离|温度|面积)[^。！？]{0,12}\d)/,
  /(?:太阳系|全国|全球|该国|该地区)[^。！？]{0,22}(?:最大|最小|首个|最高|最低)[^。！？]{0,12}(?:行星|城市|山峰|湖泊|面积|人口)/,
];
function isConcreteClaim(text) {
  const t = String(text || '').trim();
  return CONCRETE_RULES.some((pattern) => pattern.test(t));
}

function isFillerClaim(text) {
  const t = String(text || '').trim();
  if (!t || /[？?]\s*$/.test(t)) return true;
  if (/^(?:(?:本文|本篇|这篇(?:文章|教程|回答)?|本教程|本指南|下面|接下来|上文|下文|下图)[^。！？]{0,10}(?:旨在|主要讲|会讲|将介绍|会介绍|总结了|我会|展示了|详见|如图)|(?:全文|前言|目录|相关阅读|参考资料)\s*[：:]|(?:感谢|欢迎)(?:阅读|观看|关注|来看)|(?:这里|下面|以下)(?:是|列出|整理了)[^。！？]{0,30}(?:示例|举例|参考|目录|命令清单))/.test(t)) return true;
  if (/^(?:#\s+|(?:graph|flowchart)\s+(?:TD|TB|LR|RL|BT)\b|(?:sequenceDiagram|classDiagram|erDiagram|end\s+subgraph)\b|[A-Za-z_][\w-]*\s*\[[^\]]+\]\s*(?:-->|---)|[A-Z][A-Z0-9_]{2,}\s*=\s*\S|https?:\/\/\S+$)/i.test(t)) return true;
  const personalOnly = /^(?:我|我们|本人|笔者)(?:去年|今年|上周|这几天|当时|最近|曾经|之前)?(?:在自己的|用自己的|用了|试了|买了|花了|装了)[^。！？]{0,75}[。！]?$/;
  if (personalOnly.test(t) && !/[，；][^，；]*(?:限制|每月|只允许|最多|上限|支持|默认|必须|会自动|不支持)/.test(t)) return true;
  if (/^(?:我(?:这次用的是|拿[^，。]{0,24}素材|看到[^，。]{0,18}就拿|打开[^，。]{0,18}却没看到)|(?:写这篇时|补测时|补测里|这次测试)[^，。]{0,17}(?:成功|用了|补了|放进|读回)|(?:分享|贴出|放几张)[^，。]{0,20}(?:聊天截图|测试截图))/.test(t)) return true;
  const storyOnly = [
    /^(?:但|后来|接着|然后|此前|之前)?(?:我|我们|笔者)(?:希望|遇到|让(?:它|他|她)|打开[^，。]{0,24}(?:却|没看)|看了[^，。]{0,15}之后|看到[^，。]{0,22}就拿)/,
    /^(?:后来又试了|补测(?:时|里|的)|这次(?:实测|测试)|写这篇时|我这次用的)|(?:也|又|还)?专门试了[。！]?$/,
    /^(?:同一时间码[^。]{0,28}(?:前后画面|实际效果)|也确认了实际效果有变化|调色这里碰到了一个[^。]{0,14}问题)[。！]?$/,
    /^(?:也|还)?(?:做了|放了|贴了|录了)(?:一[个段张篇份])?[^。]{0,12}(?:宣传视频|聊天截图|测试截图)|^(?:[^，。！]{2,20})官方(?:也|还)?(?:做了|录了|放了)(?:一?[个段])?宣传视频/,
    /^(?:在\s*\d+\s*fps[^。]{0,55}|把(?:这个|一个|片段)[^。]{0,55})(?:读回的时长|速度会一档一档地跳)/i,
  ];
  if (storyOnly.some((re) => re.test(t))) return true;
  const salesTalk = /(?:大大提升|显著提升|极大提高|轻松实现|全面提升|最好用|非常方便|最省心|功能强大|适用于各种场景|让你的工作更轻松)/;
  if (salesTalk.test(t) && !/(?:\d|默认|必须|只允许|上限|仅支持|不支持|兼容|能导出)/.test(t)) return true;
  if (/(?:同步很稳|体验很流畅|运行很快|感觉很稳定)[^。！？]{0,30}(?:我一直|我的|我的体验|个人感觉)/.test(t)) return true;
  const topicLabel = /^(?:(?:第[一二三四五六七八九十\d]+(?:个|项|点)?|首先|其次|最后)(?:是|讲|说)|(?:不过|另外|这里|下面)?有[一二三四五六七八九十\d两]+(?:个|点|件)(?:要注意|问题|方面))[^，；：:。！？]{0,12}[。！]?$/;
  if (topicLabel.test(t) && !isConcreteClaim(t)) return true;
  if (/^(?:我|我们|本人)(?:花了|花过|试了|用过)[^。！？]{0,55}(?:学习|觉得|感到|对我来说)/.test(t)
    && !isConcreteClaim(t)) return true;
  if (/^(?:我|我们|本人|笔者)(?:用|试|做|在|替换|经历|分享|已经|当时|曾经)[^。！？]{0,55}(?:说几个|替代[^。！？]{0,14}已经|学习经历|亲身经历|做了.{0,6}年|试了一下)/.test(t)) return true;
  if (isConcreteClaim(t)) return false;
  return isBoilerplate(t) || PURE_OPINION.test(t) || PURE_EXPERIENCE.test(t)
    || /^(?:先说|接下来|下面|总的来说|总之|很多新手问|这一点是|这一点和|这里只|这一节|欢迎|据说以后)/
      .test(t)
    || /(?:点赞|收藏|关注我|评论区|个人体验|经常卡|特别好用)/.test(t);
}

function canAskForClassification(text) {
  const t = String(text || '').trim();
  if (isFillerClaim(t)) return false;
  if (checkable(t).checkable || isConcreteClaim(t)) return true;
  return t.length >= 10 && /(?:发行|建立|执掌|发布|创立|签订|出台|引入|来自|位于|撤销|修订|规定|承认|发现|可以|允许|属于|包含|是)/.test(t)
    && /[\p{L}]{2,}/u.test(t);
}

/**
 * 这句话值不值得去核。
 * checkable=false 时按上下文解读渲染，不进核验链路。
 */
function checkable(text) {
  const t = String(text || '').trim();
  if (isBoilerplate(t)) return { checkable: false, reason: 'boilerplate' };
  // 观点句即使提到产品名也不核："我觉得这个功能不好用"没有可对照的世界状态。
  // 唯一的例外是句子里有具体数字/额度——那时它其实在陈述一个事实。
  const hasNumber = /\d+(?:\.\d+)?\s*(?:美元|元|MB|GB|TB|条|次|天|个月|年|%|小时|分钟)/.test(t);
  if (PURE_OPINION.test(t) && !hasNumber) {
    return { checkable: false, reason: 'opinion' };
  }
  if (PURE_EXPERIENCE.test(t) && !/\d/.test(t)) {
    return { checkable: false, reason: 'experience' };
  }
  // 第一人称自述且没有外部数字/额度时一律不核：
  // "我们把自己的项目命名为 Super-agent"是作者讲自己的事，
  // 送去检索只会捞到同名但无关的项目，结论必然是"未核实"。
  const selfNarrated = /^(我|我们|本人)(把|的|们|在|用|试|做|给|将|这|那)/.test(t)
    && !hasNumber;
  if (selfNarrated) return { checkable: false, reason: 'self_narrative' };
  const hits = CHECKABLE.filter((re) => re.test(t)).length;
  if (hits >= 1 && t.length >= 10) return { checkable: true, reason: 'factual', hits };
  return { checkable: false, reason: 'no_fact' };
}

const NL = String.fromCharCode(10);
// 价格/额度的原子：$10、¥99、10 USD、3 seats、5MB
const PRICE_ATOM = /([$\u00a5\u20ac]\s?\d|\d+\s?(?:USD|GB|MB|TB|seat|seats|block|blocks|member|members|user|users|GB|TB))/gi;
const PIPE = /[|\u00b7\u2022]/g;
const SENT_END = /([\u3002\uff01\uff1f\uff1b.!?;])/g;

/**
 * 把信息密集页面切成 60~maxLen 字的小块，优先在价格/额度和句子边界断开。
 * 返回的块保留了原顺序，后续按关键词打分即可命中带数字的片段。
 */
function splitInfoBlocks(src, maxLen = 260) {
  const text = String(src || '');
  const spaced = text
    .replace(PIPE, NL)
    .replace(PRICE_ATOM, (m) => NL + m)
    .replace(SENT_END, '$1' + NL);
  const chunks = spaced.split(/[\r\n]+/).map((x) => x.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const merged = [];
  let buf = '';
  for (const c of chunks) {
    if (buf && (buf + ' ' + c).length > maxLen) { merged.push(buf); buf = c; }
    else buf = buf ? buf + ' ' + c : c;
  }
  if (buf) merged.push(buf);
  return merged;
}

module.exports = { checkable, isBoilerplate, isConcreteClaim, isFillerClaim, canAskForClassification, splitInfoBlocks, BOILERPLATE, CHECKABLE };
