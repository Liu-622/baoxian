'use strict';

// 对外只讲四种结论。内部状态名再多，读者看到的就这四个：
//   今天仍适用 / 今天已不适用 / 取决于条件 / 暂未核实
//
// 为什么必须收敛：状态名一多，读者就得自己判断"部分条件下变化"到底算能用还是不能用，
// 那等于把判断成本又推回给人。四种状态各自对应一种明确的动作，才谈得上"帮人理解"。

const VERDICTS = {
  still_valid: {
    key: 'still_valid', label: '今天仍适用', tone: 'ok',
    // 只需要解释原句在说什么
    need: ['reading'],
  },
  no_longer_valid: {
    key: 'no_longer_valid', label: '今天已不适用', tone: 'hot',
    // 解释原句 + 给出如今的最新结论
    need: ['reading', 'latest'],
  },
  conditional: {
    key: 'conditional', label: '取决于条件', tone: 'warm',
    // 解释原句 + 说清取决于哪些条件、条件不同会有什么结果
    need: ['reading', 'conditions'],
  },
  unverified: {
    key: 'unverified', label: '暂未核实', tone: 'calm',
    // 解释原句 + 告诉读者去哪些渠道能人工核实
    need: ['reading', 'channels'],
  },
};

// 内部状态 -> 四态。收敛规则只在这里写一次，其他地方都调这个函数。
function toVerdict(input = {}) {
  const status = String(input.status || '');
  const verified = !!input.verified;          // 真的读到过来源
  const hasEvidence = !!input.hasEvidence;    // 至少有一条可展示的依据
  const judged = input.judged !== false;      // 该不该判对错（观点/经验/预测不判）

  // 观点、个人经验和预测只提供解读，因此没有核验结论。
  if (!judged) return null;
  if (!verified || !hasEvidence) return VERDICTS.unverified.key;

  if (status === 'confirmed_change' || status === 'changed') return VERDICTS.no_longer_valid.key;
  if (status === 'conditional_change' || status === 'likely_changed' || status === 'conditional') {
    return VERDICTS.conditional.key;
  }
  if (status === 'still_supported' || status === 'still_ok') {
    // 有依据但被标成"参考资料"的，不能算适用
    return status === 'reference_material' ? VERDICTS.unverified.key : VERDICTS.still_valid.key;
  }
  if (status === 'reference_material') return VERDICTS.unverified.key;
  return VERDICTS.unverified.key;
}

// 四态各自要渲染什么。前端按这个决定显示哪几块，不多渲染也不漏。
function sectionsFor(verdictKey) {
  if (verdictKey === null) return ['reading'];
  return (VERDICTS[verdictKey] || VERDICTS.unverified).need;
}

// 同样是"暂未核实"，原因不同，给读者的话也不同
function unverifiedReason(input = {}) {
  if (input.judged === false) return 'not_judged';
  return 'no_source';
}

const REASON_LABEL = {
  not_judged: '这类内容不判对错',
  no_source: '还没找到能核对的来源',
};

// ---------- 原句到底对不对：给"当年"栏用的一句判断 ----------
// 读者点开一张卡片，最先想知道的是"这句话在今天对还是不对"。
// 所以这句必须是一句直给的话，后面紧跟依据（哪一页、哪句话），不铺陈。
//   yes   原句成立
//   no    原句不成立
//   part  只对一部分（有条件）
//   unknown 暂时判不了（没来源 / 本来就不判对错）
function statementOf(input = {}) {
  const key = input.result || input.verdict || 'unverified';
  const judged = input.judged !== false;
  const evidence = (input.evidence || []).filter((e) => e && e.url);
  if (key === 'still_valid') {
    return { key: 'yes', text: '原句成立，今天的官方说明仍是这个口径。', ok: true };
  }
  if (key === 'no_longer_valid') {
    return { key: 'no', text: '原句不成立，它描述的情况已经变了。', ok: false };
  }
  if (key === 'conditional') {
    return { key: 'part', text: '原句只对一部分情况成立，换条件结论就不同。', ok: null };
  }
  // 不判对错的句子：它没有"对不对"这一说，读者要的是这句在讲什么，
  // 所以这里直说"无对错可分"，而不是含糊的"暂时无法判断"。
  if (!judged) return { key: 'no_judge', text: '原句是作者的经历、看法或预测，没有对错之分，只需读懂它在说什么。', ok: null };
  return { key: 'unknown', text: '暂时无法判断原句对错。', ok: null };
}

// 依据：一句话说清"凭什么"，指向可点开的来源
function basisOf(input = {}) {
  const evidence = (input.evidence || []).filter((e) => e && e.url);
  const top = evidence[0];
  if (!top) return null;
  const host = safeHost(top.url);
  const quote = String(top.quote || '').replace(/\s+/g, ' ').trim();
  return {
    text: quote ? '依据：' + (host ? host + ' 原文「' + clip(quote, 46) + '」' : '「' + clip(quote, 46) + '」')
      : '依据：' + (host || '已读取的来源'),
    url: top.url,
    title: top.title || host || '查看来源',
    host,
  };
}

function safeHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

function clip(text, max) {
  const s = String(text || '');
  return s.length <= max ? s : s.slice(0, max - 1) + '…';
}

const LABELS = Object.fromEntries(Object.values(VERDICTS).map((v) => [v.key, v.label]));

module.exports = {
  VERDICTS, toVerdict, sectionsFor, LABELS, unverifiedReason, REASON_LABEL,
  statementOf, basisOf,
};
