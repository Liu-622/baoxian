'use strict';

const { guessProduct } = require('./verify');

const products = [
  [/cloudflare\s*r2/i, 'cloudflare r2'], [/cloudflare\s*workers/i, 'cloudflare'],
  [/amazon\s*s3/i, 'amazon s3'], [/google\s*drive/i, 'google drive'],
  [/visual\s*studio\s*code|\bvs\s*code\b/i, 'VS Code'],
  [/\bnotion\b/i, 'notion'], [/\bobsidian\b/i, 'obsidian'], [/\bfigma\b/i, 'figma'],
  [/\b(?:excel|vlookup|xlookup|index\s*\+\s*match)\b/i, 'excel'],
  [/印象笔记/i, '印象笔记'], [/\bslack\b/i, 'slack'],
  [/\bpicgo\b/i, 'picgo'], [/\bjsdelivr\b/i, 'jsdelivr'],
  [/\bprettier\b/i, 'prettier'], [/\beslint\b/i, 'eslint'], [/\bdocker\b/i, 'docker'],
  [/\bdify\b/i, 'dify'], [/\bsqlite\b/i, 'sqlite'], [/中国空间站|中国载人航天|天和核心舱/i, '中国载人航天'],
  [/\bDaVinci\s+Resolve\b|达芬奇(?:调色|剪辑)?/i, 'DaVinci Resolve'],
  [/\bpython\b/i, 'python'], [/\bnode(?:\.js|js)\b/i, 'node'], [/\bpostgresql\b/i, 'postgresql'],
  [/\bkubernetes\b/i, 'kubernetes'], [/\breact\b/i, 'react'], [/\bvue(?:\.js)?\b/i, 'vue'],
  [/\bnasa\b/i, 'nasa'],
  [/七牛云|七牛/i, 'qiniu'], [/阿里云|阿里oss?/i, 'aliyun'], [/腾讯云/i, 'tencent'],
  [/又拍云/i, 'upyun'], [/野草云/i, 'yecaoyun'],
  [/坚果云/i, 'nutstore'], [/飞书/i, 'feishu'], [/语雀/i, 'yuque'],
  [/\bgithub\b/i, 'github']
];

function mentions(text) {
  return products.flatMap(([pattern, name]) => [...text.matchAll(new RegExp(pattern.source, pattern.flags + 'g'))]
    .map((match) => ({ name, offset: match.index })))
    .sort((left, right) => left.offset - right.offset);
}

function hintForSentence(sentence, fallback, context, subject = '') {
  const text = String(sentence || '');
  const nearby = String(context || '').slice(-400);
  return mentions(text)[0]?.name || mentions(subject)[0]?.name
    || mentions(nearby).at(-1)?.name || fallback || guessProduct(text) || subject || '';
}

module.exports = { hintForSentence };
