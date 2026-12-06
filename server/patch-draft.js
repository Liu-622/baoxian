'use strict';

// 补丁机制：对作者给"更新"，不给"重写"。
//
// 原则：原文一个字都不动。所有更新以插入块的形式追加在句子后面，标注时间与作者。
// 这不只是产品礼貌，也是可信度问题——读者看到的永远是作者原话，
// 系统只做"这里可以补一句"，改不改、怎么改由作者决定。

/**
 * 生成一条补丁草稿。只描述"哪里需要补"，不替作者写结论。
 * @param {object} input {claimText, timeReading, evidence, conclusion}
 */
function draftPatch(input = {}) {
  const tr = input.timeReading || {};
  const claim = String(input.claimText || '').trim();
  if (!claim) return null;
  const year = new Date().getFullYear();
  // 补丁文本：保留作者语气，只陈述变化事实与当前依据
  const lines = [];
  // 当年那句话直接复述时间坐标即可，不替作者复述当时为什么对
  lines.push(`${year} 更新：这句写于 ${input.publishedLabel || '当年'}${tr.age_text ? `，距今约 ${tr.age_text}` : ''}。`);
  if (input.change) lines.push(`${input.change.date} 起，${input.change.after.replace(/[。！？]$/, '')}。`);
  else if (input.conclusion) lines.push(input.conclusion);
  if (input.latestWhere) lines.push(`最新信息见：${input.latestWhere}`);
  return {
    anchor_quote: claim,                   // 插在哪一句后面（原句，逐字）
    insert_after: claim.length,
    text: lines.join(''),
    style: 'inline_update',                // 内联补充块，不是替换
    author_confirmed: false,               // 必须作者确认才对外可见
    generated_at: new Date().toISOString(),
    // 提醒文案：给作者看，措辞统一成"让好答案活得更久"
    reminder: input.reason || '这句话的时效可能已经过去了，可以补一句更新，让读到的人少走弯路。',
  };
}

// 对作者的一句话提示：保持中性，不说"纠错""打脸"
function authorNotice(patch) {
  if (!patch) return '';
  return '你有一条可选的更新建议：补齐当前情况后，这条回答会显示「已保鲜」。'
    + '原文不会被改动，只在句末追加一段带年份的补充。';
}

// "七年后再看"：让作者本人写一句，比任何自动解读都可信
function reframePrompt(publishedAt) {
  const months = require('./time-reading').ageMonths(publishedAt);
  if (months == null) return '';
  const years = Math.floor(months / 12);
  if (years < 1) return '';
  return `这篇写了 ${years} 年了。如果现在让你补一句「${years} 年后再看」，你会想说什么？`;
}

module.exports = { draftPatch, authorNotice, reframePrompt };
