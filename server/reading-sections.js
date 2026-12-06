'use strict';

const { __diag } = require('./verify');

// 片段切分只影响请求大小和进度，不决定结论数量。
// 关键约束：每个片段都必须结束在完整句子之后。片段末尾挂半句话时，
// 模型会基于残句选句，偏移映射回全文就是残缺句子，解释也就对不上原文。
function sectionsFor(article, size = 1800) {
  const sentences = __diag.cutSentences(article);
  const sections = [];
  let start = null;

  function push(from, to) {
    const text = article.slice(from, to);
    if (!text.trim()) return;
    sections.push({ start: from, end: to, text,
      context: article.slice(Math.max(0, from - 500), from) });
  }

  for (const sentence of sentences) {
    if (start === null) start = sentence.rawStart;
    // 加完这一句后若超出容量，就在这句的末尾收尾，从下一句重新开始
    if (sentence.rawEnd - start >= size && sentence.rawStart > start) {
      push(start, sentence.rawEnd);
      start = null;
      continue;
    }
    // 单句本身就超过容量：按容量切开，切点仍落在字符边界上（无标点的长段落也要读完）
    if (sentence.rawEnd - sentence.rawStart > size) {
      let from = sentence.rawStart;
      while (sentence.rawEnd - from > size) {
        push(from, from + size);
        from += size;
      }
      start = from;
    }
  }
  // 收尾：最后一段可能不足 size，但一定从句子开头开始
  if (start !== null && start < article.length) push(start, article.length);
  return sections;
}

module.exports = { sectionsFor };
