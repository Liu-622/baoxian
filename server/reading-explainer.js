'use strict';

// 阅读解读的"确定性兜底层"。
//
// 这一层解决的问题：模型不可用/超时/格式抖错时，旧实现会把原句原文重说一遍，
// 再加一句"先确认版本""结合上下文理解"。读者已经读过原文，这种做法等于零收益，
// 而且会在每次出故障时把界面填满废话。
//
// 现在的做法：不依赖模型也能从**句子本身 + 上下文**里抽出真实的阅读增量——
//   · 术语/命名：找出句中被定义或成对出现的概念，说明它们的关系
//   · 作者自述：标明这是作者对自己的定位，而不是外部已证事实
//   · 技术权衡：指出这句话在两端之间选择了哪一端，代价落在哪里
//   · 条件句：把隐含的前提显性化（版本、平台、套餐、角色）
//   · 跨节引用：指出被引用的小节与本句的关系
// 抽不出任何增量时返回空，由调用方决定是否省略卡片——绝不为了凑数复述原句。

const KIND_LABEL = {
  term: '术语解释',
  author: '作者自述',
  opinion: '理解提示',
  condition: '使用前提',
  reference: '跨节引用',
  contrast: '概念对比',
  fact: '事实说明',
};

// 表达"成对/分层/对比"的句式：X 与 Y、X vs Y、A 负责 B、把 X 叫 Y
const PAIR_RE = /([A-Za-z][A-Za-z0-9_-]{2,})\s*(?:与|和|跟|vs\.?|VS)\s*([A-Za-z][A-Za-z0-9_-]{2,})/;
const NAMING_RE = /(?:叫做|称为|称之为|称作|命名为|叫|命名(?:为|成)?)[“"「']?([^”"」'，。；、]{2,20})[”"」']?/;
const DEFINE_RE = /([^，。；、\s]{2,18})(?:是指|指的是|指的是什么|即|也就是)\s*([^。；]{4,60})/;
// 权衡句式：要付出代价、以…为代价、牺牲…换…、只有…才能…
const TRADEOFF_RE = /(?:代价|折算|换取?|牺牲|缓解|补偿|副作用|抖动|下降|上升|变慢|变快)/;
// 条件前提：版本、平台、套餐、角色
const CONDITION_PATTERNS = [
  [/\b(\d+(?:\.\d+)+)\s*(?:版本|版|以上|之后|以后|开始)?/, '版本'],
  [/(这个|该|此|新|旧|当前|最新)版本|版本(?:号|之后|以上|以前)/, '版本'],
  [/(?:专业版|团队版|企业版|免费版|个人版|基础版|旗舰版|Pro|Team|Enterprise|Free|Business|Plus)/i, '套餐'],
  [/(macOS|Windows|Linux|iOS|Android|Chrome|Edge|Safari|Firefox|Ubuntu|CentOS)/i, '操作系统或浏览器'],
  [/(管理员|所有者|owner|admin|访客|guest|成员|member|只读)/i, '账号角色'],
  [/(需要|必须先|前提是|只有在|除非|前提|否则)/, '前置条件'],
];
// 跨节引用：第八节、上一节、前文、附录
// 只认真正指向文章其他章节的写法：第 N 节/章/部分、上一节、附录。
// "第 N 段"是段落序号（"第46段：..."开头的正文），不是引用，不能当跨节引用。
const CROSSREF_RE = /(?:第[一二三四五六七八九十百\d]+(?:节|章|部分)|上一?节|前面(?:的)?(?:章节|部分)|后文|附录|下文的?附表)/;

function clean(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function clip(text, max) {
  const t = clean(text);
  return t.length <= max ? t : t.slice(0, max - 1) + '…';
}

// 从上下文里找出"本句在讲哪个对象"：取上一句里出现、且本句也提到/指代的名词
function subjectFromContext(claimText, context) {
  const ctx = clean(context);
  if (!ctx) return '';
  const sentences = ctx.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);
  const last = sentences[sentences.length - 1] || '';
  if (!last) return '';
  // 上下文中出现、且本句用"这/它/该/此"指代的实体
  if (!/(这|它|该|此|其|上述|前文)/.test(claimText)) return '';
  const tokens = last.match(/[A-Za-z][A-Za-z0-9_-]{2,}|[\u4e00-\u9fa5]{2,8}(?=的|在|是|让|能|会)/g) || [];
  return tokens.length ? tokens[tokens.length - 1] : clip(last, 24);
}

// 抽出句子里的"可核对点"：数字、专名、单位
function checkpoints(text) {
  const out = [];
  const nums = String(text).match(/\d+(?:\.\d+)?%?/g) || [];
  const names = String(text).match(/[A-Z][A-Za-z0-9_-]{2,}/g) || [];
  for (const n of [...new Set(nums)].slice(0, 2)) out.push('数值 ' + n);
  for (const n of [...new Set(names)].slice(0, 2)) out.push('名称 ' + n);
  return out;
}

/**
 * 生成确定性的阅读解读（不依赖模型）。
 * @returns {{kind:string, short_explanation:string, conditional:string, basis_kind:string,
 *            supporting_passages:Array, checkpoints:string[], cross_ref:string}}
 */
function explainOffline(input = {}) {
  const claim = clean(input.claimText);
  const context = clean(input.context);
  const note = clean(input.reading_note);
  const summary = clean(input.reading_summary);
  const checkpointsOfClaim = checkpoints(claim);

  // 1) 模型/选句层已经给了忠实摘要时，优先用它作为"主区"，
  //    但必须与原文有差异，否则就是复述，不算阅读增量。
  //    剥掉"作者认为/这里指/作者称"这类归属前缀后再比一次，
  //    防止"作者认为天气不错"这种只加了前缀的换说法被当成新增信息。
  const stripped = summary.replace(/^(这里指|作者(?:认为|称|表示|指出|说明|自述)?|原文(?:说|指)?|这句话(?:在说|是指)?)[，,]?/, '');
  // 空泛摘要（"作者说明这段原文"这类不含任何具体信息）同样不算增量：
  // 判定标准是剥掉归属前缀后仍剩下可指认的名词、数字或术语。
  const core = stripped.replace(/[的了和与在是把将这个那这原文内容说明解释部分一段话这段句子]/g, '');
  // 长度门槛：太短的摘要（"收益来自隔离"这类）给不出新增理解，交给下面的结构化解释
  const substantive = (/[A-Za-z]{2,}|\d/.test(stripped) || core.length >= 6) && stripped.length >= 12;
  const isRestatement = !summary || !substantive || coverage(summary, claim) >= 0.75
    || (stripped && stripped !== summary && coverage(stripped, claim) >= 0.45);
  const modelSummary = isRestatement ? '' : summary;

  // 2) 跨节引用：这句话指向文章别处，关系本身就是增量
  if (CROSSREF_RE.test(claim)) {
    const ref = (claim.match(CROSSREF_RE) || [''])[0];
    return {
      kind: 'reference',
      short_explanation: `这句话把判断条件指向了${ref}，本句本身只是入口，真正的取舍在那一节。`,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '被引用处点的上下文' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: ref,
    };
  }

  // 3) 命名/术语：作者在本文中如何用这个词
  const naming = claim.match(NAMING_RE);
  const pair = claim.match(PAIR_RE);
  // "把 X 称为 A、把 Y 称为 B" 这类分层命名：两个名字对应两类不同角色，是理解后文的钥匙
  const layered = [...claim.matchAll(/把([^，。；]{2,20}?)(?:称为|叫作|叫做|称作|称为)([^，。；]{2,20})/g)];
  if (layered.length >= 2) {
    const [x1, a1] = [clean(layered[0][1]), clean(layered[0][2])];
    const [x2, a2] = [clean(layered[1][1]), clean(layered[1][2])];
    return {
      kind: 'term',
      // 分层命名是句子里最具体的信息，优先于模型摘要（模型常只写"作者在命名"）
      short_explanation:
        `作者把两件事分开命名：${x1}叫 ${a1}，${x2}叫 ${a2}。后面提到这两个名字时，指的是不同的层级，不是同一层里的两种叫法。`,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '命名出现的原文' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }
  if (pair && pair[1] !== pair[2]) {
    const [, a, b] = pair;
    const rel = /负责|调度|调用|管|带|生成|执行/.test(claim)
      ? `${a} 与 ${b} 是同一套体系里分工不同的两层：前者管${/调度|调用|负责/.test(claim) ? '调度' : '上层'}，后者被调用去执行。`
      : `${a} 与 ${b} 是这句话里并置的两个概念，属于同一件事的不同分工或不同阶段。`;
    return {
      kind: 'term',
      short_explanation: modelSummary || rel,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '原文中两者的使用场景' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }
  if (naming) {
    return {
      kind: 'term',
      short_explanation: modelSummary || `“${naming[1]}”是作者在本文里给这件事起的名字，读后面时按这个含义理解即可。`,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '命名出现的原文' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }

  // 4) 作者自述：标明归属，避免被当成外部事实
  if (/^(我们|我|本人|笔者)|我们的/.test(claim) || /作者称|我们(没有|不)/.test(claim)) {
    return {
      kind: 'author',
      short_explanation: modelSummary || '这是作者对自己做法的说明，描述的是作者这一侧的立场或经历，不是第三方已确认的事实。',
      conditional: note || '需要外部确认的部分，看后面引用的项目或文档，而不是这句话本身。',
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '作者说这句话的语境' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }

  // 4.5) 因果/收益句："好处是 X 不会影响 Y" 这类，读者最需要的是把因果链说清
  const causal = claim.match(/(?:好处|优势|优点是|价值是|目的是?)(?:是|在于|为)?[：:，,]?(.{2,60}?)(?:，|,)?(所以|因此|就)?((?:不会|会使|会让|可以|能|才).{2,60}?)[。.]?$/);
  if (causal) {
    const cause = clean(causal[1]);
    const effect = clean(causal[3]);
    return {
      kind: 'opinion',
      short_explanation: modelSummary ||
        `这句话交代了一条因果：${cause}，${effect}。这个保证只管这一层，别的故障或代价它没说。`,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '这条因果成立的前提' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }

  // 5) 技术权衡：指出两端和代价落点
  if (TRADEOFF_RE.test(claim)) {
    const gain = /(准|快|省|稳定|简单|一致|安全)/.test(claim) ? '换取上面提到的收益' : '换取某种简化';
    return {
      kind: 'opinion',
      short_explanation: modelSummary || `这句话是在说明一种取舍：为了${gain}，代价落在${/延迟|抖动|慢/.test(claim) ? '响应时间' : '实现复杂度'}上。判断要不要跟，先看你的任务更怕哪一头。`,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: '权衡成立的前提' }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }

  // 6) 条件句：把隐含前提显性化
  for (const [re, label] of CONDITION_PATTERNS) {
    const hit = claim.match(re);
    if (!hit) continue;
    return {
      kind: 'condition',
      short_explanation: modelSummary || `这句话只在特定${label}下成立，换了${label}结论可能不同。`,
      conditional: note || `本句涉及的${label}：${hit[0]}`.slice(0, 80),
      basis_kind: 'original',
      supporting_passages: context ? [{ text: clip(context, 120), role: `原文交代${label}的位置` }] : [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }

  // 7) 仍无增量：只保留模型给的忠实摘要（若与原文有差异），否则返回空
  if (modelSummary) {
    return {
      kind: 'fact',
      short_explanation: modelSummary,
      conditional: note,
      basis_kind: 'original',
      supporting_passages: [],
      checkpoints: checkpointsOfClaim,
      cross_ref: '',
    };
  }
  return { kind: 'none', short_explanation: '', conditional: note, basis_kind: 'original',
    supporting_passages: [], checkpoints: checkpointsOfClaim, cross_ref: '' };
}

// 摘要相对原句的"信息覆盖率"：摘要里有多少 2-gram 已经能在原句里找到。
// 接近 1 说明只是换个说法复述原文，不能算阅读增量；越低说明带进来的新信息越多。
function coverage(summary, claim) {
  const gs = grams(summary);
  const gc = grams(claim);
  if (!gs.size || !gc.size) return 1;
  let hit = 0;
  for (const g of gs) if (gc.has(g)) hit += 1;
  return hit / gs.size;
}
// 兼容旧命名：数值越大表示越偏离原句（新增信息越多）
function distance(a, b) { return 1 - coverage(a, b); }
function grams(s) {
  const t = clean(s).replace(/[，。；、！？,.!?;:：“”"'「」（）()]/g, '');
  const out = new Set();
  for (let i = 0; i + 2 <= t.length; i++) out.add(t.slice(i, i + 2));
  return out;
}

module.exports = { explainOffline, subjectFromContext, checkpoints, distance, coverage, KIND_LABEL, CROSSREF_RE };
