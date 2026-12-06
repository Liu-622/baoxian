import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizeLinks, linksNear, cleanUrl } = require('../server/claim-links');

let passed = 0;
function check(cond, msg) { assert.ok(cond, msg); passed++; console.log('PASS', msg); }

const base = 'https://www.zhihu.com/question/1/answer/3';
const raw = [
  { href: 'https://github.com/openai/whisper', text: '仓库', offset: 200, paragraphText: '权重和代码开源在 GitHub' },
  { href: '/question/1/answer/2', text: '另一个回答', offset: 100 },
  { href: 'https://www.zhihu.com/people/abc', text: '作者主页', offset: 0 },
  { href: 'https://github.com/openai/whisper?utm_source=zhihu&spm=abc', text: '同一个仓库', offset: 200 },
  { href: 'javascript:void(0)', text: '空链接' },
  { href: 'https://arxiv.org/abs/2212.04356', text: '论文', offset: 900, paragraphText: '实验附录' },
];
const links = normalizeLinks(raw, base);
check(links.length === 2, 'site navigation, duplicates and tracking variants are dropped');
check(links.every((l) => /^https?:/.test(l.url)), 'only http(s) links survive');
check(!links.some((l) => /utm_source|spm=/.test(l.url)), 'tracking parameters are stripped from the stored URL');
check(links.some((l) => l.url === 'https://github.com/openai/whisper'), 'the author repository keeps its canonical address');
check(typeof links[0].offset === 'number' && links[0].paragraphText, 'each link keeps its original-text offset and paragraph text');

const near = linksNear(links, { index: 220, text: '权重和代码开源在 GitHub' });
check(near.length > 0 && near[0].url === 'https://github.com/openai/whisper', 'the nearby link with matching paragraph content ranks first');
check(near.map((l) => l.url).at(-1) === 'https://arxiv.org/abs/2212.04356', 'a far-away link is ranked last');
check(linksNear(links, { index: 220, text: '完全不相关的一句话' }).length >= 0, 'an unrelated sentence does not crash matching');
check(linksNear([], { index: 0, text: 'x' }).length === 0, 'no links means no fabricated source');
check(cleanUrl('ftp://example.org/x', base) === '', 'non-http protocols are rejected');

// 只收当前回答：传给服务的链接里不应含站内其他回答
check(!links.some((l) => /\/answer\/2/.test(l.url)), 'other answers under the same question are not collected');
console.log(`${passed} link checks passed`);
