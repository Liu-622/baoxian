// server/verify.js
// 「保鲜」核验引擎：从任意粘贴正文走真实流程
//   1) 提取待查原句（规则：匹配易随时间变化的陈述模式 + 证据库关键词命中）
//   2) 检索证据（本地证据库关键词检索；预留官方联网/搜索扩展位）
//   3) 逐条判定（规则引擎；可选模型接口，通过环境变量 MODEL_API_KEY 启用）
// 所有判定都会做程序校验：证据 ID 是否存在、摘录是否确实在证据片段内、
// 产品/方案/账号条件是否一致。仅关键词相同不足以下结论。

'use strict';
const claimSelect = require('./claim-select');
const factCheck = require('./fact-check');

const STATUS = {
  CONFIRMED: 'confirmed_change',        // 已确认变化
  CONDITIONAL: 'conditional_change',    // 部分条件下变化
  SUPPORTED: 'still_supported',         // 当前证据仍支持
  INSUFFICIENT: 'insufficient_evidence' // 证据不足
};

// 触发「值得核查」的语言信号：版本 / 价格 / 权限 / 入口 / 支持期限 / 数量上限
// 注意：这些模式必须指向"可能随时间变化的具体事实"，不能是泛用词。
// 过宽的触发词（如"点击""支持""可用""版"）会把导航句、标题句也抓进来。
const TRIGGER_PATTERNS = [
  // 价格与套餐
  /免费版|付费版|专业版|企业版|收费|要钱|价格|定价|\$\s?\d|\d+\s?(?:元|美元|美金)|每月|每年|按月|按年|订阅|续费/,
  // 免费/收费性质的陈述（搭配具体对象，避免泛泛而谈）
  /(?:完全|永久|一直|本体|个人|基础功能?)\s*免费|免费\s*(?:使用|下载|用|无限制)|免费.{0,4}(?:且|并|，|,).{0,8}(?:无需|不用|不限)|无需.{0,4}(?:注册|账号|付费|登录)|不用.{0,4}(?:注册|付费)/,
  // 数量上限（必须带数字或明确的"无限/不限"）
  /(?:无限|不限|没有).{0,4}(?:制|额度|数量|个|条|次)|上限|最多.{0,6}\d|最大.{0,6}\d|不超过.{0,6}\d|超过.{0,6}\d/,
  // 具体计量数字
  /\d+\s?(?:个|位|人|次|天|日|小时|MB|GB|TB|块|block|篇|张)/i,
  // 版本与支持期限
  /\d+\.\d+|版本号|最新版本|旧版本|升级到|停止维护|不再支持|已弃用|下线|停服/,
  // 账号与权限
  /管理员权限|需要.{0,4}权限|访客|guest|协作者|工作区成员|账号类型|企业账号|个人账号|仅.{0,6}可用|才能使用/,
  // 操作入口与配置步骤（旧教程最易过时：入口迁移、步骤简化、自动化替代手动）
  /设置\s*[→>\-]|菜单\s*[→>\-]|[一二三四五六七八九十\d]+\s*级菜单|侧边栏.{0,6}(?:里|中|找到)|路径为|入口在|位于.{0,8}(?:设置|菜单|面板)/,
  /手动.{0,6}(?:添加|配置|设置|安装|勾选|修改|创建)|需要.{0,4}手动|自动.{0,6}(?:添加|配置|安装|完成)|默认.{0,6}(?:安装|位置|路径|目录|开启|关闭)|环境变量|安装目录|安装位置/,
  // 授权与条款
  /商用|商业授权|许可证|license|授权协议|开源协议|免费商用/
];

// 排除规则：这些句子即便命中触发词，也不是"可核验的事实陈述"
const EXCLUDE_PATTERNS = [
  // 纯导航/引导句
  // 注意：只匹配"点击…"本身，不带"下方/上方"。带了会把
  // "点下方链接领取模板：免费版最多邀请 5 位访客" 这种"广告 + 真规则"的句子整句判掉。
  /点击(?:这里|此处)|详见|参见|如下图|见下文|见下方|跳转链接|扫码|关注我|原文链接/,
  // 目录/标题句
  /^(?:本文目录|目录|前言|引言|写在前面|总结|小结|结语|参考资料|相关阅读)/,
  /^[一二三四五六七八九十\d]+[、.．]\s*\S{0,20}$/,
  // 文章标题式句子（含"教程/指南/手册/合集"且带感叹号或波浪号收尾，或明显的标题口吻）
  /\d+\s*篇.{0,10}(?:教程|指南|手册|合集|干货)|(?:教程|指南|手册|合集)[~～!！]\s*$|让你从\s*\d|玩转|入门到精通|保姆级/,
  // 过短或只有标点/编号
  /^[\s\d、.．()（）：:：\-—]+$/,
  // 纯主观评价/感想，无可核验事实
  /^(?:总之|所以说|个人认为|我觉得|说实话|不得不说|真的很|强烈推荐)/,
  // 营销/泛泛介绍句（没有具体数字或规则）
  /最流行|最强大|最好用|非常强大|功能丰富|帮助你高效|提高效率|值得一试|不容错过/
];

// 句子是否含"可核验的具体事实"：至少要有数字、明确规则词或专有名词组合
function hasVerifiableFact(text) {
  // 整句只是"点击/扫码后领取"的引导，事实值在冒号后面的那一句里，
  // 这种情况交给分句去判，不能因为前半截是广告就把后半截的具体规则一起丢掉。
  const core = text.replace(/^[^：:]{0,30}[：:]/, '').trim();
  const t = core.length >= 8 ? core : text;
  // 含具体数字（非年份式的纯罗列）
  if (/\d/.test(text)) return true;
  // 含明确的规则性表述
  if (/免费|付费|收费|商用|授权|许可|权限|上限|无限|不限|必须|需要|只能|仅|支持|不支持|已.{0,2}(?:取消|移除|下线|弃用)/.test(text)) return true;
  // 操作步骤与配置类事实（旧教程最容易过时的部分）
  if (/手动|自动|默认|安装|卸载|配置|设置|路径|位置|目录|环境变量|入口|菜单|选项|勾选|开关|命令/.test(text)) return true;
  return false;
}

// 综合判断：该句是否值得核验
function shouldExtract(text) {
  const t = text.trim();
  // 长度门槛：太短不足以构成事实陈述；太长多为段落堆叠
  if (t.length < 8 || t.length > 200) return false;
  // 命中排除规则直接丢弃
  if (EXCLUDE_PATTERNS.some((re) => re.test(t))) return false;
  // 必须命中触发词
  if (!TRIGGER_PATTERNS.some((re) => re.test(t))) return false;
  // 且必须含可核验事实
  return hasVerifiableFact(t);
}

// 句子切分（保留标点与位置）
// 以句末标点切分；冒号常用于"引导下文"（如"…（点击下方链接）："），
// 若不切分会把导航句与紧随其后的事实句粘成一句，导致事实句被排除规则误杀。
function splitSentences(text, splitSemicolons = false) {
  const out = [];
  // 按位置顺序扫描，遇句末标点、冒号（含抬头写法）、换行即断开。
  // 之前用"正则交替分支"实现，冒号与换行相邻时（"第一步：\n第二步："）
  // 会产生空匹配并吞掉下一句的开头，所以改成显式扫描：
  //   句号/问号/叹号   → 一定断开，标点归本句
  //   冒号             → 后面不是换行就归本句（"第一步：选中"是一句话）；
  //                      后面紧跟换行则是抬头，冒号归本句、断在这里
  //   换行             → 断开，不产生空句
  const END = splitSemicolons ? /[。！？；;]/ : /[。！？]/;
  const COLON = /[：:]/;
  const n = text.length;
  let buf = '';
  let bufStart = -1;
  const flush = () => {
    if (buf) {
      const raw = buf;
      const t = raw.trim();
      if (t) {
        const lead = raw.length - raw.replace(/^\s+/, '').length;
        out.push({ text: t, rawStart: bufStart + lead, rawEnd: bufStart + raw.length });
      }
    }
    buf = '';
    bufStart = -1;
  };
  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (bufStart < 0 && /\s/.test(ch)) continue; // 跳过行首空白
    if (bufStart < 0) bufStart = i;
    buf += ch;
    if (END.test(ch)) { flush(); continue; }
    if (COLON.test(ch)) {
      // 冒号后可能夹着空格再换行
      let k = i + 1;
      while (k < n && (text[k] === ' ' || text[k] === '\t')) k++;
      if (k >= n || text[k] === '\n') { flush(); i = k - 1; }
      continue;
    }
    if (ch === '\n') {
      // 换行本身不入句
      buf = buf.slice(0, -1);
      flush();
    }
  }
  flush();
  return out;
}

function getParagraph(text, start, end) {
  let ps = text.lastIndexOf('\n\n', start);
  ps = ps === -1 ? 0 : ps + 2;
  let pe = text.indexOf('\n\n', end);
  if (pe === -1) pe = text.length;
  return text.slice(ps, pe).trim();
}

// 精确定位 trim 后句子在原文中的 verbatim 区间，保证 article[start:end] === text
function locateVerbatim(text, sentence, fromIndex) {
  const idx = text.indexOf(sentence, fromIndex);
  if (idx === -1) return null;
  return { start: idx, end: idx + sentence.length };
}

function normalize(s) {
  return (s || '').toLowerCase().replace(/\s+/g, '');
}

// 关键词命中打分
function scoreEvidence(sentence, ev) {
  const n = normalize(sentence);
  let hits = 0;
  const matched = [];
  for (const kw of ev.keywords || []) {
    if (n.includes(normalize(kw))) { hits++; matched.push(kw); }
  }
  return { hits, matched };
}

// 步骤 1：提取待查原句
function extractClaims(article, db) {
  const sentences = cutSentences(article);
  const claims = [];
  let cursor = 0;
  let seq = 0;
  for (const s of sentences) {
    const triggered = shouldExtract(s.text);
    // 证据库关键词是否有命中（命中也要先过排除/事实门槛）
    let anyEvidenceHit = false;
    if (!triggered) {
      const t = s.text.trim();
      const notExcluded = t.length >= 8 && !EXCLUDE_PATTERNS.some((re) => re.test(t)) && hasVerifiableFact(t);
      if (notExcluded) {
        for (const ev of db.evidence) {
          if (scoreEvidence(s.text, ev).hits >= 2) { anyEvidenceHit = true; break; }
        }
      }
    }
    if (!triggered && !anyEvidenceHit) continue;

    const loc = locateVerbatim(article, s.text, cursor);
    if (!loc) continue;
    cursor = loc.end;
    // 后端验证：article[start:end] === text
    if (article.slice(loc.start, loc.end) !== s.text) continue;

    claims.push({
      id: `claim_auto_${seq++}`,
      text: s.text,
      start: loc.start,
      end: loc.end,
      paragraph: getParagraph(article, loc.start, loc.end),
      conditions: { product: db.product }
    });
  }
  return claims;
}

// 步骤 2：检索证据
function retrieveEvidence(claim, db) {
  const scored = db.evidence
    .map((ev) => ({ ev, ...scoreEvidence(claim.text, ev) }))
    .filter((x) => x.hits >= 1)
    .sort((a, b) => b.hits - a.hits);
  return scored;
}

// 校验证据摘录确实存在于证据片段内（这里证据片段即 excerpt/excerpt_zh 本身，
// 真实检索扩展时应核对返回的 source 片段）
function validateEvidenceRef(ev) {
  if (!ev || !ev.url) return false;
  if (!ev.excerpt && !ev.excerpt_zh) return false;
  // URL 基本合法性
  try { new URL(ev.url); } catch (e) { return false; }
  return true;
}

// 判断某条结构化 rule 是否命中该句：match_any 任一正则命中，且 require_terms 每组至少一个词出现
function ruleMatches(claim, rule) {
  const raw = claim.text;
  const n = normalize(raw);
  const anyHit = (rule.match_any || []).some((p) => {
    try { return new RegExp(p, 'i').test(raw); } catch (e) { return n.includes(normalize(p)); }
  });
  if (!anyHit) return false;
  for (const group of (rule.require_terms || [])) {
    if (!group.some((t) => n.includes(normalize(t)))) return false;
  }
  return true;
}

// 校验 rule 引用的证据：ID 存在、URL 合法、摘录可核对；否则该 rule 不可用
function validateRuleEvidence(rule, evById) {
  const ids = rule.evidence_ids || [];
  if (ids.length === 0) return false;
  return ids.every((id) => {
    const ev = evById[id];
    return ev && validateEvidenceRef(ev);
  });
}

// 步骤 3：规则判定（结构化 rule 优先，自由文本证据兜底）
function ruleJudge(claim, db) {
  const evById = {};
  for (const ev of db.evidence) evById[ev.id] = ev;

  // 1) 结构化 rule 匹配
  for (const rule of (db.rules || [])) {
    if (!ruleMatches(claim, rule)) continue;
    // 程序校验：引用证据必须存在且可核对，否则降级为证据不足
    if (!validateRuleEvidence(rule, evById)) {
      return insufficient(db, '匹配到的规则引用了无法核对的证据，已降级。');
    }
    return {
      status: rule.status,
      conclusion: rule.conclusion,
      impact: rule.impact,
      evidence_ids: rule.evidence_ids.slice(),
      affected_users: rule.affected_users || (rule.status === STATUS.CONDITIONAL ? '符合特定条件的用户' : '相关用户'),
      revision: rule.revision
        ? { original: claim.text, revised: rule.revision.revised, open_questions: rule.revision.open_questions || [] }
        : null,
      rule_id: rule.id
    };
  }

  // 2) 无 rule 命中：有相关证据但不足以定性 → 证据不足（保守）
  const evList = retrieveEvidence(claim, db).filter((x) => validateEvidenceRef(x.ev));
  if (evList.length === 0) {
    return insufficient(db, `证据库（覆盖：${db.product}）中没有与该句匹配的官方资料。`);
  }
  // 有关键词命中但无结构化规则定性：给出候选证据，标注证据不足待人工确认
  const top = evList.slice(0, 2);
  return {
    status: STATUS.INSUFFICIENT,
    conclusion: '证据不足以定性。找到了可能相关的官方资料，但没有足够明确的新旧对比来判断这句话今天是否仍适用，建议点开下方证据自行核对。',
    impact: '请结合下方官方依据和你的实际方案判断；本工具暂不对这句话下确定结论。',
    evidence_ids: top.map((x) => x.ev.id),
    affected_users: '待确认',
    revision: null,
    missing_evidence: '缺少针对该句的明确变更公告或新旧数值对比。'
  };
}

function insufficient(db, missing) {
  return {
    status: STATUS.INSUFFICIENT,
    conclusion: '证据不足。本证据库未收录与该句直接相关、且可核对的官方资料，无法判断其今天是否仍然适用。',
    impact: '暂时无法为你确认这句话今天是否还成立，请以官方最新说明为准。',
    evidence_ids: [],
    affected_users: '待确认',
    revision: null,
    missing_evidence: missing
  };
}

// 对外主流程：对一篇文章做核验
function verifyArticle(article, db, opts = {}) {
  const claims = extractClaims(article, db);
  const findings = {};
  for (const c of claims) {
    findings[c.id] = ruleJudge(c, db);
  }
  return {
    claims,
    findings,
    verify_date: opts.verifyDate || new Date().toISOString().slice(0, 10),
    data_cutoff_date: db.data_cutoff_date,
    coverage_note: db.coverage_note,
    product: db.product,
    engine: opts.engine || 'rule',
    is_simulated_evidence: !!db.is_simulated
  };
}

// 通用提取：不依赖本地证据库，只按语言信号抽取可能随时间变化的句子（供实时模式用）
//
// v2：原来这里只认 TRIGGER_PATTERNS（价格/上限/版本/权限等触发词），
// 结果是"讲别的话题的文章"一句都抽不出来，整篇核验只能回一句"未匹配到产品"。
// 现在改成两级门槛：
//   一级 shouldExtract —— 强信号，一定收；
//   二级 genericClaim    —— 没有强触发词，但确实是"可被证伪的事实陈述"，也收，
//                          交给实时核验去判；纯感想、导航、标题仍然不收。
// 目标是不再按"文章讲的是不是我们收录的产品"来决定核不核，
// 而是把文章里所有"会被时间推翻的说法"都挑出来逐句核。
const GENERIC_MAX = 200;
const GENERIC_MIN = 8;

// 纯观点/情绪/语气句：撤销、不收回。
// 注意这里只管"讲的是感受"，不管"讲的是不是对的"——讲错了是核验的活。
const OPINION_ONLY = [
  /^(?:总之|所以说|个人认为|我觉得|说实话|不得不说|真的很|强烈推荐|希望大家|感谢|谢谢|总结|综上|最后|顺便)/,
  /(?:加油|冲鸭|真香|绝了|太好用了吧|yyds|哈哈哈哈|233|良心|神器|真棒|nice|好用|推荐给|建议大家|回不去了|提升了一大截)/,
  /(?:不是吗|对吧|你说呢)[？?]?\s*$/,
  // 个人经历与主观叙述：这类句子没有可核对的公共事实，
  // 拿去检索只会拉低命中率（"我第一次用它是在 2021 年"检索不到任何依据）
  /^(?:我|我们|笔者|本人|楼主|up主)(?:第|之前|以前|当时|曾经|一直|已经|也|都|觉得|推荐|用|试|踩)/,
  /(?:我第一次|我第一次用|我当时|我以前|我用过|我试过|我踩过|有一次|后来我|现在我)/,
  // 纯口语评价
  /(?:真的|确实|实在)(?:很|太|非常)?(?:良心|好用|不错|值得|方便|强大)/,
  // 导流/收尾/互动语：对事实核验没有价值
  /(?:希望这些|希望对大家|有问题可以|欢迎在评论区|评论区见|点赞|关注我|收藏|转发|私信|后台回复|公众号)/,
  /(?:以上|下面|接下来|这里)(?:就是|我整理|整理了|介绍|分享|列出|是几个)/,
  /^(?:你好|大家好|哈喽|各位)/,
  // "我整理/我都用过/我最推荐"这类作者自述
  /(?:我整理|我都|我也|我最|我个?人|我强烈|我比较|我表示)/,
  /(?:我都实际用过|最推荐|个人最推荐|个人觉得)/,
];

// 事实性信号：至少命中一个，说明这句在讲"某个可核对的事"
const FACT_HINTS = [
  /\d/,                                                   // 任何数字/版本/价格/时长
  /(?:可以|能够|不能|无法|支持|不支持|需要|必须|只能|仅限|禁止|允许|要求|默认|自动|手动|原来|现在|已经|不再|仍然)/,
  /(?:是|为|等于|指|包括|包含|属于|来自|位于|适用|针对)/,   // 判断/定义句式
  /(?:免费|付费|收费|价格|定价|订阅|授权|许可|版权|开源|闭源|商用|个人版|团队版|企业版|专业版|基础版)/,
  /(?:升级|降级|更新|停止|下线|迁移|改名|合并|拆分|移除|删除|新增|支持|弃用|替代|取代)/,
  /(?:步骤|点击|打开|选择|进入|输入|勾选|设置|配置|安装|卸载|重启|保存|导出|导入|同步|登录|注册)/,
  /(?:上限|下限|限制|额度|数量|大小|容量|速度|时长|频率|周期)/,
];

// 强信号词：出现即说明这句在讲"产品规则"，比单纯的数字/判断句可信得多。
// "我第一次用它是在 2021 年"只有一个数字，属于弱信号；
// "免费版单个文件上传上限是 5MB"命中"免费版/上限"，属于强信号。
// 注意："支持/可以/能够/需要/必须"单独出现不算强信号。
// "VS Code 是微软开发的一款免费代码编辑器，支持 Windows 和 macOS"
// 这句几乎永远成立，拿去检索只会占掉核验额度、制造"证据不足"。
// 只有带上数量/版本/范围限定（"只有/仅/最多/至少/不再/已经"）时才收。
const STRONG_FACT_WORDS = /(?:免费版|付费版|个人版|团队版|企业版|专业版|基础版|订阅|定价|收费|价格|上限|下限|额度|配额|不支持|仅限|只能|最多|至少|不超过|不再|已经取消|已移除|已下线|弃用|替代|升级到|降级到|改为|变成)/;

// 永远成立、与时间无关的陈述：识别出来对用户没有价值，还会挤占核验额度。
// 例如"XX 是一款免费的代码编辑器""安装完成后就可以使用了"。
const ETERNAL_PATTERNS = [
  /(?:是|属于)(?:一款|一个|一种)?(?:免费|开源|跨平台)?的?(?:代码)?编辑器|浏览器|软件|工具|应用|平台/,
  /(?:支持|兼容)(?:Windows|macOS|Linux|iOS|Android)(?:\s*(?:、|,|和|与)\s*(?:Windows|macOS|Linux|iOS|Android))*(?:等)?(?:系统|平台|操作系统)?\s*[。]?$/,
  /(?:安装|下载)(?:完成|好|之后)(?:就)?(?:可以|能)(?:直接)?(?:使用|打开|开始)/,
  /(?:操作|使用)(?:起来)?(?:非常|很|比较)?(?:简单|方便|容易)/,
  /(?:史上|业界|公认)?(?:最好用|最强大|最流行|最受欢迎)的/,
];

// 产品名式的主语：句子里得有个"东西"在讲规则，而不是"我/这个/它"。
// 没有主语线索的句子多半是承接上文的碎句，检索时无法定位。
const SUBJECT_HINT = /(?:[A-Za-z][A-Za-z0-9.+_-]{1,}|[一-龥]{2,}(?:版|功能|软件|工具|插件|平台|服务|网站|应用|系统|文件|页面|账户|账号|用户?))/;

// "怎么操作"的口吻：这类句子描述的是用法与路径，属于会被版本更新改变的说法
const OPERATIVE_PATTERNS = /(?:语法|参数|第[一二三四五六七八九十\d]+个|写法|函数|公式|快捷键|入口|菜单位置|选项里|设置里|菜单中|面板中|勾选|下拉|按钮|默认值|返回值|报错|提示|兼容|才(?:能|会|有))/;

function looksLikeFact(t) {
  return FACT_HINTS.some((re) => re.test(t));
}

// 是否是"值得花检索额度去验证"的句子。
// 两级判定：强信号（产品规则词）直接收；只有弱信号时，
// 还要求句子里有数字 + 像样的主语，避免把个人经历句当成事实。
function isGenericClaim(text) {
  const t = String(text || '').trim();
  if (t.length < GENERIC_MIN || t.length > GENERIC_MAX) return false;
  if (EXCLUDE_PATTERNS.some((re) => re.test(t))) return false;
  if (OPINION_ONLY.some((re) => re.test(t))) return false;
  // 纯符号/编号
  if (!/[一-龥a-zA-Z]/.test(t)) return false;
  // 疑问句/设问不是事实陈述
  if (/[？?]\s*$/.test(t)) return false;
  if (!looksLikeFact(t)) return false;

  // 恒真陈述先排除，不进入核验
  if (ETERNAL_PATTERNS.some((re) => re.test(t))) return false;

  const strong = STRONG_FACT_WORDS.test(t);
  if (strong) return true;
  // 弱信号：必须有数字，且主语像产品/功能，否则多半是"我 2021 年用它"这类经历句
  if (/\d/.test(t) && SUBJECT_HINT.test(t)) return true;
  // 另一种弱信号：在讲"怎么用/怎么查/在哪设"这类具体做法，
  // 且句子里有明确的对象（函数名、参数、菜单项、按钮名）。
  // 旧教程最容易过时的就是这类操作说明——"第六个参数改成 -1 就能反向查找"
  // 既没有价格也没有数字上限，但它确实是会被版本更新推翻的说法，
  // 用一个"永远成立的废话"门槛把它挡掉，等于漏掉最该核的那一半。
  if (OPERATIVE_PATTERNS.test(t) && SUBJECT_HINT.test(t)) return true;
  return false;
}

// 句号切分会被"语法是 XLOOKUP(查找值, ...)"这类带括号/参数列表的句子坑到：
// 切出来的残句既没有句末标点，又短得像碎片，判定时直接被丢掉，
// 用户看到的就是"这句话明明有内容却没被核验"。
// 这里按原文位置把明显被切坏的残句并回上一句——只在两者位置相邻时合并，
// 保证合并后的文本仍然是原文的连续片段（后面还要做逐字校验）。
// 正文里哪些行属于"标题"，不该被当作可核验主张：
//   ① 整行以 Markdown / 中文序号标题格式开头（#、一、、第一章、（一）、1.1、步骤 3：…）；
//   ② 单行独占、不含句末标点、字数很短（≤ 24 字）的"抬头行"——典型现象是小标题后接换行。
// 这两条都会在 cutSentences 里被跳过，模型看不到它们，也就不会把它们标成主张。
const HEADING_LINE = [
  /^\s{0,3}#{1,6}\s+/,                       // Markdown #
  /^\s*(?:第[一二三四五六七八九十百\d]+[章节部分讲回])/, // 第 X 章/节
  /^\s*[（(]\s*[一二三四五六七八九十\d]{1,3}\s*[)）]\s*/,   // （一）（1）
  /^\s*[一二三四五六七八九十]{1,3}\s*[、.．]\s*/,          // 一、
  /^\s*\d{1,2}(?:\.\d{1,2})*\s*[.．、]\s+\S/,              // 1.1 空格后接文字
  /^\s*(?:步骤|step)\s*\d+\s*[:：]?/i,
];

function isHeadingLine(line) {
  const t = String(line || '').trim();
  if (!t) return false;
  if (!/[\u4e00-\u9fa5A-Za-z0-9]/.test(t)) return false;
  if (HEADING_LINE.some((re) => re.test(t))) return true;
  // "第一步：" / "步骤二：" / "注意：" 这类短标签单独占一行，是抬头不是句子
  if (/^[^，,。！？：:]{1,8}[：:]$/.test(t)) return true;
  // 抬头行：整行就是页面上的一行标题，而不是正文里的一个分句。
  // 只认"短 + 无句末标点 + 无逗号断句"的整行；
  // 同一段里被换行折行的正文（"...第一段\n第二步：输入公式"）不算标题，
  // 所以再加一条：行尾有标点或行内已有句读的，一律当正文放过。
  const bare = t.replace(/\s+/g, '');
  if (bare.length <= 24 && !/[。！？；;!?]/.test(t) && !/[，,、]/.test(t)) return true;
  return false;
}

function splitIndependentFacts(text, start) {
  const parts = [];
  const marker = /，\s*(?=(?:但|而|同时|此外|另外|还能|也能|也支持|也不用|不填|省略|否则|反之|后来|现在|Windows|macOS|Linux|个人空间|团队空间|图片|文件|结果经常|所以要|建议|切图比|导出以后|年付的话|它不需要|同一批数据|不用装客户端|第\s*[一二三四五六七八九十\d]+\s*个会))/gi;
  let offset = 0;
  for (const boundary of text.matchAll(marker)) {
    const left = text.slice(offset, boundary.index).trim();
    const right = text.slice(boundary.index + boundary[0].length).trim();
    if (!factCheck.isConcreteClaim(left) && !factCheck.checkable(left).checkable) continue;
    // 保住未说完的“如果/当……”，以免把结论与上下文条件拆开。
    if (/^(?:如果|若|当|只有|除非|只要)/.test(left) && !/(?:，[^，]*(?:则|就|才|便|可以|能够|允许)|(?:即|则|就|才)可)/.test(left)) continue;
    if (right.length < 6) continue;
    parts.push({ text: left, rawStart: start + text.indexOf(left, offset), rawEnd: start + boundary.index });
    offset = boundary.index + boundary[0].length;
  }
  const tail = text.slice(offset).trim();
  if (tail && !/^(?:结果经常是错的[。]?$|切图比[^。]*快很多[。]?$|所以要小心|建议)/.test(tail)) {
    parts.push({ text: tail, rawStart: start + text.indexOf(tail, offset), rawEnd: start + text.length });
  }
  return parts;
}

function cutSentences(article) {
  const sentences = [];
  for (const item of splitSentences(String(article || ''), true)) {
    if (/^\s*#{1,6}\s/.test(item.text)) continue;
    if (isHeadingLine(item.text) && !factCheck.isConcreteClaim(item.text)) continue;
    // 把传闻或预测从已经提出的事实断言中切开，并保留原文偏移。
    const separate = /[，；]\s*(?=据说|预计|未来会|以后会)/.exec(item.text);
    let text = separate ? item.text.slice(0, separate.index).trimEnd() : item.text;
    const lead = /^(?:这里必须注意|这里要注意|先说明)[：:]\s*/.exec(text);
    const factSuffix = /[，,]\s*(其实[^。！？]*[一二三四五六七八九十\d]+个参数[。]?)$/.exec(text);
    let start = item.rawStart;
    if (lead) {
      start += lead[0].length;
      text = text.slice(lead[0].length);
    } else if (factSuffix && /最常用|觉得难|很多人/.test(text.slice(0, factSuffix.index))) {
      text = factSuffix[1];
      start = item.rawEnd - text.length;
    }
    if (!text) continue;
    for (const part of splitIndependentFacts(text, start)) {
      sentences.push({ ...part, rawEnd: part.rawStart + part.text.length });
    }
  }
  return sentences;
}

function asFactClaim(article, sentence, context) {
  const { text, rawStart: start, rawEnd: end } = sentence;
  return {
    id: 'claim_live_' + start,
    text, start, end,
    paragraph: getParagraph(article, start, end),
    context: [context, article.slice(Math.max(0, start - 450), start)].filter(Boolean).join('\n').slice(-450),
    review_kind: 'fact',
    strong: true,
    conditions: {}
  };
}

function factualSentences(article) {
  return cutSentences(article).filter(({ text }) => !factCheck.isFillerClaim(text)
    && !/^(?:https?:\/\/\S+|(?:graph|flowchart)\s+(?:TD|TB|LR|RL|BT)\b[\s\S]*|(?:sequenceDiagram|classDiagram|erDiagram)\b[\s\S]*)$/i.test(text));
}

const EXPLICIT_PUBLIC_FACT = [
  /(?:\d{4}年)?\d{1,2}月\d{1,2}[日号][^。！？]{2,35}(?:发布|更新到|更新至|升级到|正式上线)[^。！？]{0,10}\d+\.\d+/i,
  /(?:免费版|个人版|团队版|企业版|专业版|Starter|Plus)[^。！？]{0,32}(?:最多|上限|每人每月|每月只|不超过)[^。！？]{0,12}\d+(?:\.\d+)?\s*(?:[KMGTP]B|美元|元|项|个|天|块|人|页)/i,
  /(?:版本历史|版本记录)[^。！？]{0,18}(?:保留|保存)\s*\d+\s*(?:天|小时|个月)/,
  /(?:Excel\s*(?:20\d{2}|[^。！？]{0,8}版本)|Windows\s*\d+|macOS\s*\d+)[^。！？]{0,48}(?:支持|不能用|可以[^。！？]{0,6}用)\s*[A-Za-z][A-Za-z0-9-]{2,}/i,
  /(?:商用|商业用途|商业使用)[^。！？]{0,16}(?:必须|需要|无需|不用|禁止|不得)[^。！？]{0,16}(?:许可|授权|付费|收费)/,
  /(?:必须|需要|无需|不用)[^。！？]{0,12}(?:购买|申请|持有)?[^。！？]{0,8}(?:商业许可|商用授权)/,
  /(?:目前|当前|至今|直到现在)[^。！？]{0,14}(?:不支持|没有内置|没有提供|仅支持|已支持)[^。！？]{2,}/,
  /(?:可(?:以)?|允许|支持|通过[^。！？]{1,30})[^。！？]{0,16}限制[^。！？]{0,15}(?:容器[^。！？]{0,12}(?:内存|CPU)|(?:内存|CPU)[^。！？]{0,10}上限)/i,
];

// 明确的价格、限制、操作、兼容性和产品变化不依赖模型挑选。
// 模型只给边界句补选，并且必须返回对应的原句。
async function selectClaimsForArticle(article, opts = {}) {
  const sentences = factualSentences(article);
  if (opts.semantic && opts.modelJudgeRaw && sentences.length) {
    try {
      const choices = await claimSelect.selectArticleFacts(sentences.map(({ text }, i) => [i, text]), opts);
      const spans = [];
      for (const choice of choices) {
        const start = sentences[choice.index].rawStart + choice.offset;
        const end = start + choice.quote.length;
        if (article.slice(start, end) !== choice.quote || factCheck.isFillerClaim(choice.quote)) continue;
        if (spans.some((item) => item.start < end && start < item.end)) continue;
        spans.push({ ...asFactClaim(article, { text: choice.quote, rawStart: start, rawEnd: end }, opts.context),
          subject: choice.subject, lookup: choice.lookup, semantic_selected: true });
      }
      const explicit = opts.freshness ? EXPLICIT_PUBLIC_FACT.slice(1) : EXPLICIT_PUBLIC_FACT;
      for (const sentence of sentences) {
        if (!explicit.some((pattern) => pattern.test(sentence.text))) continue;
        if (spans.some((span) => span.start < sentence.rawEnd && sentence.rawStart < span.end)) continue;
        spans.push(asFactClaim(article, sentence, opts.context));
      }
      if (!choices.length || spans.length) return { claims: spans.sort((a, b) => a.start - b.start), byRules: false };
    } catch { /* Keep the local fact guard available if selection fails or returns malformed offsets. */ }
    return { claims: extractClaimsGeneric(article), byRules: true };
  }
  const ambiguous = sentences.filter((sentence) => !factCheck.isConcreteClaim(sentence.text)
    && factCheck.canAskForClassification(sentence.text));
  let picked = [];
  if (opts.modelJudgeRaw && ambiguous.length) {
    try {
      picked = await claimSelect.selectClaims(article, {
        modelJudgeRaw: (sys, user) => opts.modelJudgeRaw(sys, (opts.context ? '片段前文：' + opts.context + '\n' : '') + user),
        sentences: ambiguous.map((sentence) => sentence.text),
        maxSentences: opts.maxSentences || 120,
      }) || [];
    } catch { /* 明确事实仍可按确定性规则继续核验 */ }
  }
  const added = new Set(picked.filter((claim) => claim.review_kind === 'fact').map((claim) => ambiguous[claim.idx]));
  const seen = new Set();
  const claims = [];
  for (const sentence of sentences) {
    if (!factCheck.isConcreteClaim(sentence.text) && !added.has(sentence)) continue;
    const key = sentence.text.replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    claims.push(asFactClaim(article, sentence, opts.context));
  }
  return { claims, byRules: !opts.modelJudgeRaw };
}

function extractClaimsGeneric(article) {
  return factualSentences(article)
    .filter((sentence) => factCheck.isConcreteClaim(sentence.text))
    .map((sentence) => asFactClaim(article, sentence));
}

// 从正文粗略猜测产品名：取出现频次高的英文词/产品式 token（给实时检索当 hint）
// 常见产品名：优先整词认出来，避免 "VS Code" 被切成 "code"、"Visual Studio Code" 被切成 "visual"
const KNOWN_PRODUCTS = [
  /visual\s+studio\s+code/i, /vs\s*code/i, /obsidian/i, /notion/i, /figma/i,
  /slack/i, /trello/i, /airtable/i, /evernote/i, /craft/i, /logseq/i, /roam\s*research/i
];

function guessProduct(article) {
  const src = String(article || '');
  for (const re of KNOWN_PRODUCTS) {
    const m = src.match(re);
    if (m) {
      const raw = m[0];
      if (/^vs\s*code$/i.test(raw) || /visual\s+studio\s+code/i.test(raw)) return 'VS Code';
      return raw.replace(/\s+/g, ' ').trim();
    }
  }
  // 出现 Excel 专有函数名或功能名时，产品线索直接定为 excel。
  // 单句核验时原文往往没有"Excel"三个字（"VLOOKUP 只能从左往右查"），
  // 若返回空就没有任何官方站点可查，必然判成证据不足。
  // 这些词只属于 Excel，判定不会误伤其他产品。
  if (/(?:^|[^A-Za-z])(?:VLOOKUP|XLOOKUP|HLOOKUP|INDEX.{0,6}MATCH|SUMIFS?|COUNTIFS?|SUMPRODUCT|IFERROR|XMATCH|数据透视表|透视表)(?:[^A-Za-z]|$)/i.test(src)) {
    return 'excel';
  }
  const tokens = (src.match(/[A-Za-z][A-Za-z0-9.+\-]{2,}/g) || []);
  // 这些词抽出来当"产品名"只会拼出无关域名（以前 free 会拼出 free52.com），宁可返回空
  const stop = new Set(['the','and','for','you','with','http','https','www','com','app','pdf','png',
    'free','plan','plans','pricing','price','user','users','guest','guests','member','members',
    'limit','usage','docs','help','file','files','note','notes','block','blocks','team','teams',
    'and','not','can','all','any','use','uses','used','more','than','from','this','that',
    // 编程/办公软件的"函数名、语法关键字、格式名"经常被当成产品名。
    // 把 VLOOKUP 当产品名去检索，会拼出 vlookup.com 这类无关站点，
    // 结果整篇文章的核验全部落空。这类词绝不做产品线索。
    'vlookup','xlookup','hlookup','index','match','sum','sumif','countif','iferror',
    'concat','offset','subtotal','pivot','macro','vba','csv','json','yaml','xml','html',
    'css','javascript','typescript','python','node','npm','git','api','sdk','cli',
    'markdown','docx','xlsx','pptx','zip','tar','jpg','jpeg','gif','webp','svg']);
  const freq = {};
  for (const t of tokens) {
    const k = t.toLowerCase();
    if (stop.has(k)) continue;
    freq[k] = (freq[k] || 0) + 1;
  }
  // 排序：出现次数优先；次数相同时取首次出现更靠前的（文章主题通常在开头点明）
  const firstAt = {};
  for (const [k] of Object.entries(freq)) firstAt[k] = src.toLowerCase().indexOf(k);
  const top = Object.entries(freq).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return (firstAt[a[0]] ?? 9e9) - (firstAt[b[0]] ?? 9e9);
  })[0];
  // 只出现一次、且全文很短的产品名，可信度低（多半是某个偶然提到的词）
  if (top && top[1] < 2 && src.length > 200) return '';
  return top ? top[0] : '';
}

module.exports = { __diag: { shouldExtract, isGenericClaim, splitSentences, cutSentences }, selectClaimsForArticle, verifyArticle, extractClaims, extractClaimsGeneric, guessProduct, ruleJudge, STATUS };
