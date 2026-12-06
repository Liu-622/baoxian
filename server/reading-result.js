'use strict';

const timeReading = require('./time-reading');
const patchDraft = require('./patch-draft');
const verdict = require('./verdict');
const verdictDetail = require('./verdict-detail');


function safeSource(url) {
  try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.href : ''; }
  catch (error) { return ''; }
}

function hasCitedSource(finding) {
  return (finding.evidence || []).some((item) => item.tier !== 'original'
    && item.tier !== 'secondary' && safeSource(item.url) && String(item.quote || '').trim());
}

/**
 * 给一条结论挂上三层读法。只有硬事实/软事实才判失效，
 * 观点、经验、预测不判对错——这是"凭什么说它错了"的正面回答。
 */
function attachTimeReading(out, input, status, hasSource) {
  const tr = timeReading.timeReading({
    claimText: input.claimText,
    assertion: input.assertion,
    publishedAt: input.publishedAt,
    publishedLabel: input.publishedAt || '',
    status: status === 'confirmed_change' || status === 'changed' ? 'changed'
      : status === 'conditional_change' || status === 'likely_changed' ? 'likely_changed'
      : status === 'still_supported' ? 'still_ok' : 'unknown',
    hasSource: !!hasSource,
    advice: out.guidance || '',
    now: input.now,
  });

  // 对外只有四种结论。内部状态名到四态的换算只做一次，前端不再自己判断。
  const vKey = verdict.toVerdict({
    status, verified: !!hasSource, hasEvidence: hasCitedSource(out),
    judged: tr.judged_by_time,
  });
  const v = verdict.VERDICTS[vKey];
  const need = verdict.sectionsFor(vKey);
  const change = vKey === 'no_longer_valid' ? out.change_event : null;
  const label = change ? '规则已更新'
    : vKey === 'no_longer_valid' ? '按当前资料需调整'
    : vKey === 'conditional' ? '使用时有条件' : v?.label || '';

  // 原句与最新结论各自一个保鲜度：读者要知道"旧说法剩多少可信度"和"新说法能撑多久"
  let claimFresh = timeReading.claimFreshness({
    assertion: tr.assertion, domain: tr.domain, publishedAt: input.publishedAt,
  }, input.now);
  // 这句话还没核实时，不能旁边挂一个"保鲜度 65"。那个分数只说明"按时间衰减还剩几分"，
  // 读者读到的却是"这句挺新鲜"——和"暂未核实"直接矛盾。
  // 暂未核实就不出分数，只保留"未核实"这件事本身。
  if (vKey === verdict.VERDICTS.unverified.key && claimFresh && claimFresh.score != null) {
    claimFresh = { ...claimFresh, score: null, suppressed: true,
      note: '本句尚未核实，不显示保鲜度分数' };
  }
  const latest = need.includes('latest') ? verdictDetail.latestFor({
    conclusion: out.conclusion || out.shortExplanation || '',
    evidence: out.evidence || [],
  }) : null;
  const latestFresh = latest ? timeReading.latestFreshness(latest, tr.domain, input.now) : null;

  // 三种补充内容按状态给，不该出现的就不生成，免得前端再过滤
  const conditions = need.includes('conditions') ? (out.conditions || []) : null;
  const channels = need.includes('channels') ? verdictDetail.channelsFor(tr.domain, input.sourceUrl || '') : null;

  // 只有真判出变化时才给补丁草稿：没变化的句子不需要打扰作者
  const patch = vKey === verdict.VERDICTS.no_longer_valid.key || vKey === verdict.VERDICTS.conditional.key
    ? patchDraft.draftPatch({
      claimText: input.claimText,
      timeReading: tr,
      publishedLabel: input.publishedAt || '',
      conclusion: out.conclusion || out.shortExplanation || '',
      change,
      latestWhere: change?.url || (out.evidence || []).find((e) => e.url)?.url || '',
    })
    : null;

  // "当年"栏只回答两件事：原句对不对、凭什么。
  // 过去这里给的是"当时的政策口径就是这样"这种领域通用理由，
  // 读者读完仍不知道这句话今天还能不能用——那是解释，不是判断。
  const statement = verdict.statementOf({ result: vKey, judged: tr.judged_by_time,
    evidence: out.evidence || [] });
  const basis = verdict.basisOf({ evidence: out.evidence || [] });

  return {
    ...out,
    conclusion: change?.after || out.conclusion,
    statement,
    basis,
    // 前端"当年"栏读的是 time_reading，两处都带上，免得有的卡片空着
    time_reading: { ...tr, statement, basis },
    // 对外结论：四个之一
    result: vKey,
    result_label: label,
    result_tone: v?.tone || '',
    result_reason: vKey === verdict.VERDICTS.unverified.key
      ? verdict.unverifiedReason({ judged: tr.judged_by_time }) : '',
    result_reason_label: vKey === verdict.VERDICTS.unverified.key
      ? verdict.REASON_LABEL[verdict.unverifiedReason({ judged: tr.judged_by_time })] : '',
    sections: need,
    latest,
    latest_freshness: latestFresh,
    claim_freshness: claimFresh,
    conditions,
    channels,
    patch,
    reframe_prompt: patchDraft.reframePrompt(input.publishedAt),
    assertion_type: tr.assertion,
    assertion_label: tr.assertion_label,
    domain: tr.domain,
    domain_label: tr.domain_label,
    half_life_months: tr.half_life_months,
    age_months: tr.age_months,
  };
}

module.exports = { attachTimeReading, hasCitedSource, safeSource };
