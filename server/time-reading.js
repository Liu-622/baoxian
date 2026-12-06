'use strict';

// 时间解读层：把「这句话什么意思」换成「这句话什么时候开始不对」。
//
// 这里不做语义总结——总结是别的产品在做的事。这一层只回答三个问题：
//   当年：写这句话时的依据是什么，为什么它当时是对的
//   变化：哪个变量动了（政策 / 价格 / 技术 / 平台规则 / 格局）
//   今天：你现在该怎么读，哪句还能用、哪句要换、最新去哪看
//
// 两个约束决定了整套设计能不能站住：
//   1. 不是所有句子都该判过期。只有「硬事实」和「软事实」进入失效判定，
//      个人经验只标样本时间，观点不判，预测转成应验追踪。判得少，才判得准。
//   2. 没有来源不许标红。无证据一律「待核实」，这是可信度的底线。

// ---------- 领域半衰期 ----------
// 单位：月。含义是「这个领域的结论，平均多久之后有一半已经不再准确」。
// 数字不是精确测量，是给读者一个可比较的量级，同时让保鲜度公式能当场讲清。
const HALF_LIFE_MONTHS = {
  policy: 18,     // 政策、备案、资质、合规
  platform: 18,   // 平台规则、入口位置、功能开关
  digital: 24,    // 消费电子、软件版本、硬件规格
  price: 12,      // 价格、套餐、额度（比数码更快，促销和改价随时发生）
  career: 60,     // 职业建议、行业岗位
  medical: 60,    // 医学、健康
  science: 96,    // 基础科学、方法论
  common: 120,    // 常识、通识
};

// 每个半衰期都要能回答"为什么是这个数"。不解释取值依据，分数就还是玄学。
// why 讲这个领域多久会变一次，basis 讲这个数字是用来比较的量级而不是测量结果。
const HALF_LIFE_WHY = {
  policy: {
    months: 18,
    why: '政策有公示—过渡—施行三段，常见过渡期是 6 到 12 个月；再加上此前征求意见的时间，'
      + '一条政策从发布到真正改变实践往往一年到一年半。一年半之后，再引用旧口径风险明显上升。',
    basis: '按国内法规文件的常见修订节奏取值：部门规章与地方细则多在 1 至 2 年内调整一次。',
  },
  platform: {
    months: 18,
    why: '平台规则改得快，但改的是"位置和开关"而不是底层逻辑：入口会挪、权限会调、功能会下架，'
      + '可同一产品的核心玩法通常能撑一两年。平台型产品平均一年半左右做一次会影响写法的规则调整。',
    basis: '按主流内容与工具平台的版本迭代节奏取值：此前实测的同类产品，规则性改动间隔多在 12 至 24 个月。',
  },
  digital: {
    months: 24,
    why: '数码与软件的结论绑在版本号上：一个大版本约 12 至 18 个月，两个大版本之后（约两年）'
      + '界面、接口、硬件规格就基本对不上了，旧截图里的按钮可能已经不存在。',
    basis: '按软件大版本与硬件代际的双周期取值：两年恰好跨过一到两个完整代际。',
  },
  price: {
    months: 12,
    why: '价格是所有变量里最没耐心的：改价、换套餐、调额度不需要任何技术理由，一次促销、'
      + '一次财报压力就能改。一年之内大概率至少动过一次，所以它比数码还短。',
    basis: '按订阅制产品常见的调价与改档频率取值：多数 SaaS 与会员服务 6 至 12 个月会调整一次额度或价格。',
  },
  career: {
    months: 60,
    why: '职业建议依赖的是行业结构与岗位供给，这两样变化以"年"为单位：一轮招聘周期、'
      + '一次产业转移，通常三到五年成型。五年内，方法论层面的建议（怎么准备、怎么判断）基本还能用。',
    basis: '按行业景气与岗位结构的轮换周期取值：一轮完整招聘周期约 3 至 5 年。',
  },
  medical: {
    months: 60,
    why: '医学结论以指南更新为节奏：主流诊疗指南通常三到五年修订一次，个别领域更快。'
      + '但已进入指南的共识相对稳固，五年是"仍可参照"与"需要重新查证"的分界。',
    basis: '按主要临床指南的修订周期取值：多数指南 3 至 5 年更新一版。',
  },
  science: {
    months: 96,
    why: '基础原理和方法论是这组里最稳的：物理常数、算法复杂度、统计方法不会因为产品改版而失效。'
      + '八年足以覆盖一次主流范式的迁移，但在那之前，原理层面的表述很少需要推翻。',
    basis: '按科学范式迁移的尺度取值：原理级结论通常以十年为单位接受检验。',
  },
  common: {
    months: 120,
    why: '常识和生活经验法则变化最慢：它们不依赖具体产品或政策，靠的是一代人的共同经验。'
      + '十年是一个人对"常识"的感知开始整体换代的时间尺度。',
    basis: '按代际经验更新的尺度取值：十年大致对应一次社会常识的换代。',
  },
};

const DOMAIN_LABEL = {
  policy: '政策法规', platform: '平台规则', digital: '数码与软件', price: '价格与套餐',
  career: '职业建议', medical: '医学健康', science: '科学方法', common: '通识常识',
};

// 关键词 -> 领域。顺序即优先级：越具体的领域放越前面。
const DOMAIN_RULES = [
  [/备案|资质|合规|监管|条例|办法|许可证|政策|法律法规|实名|审核标准/, 'policy'],
  [/入口|按钮|菜单|界面|改版|下架|限流|推荐机制|账号权重|会员权益|平台规则/, 'platform'],
  [/价格|收费|免费|付费|订阅|套餐|会员|美元|每月|每年|涨|降价|额度|配额/, 'price'],
  [/版本|更新|升级|发布|功能|支持|API|接口|插件|固件|驱动|型号|配置|参数|处理器|显卡/, 'digital'],
  [/招聘|面试|简历|岗位|跳槽|薪资|晋升|职业规划|行业前景/, 'career'],
  [/治疗|用药|症状|疾病|医生|诊断|剂量|疗效|副作用/, 'medical'],
  [/研究|实验|论文|理论|模型|算法|方法/, 'science'],
];

function domainOf(text) {
  const t = String(text || '');
  if (/(?:VLOOKUP|XLOOKUP|版本历史|导出|浏览器|网页版|桌面版|\d{4}\s*版本|[一二三四五六七八九十\d]+个参数)/i.test(t)
    && !/价格|收费|美元|月付|年付|定价/.test(t)) return 'digital';
  for (const [re, domain] of DOMAIN_RULES) if (re.test(t)) return domain;
  return 'common';
}

// ---------- 断言分型 ----------
// 五类，只有前两类做失效判定。这个分类本身就是「凭什么说它错了」的回答。
const ASSERTION_TYPES = {
  hard_fact: { label: '硬事实', judged: true, note: '政策、价格、入口、版本号——可以直接查证当前是否还成立' },
  soft_fact: { label: '软事实', judged: true, note: '行业格局、统计数字——只能判断"可能已变"，不能断言对错' },
  experience: { label: '个人经验', judged: false, note: '作者的个人经历，只标注样本时间，不判对错' },
  opinion: { label: '观点判断', judged: false, note: '价值判断，没有对错，只呈现时间位置' },
  prediction: { label: '预测', judged: false, note: '未来判断，转为"应验追踪"' },
};

const PREDICTION_RE = /将会|将要|即将|未来|预计|有望|迟早|迟早会|早晚|以后会|明年|三年内|五年内|不出\d+年|必然会|肯定会/;
// 第一人称 + 亲身经历的动词：作者在讲自己发生过什么，这类句子永远不该被判"过期"。
// 但"我"出现不等于自述：讲产品行为时常写成"我用的时候发现只有 3 个文件"，
// 主体仍是产品。所以自述感只认"个人经历动词 + 时间/次数"，或是纯个人判断。
const EXPERIENCE_RE = /我(去过|经历|遇到|当年|那会|那阵|之前一直)|我们(当时|那会)|我的经验|亲测|实测过|(身边|周围)(的)?(朋友|同事|同学)|我已经?用.{0,10}(年|个月)|(换|用)了.{0,6}(年|个月)|^(?:我|我们)在[^，。；]{1,24}(?:做|工作|待)了[^，。；]{0,8}(?:年|个月)/;
// 观点只认"明确的第一人称判断"和"好恶评价"。像"很多人第一次学它都觉得难"这类
// 泛泛的形容不算观点，它照样在讲这个函数本身。
const OPINION_RE = /我觉得|我认为|在我看来|个人认为|其实更|更好用|很差|垃圾|值不值|推荐大家|建议(大家|你)/;
// 硬事实的特征：可枚举的客观项——价格数字、版本号、入口位置、条款表述
const HARD_FACT_RE = /(?:\d+(?:\.\d+)?\s*(?:美元|元|块|¥|\$|MB|GB|TB|条|次|天|个月|年|小时))|(?:版本|\bv)\s*\d+(?:\.\d+)+|(?:在|位于|进入)\s*[「""]?.{1,12}(?:页面|设置|菜单|入口|按钮)|(?:必须|不得|禁止|需要)先|(?:限额|上限|下限|最多|至少)/i;
const PRODUCT_FACT_RE = /(?:免费版|付费版|团队版|Starter|Excel\s*\d{4}|Microsoft\s*365)[^。；]{0,50}(?:可以用|能用|不能|没法|不支持|支持|可以直接用|提供|可用)|(?:可以|支持)导出\s*(?:PNG|JPG|SVG|PDF)|(?:VLOOKUP|XLOOKUP)[^。；]{0,45}(?:参数|返回|精确匹配)/i;

/**
 * 判断一句话属于哪一类断言，以及是否该进入失效判定。
 */
function assertionOf(text, { fact = false } = {}) {
  const t = String(text || '').trim();
  if (!t) return { type: 'opinion', ...ASSERTION_TYPES.opinion };
  // 预测优先：带明确未来时间词且不是回顾过去
  if (PREDICTION_RE.test(t) && !/当时|那时|当年/.test(t)) return { type: 'prediction', ...ASSERTION_TYPES.prediction };
  if (PRODUCT_FACT_RE.test(t)) return { type: 'hard_fact', ...ASSERTION_TYPES.hard_fact };
  if (OPINION_RE.test(t)) return { type: 'opinion', ...ASSERTION_TYPES.opinion };
  if (EXPERIENCE_RE.test(t)) return { type: 'experience', ...ASSERTION_TYPES.experience };
  // 行业统计/份额/趋势必须先判软事实：它们也带数字，但数字随格局变，
  // 不能像"套餐上限 5GB"那样断言"现在错了"。
  if (/\d+(?:\.\d+)?\s*%|份额|市场|排名|多数|大部分|主流|格局|据统计|数据显示/.test(t)) {
    return { type: 'soft_fact', ...ASSERTION_TYPES.soft_fact };
  }
  if (HARD_FACT_RE.test(t)) return { type: 'hard_fact', ...ASSERTION_TYPES.hard_fact };
  // 兜底：不是自述、不是观点、也没命中硬事实特征句式的，多半是在讲"某个东西怎么运作"
  // （"VLOOKUP 只能从左往右查，否则返回 #N/A"）。这类说法可以被官方文档证实或证伪，
  // 归成"观点"就会让它永远失去核验机会。默认按"可核事实"处理，
  // 真正查不到来源时仍会呈现为"暂未核实"，不会误判成"已过期"。
  if (fact || /只能|必须|否则|会返回|默认|不支持|支持|无法|需要先|才(能|会)|不允许|限/.test(t)) {
    return { type: 'hard_fact', ...ASSERTION_TYPES.hard_fact };
  }
  return { type: 'opinion', ...ASSERTION_TYPES.opinion };
}

// ---------- 保鲜度 ----------
const FRESHNESS_FORMULA = '100 × 2^(−已过月数 ÷ 领域半衰期)';
function ageMonths(publishedAt, now = new Date()) {
  const d = parseDate(publishedAt);
  if (!d) return null;
  const months = (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
  return Math.max(0, months);
}

function parseDate(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  const m = s.match(/(\d{4})\s*[-年./]\s*(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, 1);
  const y = s.match(/(\d{4})/);
  if (y) return new Date(Number(y[1]), 0, 1);
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function remainingFraction(months, domain) {
  if (months == null) return null;
  const half = HALF_LIFE_MONTHS[domain] || HALF_LIFE_MONTHS.common;
  return 2 ** (-months / half);
}

function decayWeight(months, domain) {
  return 1 - (remainingFraction(months, domain) ?? 1);
}

function percent(fraction) {
  return Math.round(fraction * 1000) / 10;
}

/**
 * 给一组已判定的句子算整篇保鲜度。
 * @param {Array<{assertion:string, domain:string, status:string, confidence:number}>} items
 */
/**
 * 原句的保鲜度：这句话本身还能不能信。
 * 只看它从写下来到现在过了多久，以及它属于哪个领域。
 */
function claimFreshness(claim = {}, now = new Date()) {
  const months = ageMonths(claim.publishedAt, now);
  const meta = ASSERTION_TYPES[claim.assertion] || ASSERTION_TYPES.opinion;
  // 不判对错的句子（观点/经验/预测）不给分数，它们没有"过期"这回事
  if (!meta.judged) {
    return { score: null, months, judged: false, label: '原句保鲜度',
      note: '观点、经验与预测不随时间失效，不计保鲜度' };
  }
  const remaining = remainingFraction(months, claim.domain);
  return {
    score: remaining == null ? null : percent(remaining),
    months, judged: true, label: '原句保鲜度',
    age_text: monthsText(months),
    weight: remaining == null ? null : Number((1 - remaining).toFixed(3)),
    formula: FRESHNESS_FORMULA,
    basis: '每过一个领域半衰期，剩余分数减半。分数衡量时效，不替代核验结论。',
  };
}

/**
 * 最新结论的保鲜度：这条"今天的说法"自己能撑多久。
 * 刚查到的来源记 100 分，随后按同一个半衰期衰减——它今天最可信，但不会永远可信。
 */
function latestFreshness(latest = {}, domain = 'common', now = new Date()) {
  if (!latest || !latest.text) return null;
  const half = HALF_LIFE_MONTHS[domain] || HALF_LIFE_MONTHS.common;
  // 刚核到的当天算满分；有来源日期就按来源日期算年龄
  const months = latest.date ? ageMonths(latest.date, now) : 0;
  const remaining = remainingFraction(months, domain);
  return {
    score: remaining == null ? null : percent(remaining),
    months, judged: true, label: '最新结论保鲜度',
    age_text: months ? monthsText(months) : '今天刚核到',
    weight: remaining == null ? null : Number((1 - remaining).toFixed(3)),
    formula: FRESHNESS_FORMULA,
    basis: '刚查到的说法满分，之后按同一半衰期衰减',
    half_life_months: half,
  };
}

function monthsText(months) {
  if (months == null) return '';
  return months >= 12 ? `${Math.floor(months / 12)} 年 ${months % 12} 个月` : `${months} 个月`;
}

function freshnessScore(items, publishedAt, now = new Date()) {
  const months = ageMonths(publishedAt, now);
  let penalty = 0;
  let confidenceTotal = 0;
  let judged = 0;
  const detail = [];
  for (const it of items || []) {
    const meta = ASSERTION_TYPES[it.assertion];
    if (!meta || !meta.judged) continue;          // 观点/经验/预测不参与打分
    if (!it.confidence) continue;                  // 无来源不计入，也不标红
    if (!['changed', 'likely_changed', 'still_ok'].includes(it.status)) continue;
    const remaining = remainingFraction(it.ageMonths ?? months, it.domain);
    if (remaining == null) continue;
    judged++;
    confidenceTotal += it.confidence;
    if (it.status === 'still_ok') continue;
    const w = decayWeight(it.ageMonths ?? months, it.domain);
    const contrib = w * it.confidence;
    penalty += contrib;
    detail.push({ assertion: it.assertion, domain: it.domain, weight: Number(w.toFixed(2)), contribution: Number(contrib.toFixed(2)) });
  }
  // 一条都没判成，就不给分数。100 分的意思是"核过了、都还成立"，
  // 和"什么都没核到"是两件事，混在一起等于骗人。
  const score = judged ? percent(1 - penalty / confidenceTotal) : null;
  return { score, judged, months, penalty: Number(penalty.toFixed(2)), detail,
    formula: '100 × (1 − 加权平均失效比例)', basis: FRESHNESS_FORMULA,
    note: judged ? '' : '本篇还没有判成的时间性结论，暂不给分' };
}

// ---------- 三层读法 ----------
// 只在该句子确实需要时间解读时构造；抽不出来就返回 null，不硬凑。
// 整篇用的"X 年后再看"邀请：按发布至今的年数说话，不依赖有没有判出变化
function reframePromptFor(publishedAt, now = new Date()) {
  const months = ageMonths(publishedAt, now);
  if (months == null) return '';
  const years = Math.floor(months / 12);
  if (years < 1) return '';
  return `这篇写了 ${years} 年了。如果现在让你补一句「${years} 年后再看」，你会想说什么？`;
}

function timeReading(input = {}) {
  const text = String(input.claimText || '');
  const a = input.assertion || assertionOf(text);
  const domain = input.domain || domainOf(text);
  const months = ageMonths(input.publishedAt, input.now || new Date());
  const ageText = months == null ? '' : months >= 12 ? `${Math.floor(months / 12)} 年 ${months % 12} 个月` : `${months} 个月`;
  const confidence = input.hasSource ? 1 : 0;

  // 当年：交代这句话写于何时、当时依据什么成立（给作者体面，不做事后诸葛亮）。
  // 没有发布日期也要给一句，否则"讲时间"这一层就空了——只是话说得更谨慎。
  const when = String(input.publishedLabel || input.publishedAt || '').trim();
  const sinceText = ageText ? `，距今约 ${ageText}` : '';
  const then = when
    ? `写于 ${when}${sinceText}。`
    : `这句话没有标明写作时间${sinceText}，只能按它出现时的语境来读。`;
  // 当年为什么它是对的：按领域给出当时成立的原因，作者不必被事后审判
  const thenBasis = {
    policy: '当时的政策口径就是这样，照章办事并没有错。',
    platform: '那时候平台规则确实是这个样，入口和权限都还没调整。',
    digital: '当时的版本和配置下这是准确的描述。',
    price: '当时的价目表和套餐就是这个数字。',
    career: '当时那一轮招聘和薪资结构支持这个判断。',
    medical: '当时的临床做法和指南是这么说的。',
    science: '当时的证据和主流结论支持它。',
    common: '这类常识本来就没那么快过时。',
  }[domain];
  const thenLine = a.judged && thenBasis ? `${then}${thenBasis}` : then;

  // 变化：哪个变量动了
  const changeLabel = {
    policy: '政策与监管口径变了', platform: '平台规则或入口位置变了',
    digital: '软件版本或硬件规格变了', price: '价格与套餐变了',
    career: '行业岗位结构变了', medical: '临床共识或用药指南变了',
    science: '研究方法或主流结论变了', common: '常识没有明显变化',
  }[domain];
  const change = !confidence ? ''
    : input.status === 'changed' || input.status === 'likely_changed' ? changeLabel : '';
  const verdictNow = !a.judged ? 'not_judged'
    : !confidence ? 'pending_evidence'
    : input.status === 'changed' ? 'changed'
    : input.status === 'likely_changed' ? 'likely_changed' : 'still_ok';
  // 今天：读者到底该怎么用它。没拿到核查结论时宁可说"待核实"，也不编建议。
  const adviceDefault = {
    changed: '这一句不要再照着做，以现在的官方说明为准；原文其他部分仍可参考。',
    likely_changed: '这组数字和格局大概率已经变了，当作历史量级看，别当现值用。',
    still_ok: '这一句现在仍然成立，可以直接用。',
    pending_evidence: '没找到当年的原始来源，也还没核到现况，先按"待核实"读，别当结论转述。',
    not_judged: a.type === 'prediction'
      ? '这是预测，不作对错判定；留个时间戳，日后回看它应验了没有。'
      : a.type === 'experience'
        ? '这是作者的个人经历，只代表那时的样本，不必当作通用结论。'
        : '这是观点，不随时间失效，读的是作者当时的判断。',
  }[verdictNow];
  const today = String(input.advice || '').trim() || adviceDefault;

  return {
    assertion: a.type, assertion_label: a.label, judged_by_time: a.judged,
    domain, domain_label: DOMAIN_LABEL[domain] || '通识常识',
    half_life_months: HALF_LIFE_MONTHS[domain] || HALF_LIFE_MONTHS.common,
    age_months: months, age_text: ageText,
    then: thenLine, change,
    today,
    confidence,
    // 没来源时明确说"待核实"，绝不标红
    verdict: verdictNow,
  };
}

module.exports = {
  HALF_LIFE_MONTHS, DOMAIN_LABEL, ASSERTION_TYPES,
  HALF_LIFE_WHY,
  claimFreshness, latestFreshness, monthsText,
  domainOf, assertionOf, freshnessScore, timeReading, ageMonths, parseDate, decayWeight, reframePromptFor,
};
