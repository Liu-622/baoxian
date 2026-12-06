#!/usr/bin/env node
/**
 * 单句核验回归测试（不联网）
 *   node scripts/check-claim.mjs
 *
 * 只测本地可判定、不需要模型和检索的部分：
 *   1) 主张分类：哪些句子该被拒/该被接收
 *   2) 断句：路径、URL、版本号、小数不能断
 *   3) 检索词规划：否定词、条件词、价格类是否带对年份
 *   4) 缓存：同句第二次命中缓存、forceRefresh 绕过、不同产品不串用
 *   5) 失败降级：未配置模型时给「证据不足」而不是假装通过
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const claim = require(path.join(here, '..', 'server', 'claim.js'));
const { verifyClaim, classifyClaim, planQueries, STATUS, ERROR_CODE, _cache } = claim;

let pass = 0,
  fail = 0;
const rows = [];
function ok(name, cond, detail = '') {
  if (cond) {
    pass++;
    rows.push(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    fail++;
    rows.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`);
  }
}
function head(t) {
  rows.push(`\n${t}`);
}

// ---------- 1. 主张分类 ----------
head('1. 主张分类（classifyClaim）');
const rejectCases = [
  ['', '空句'],
  ['。', '纯标点'],
  ['哈哈哈', '无信息量'],
];
for (const [t, why] of rejectCases) {
  const r = classifyClaim(t);
  ok(`拒收：${why}（"${t}"）`, r.ok === false, r.code);
}
const acceptCases = [
  'Obsidian 商用必须购买商业授权。',
  'VS Code 的默认安装目录是 C:\\Games\\Fortnite。',
  'Sync 的价格是每月 5 美元。',
  'Notion 免费版最多 5 个人协作。',
];
// 主观句不再本地拒收：放行后由模型读正文判断（否则用户看到的是"点了没反应"）
ok('主观句不再本地拒收（交给模型判定）', classifyClaim('我觉得这个软件挺好用的。').ok === true);

for (const t of acceptCases) {
  const r = classifyClaim(t);
  ok(`接收：${t}`, r.ok === true, r.code || 'ok');
}

// ---------- 2. 断句 ----------
head('2. 断句规则（不在路径/URL/版本号/小数中间切开）');
function sent(full, at) {
  const END = /[。！？；\n]/;
  const isAbbrev = (t, i) => {
    const ch = t[i], prev = t[i - 1] || '', next = t[i + 1] || '';
    if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) return true;
    if (ch === ':' && next === '/') return true;
    if (ch === '/' && (prev === '/' || prev === ':')) return true;
    if (ch === '\\' && /[A-Za-z]/.test(prev)) return true;
    if (ch === ':' && /[A-Za-z]/.test(prev) && /[\\/]/.test(next)) return true;
    return false;
  };
  let s = at, e = at;
  while (s > 0) { const c = full[s - 1]; if (END.test(c) && !isAbbrev(full, s - 1)) break; s--; }
  while (e < full.length) { const c = full[e]; if (END.test(c) && !isAbbrev(full, e)) { e++; break; } e++; }
  return full.slice(s, e).trim();
}
const cut1 = 'VS Code 的默认安装目录是 C:\\Games\\Fortnite，装完去那找启动程序。';
ok('含反斜杠路径不被切断', sent(cut1, 25).includes('C:\\Games\\Fortnite'), sent(cut1, 25));
const cut2 = '文档见 https://code.visualstudio.com/docs/setup/windows 这一页。';
ok('含 URL 不被切断', sent(cut2, 30).includes('https://'), sent(cut2, 30));
const cut3 = '最新版本是 v1.2.3，比以前稳定。';
ok('语义在逗号处成句、版本号保留', sent(cut3, 12).includes('v1.2.3'), sent(cut3, 12));
const cut4 = '价格从 3.8 美元涨上去了。';
ok('小数不断开', sent(cut4, 8).includes('3.8'), sent(cut4, 8));

// ---------- 3. 检索词规划 ----------
head('3. 检索词规划（planQueries）');
const q1 = planQueries('Obsidian 商用必须购买商业授权。', '');
const qText = JSON.stringify(q1);
ok('规划出至少 1 条检索词（有产品名才拼官方词组合）', Array.isArray(q1) && q1.length >= 1, `${q1.length} 条`);
// 产品名由模型从原句抽取；抽取前不应凭空拼一个错的产品名
ok('检索词用原句关键词而非臆测产品名',
  !/fortnite|notion/i.test(qText), qText.slice(0, 120));
const q2 = planQueries('Sync 的价格是每月 5 美元。', '');
ok('价格类检索词包含原句本身，不会退化成空',
  Array.isArray(q2) && q2.length >= 1 && q2.some((x) => String(x).includes('Sync')),
  JSON.stringify(q2).slice(0, 160));

// ---------- 4. 缓存与降级 ----------
head('4. 缓存隔离与失败降级（verifyClaim）');
_cache.clear();
const a = await verifyClaim({ claimText: 'Obsidian 商用必须购买商业授权。', product: 'Obsidian', requestId: 't1' });
ok('第一次调用有明确四态之一', Object.values(STATUS).includes(a.status), `${a.status} / ${a.error_code || '-'}`);
ok('证据条数不为负数', Array.isArray(a.evidence), `${(a.evidence || []).length} 条`);

if (a.error_code !== ERROR_CODE.NO_MODEL) {
  const b = await verifyClaim({ claimText: 'Obsidian 商用必须购买商业授权。', product: 'Obsidian', requestId: 't2' });
  ok('同句第二次命中缓存', b.source_mode === 'cache', b.source_mode || '-');
  ok('缓存命中不谎报「本次联网」', b.source_mode === 'cache', b.source_mode || '-');

  const c = await verifyClaim({ claimText: 'Obsidian 商用必须购买商业授权。', product: 'Obsidian', requestId: 't3', forceRefresh: true });
  ok('forceRefresh 绕过缓存', c.source_mode !== 'cache', c.source_mode || '-');

  _cache.clear();
  const d = await verifyClaim({ claimText: 'Notion 免费版最多 100 个块。', product: 'Notion', requestId: 't4' });
  const e = await verifyClaim({ claimText: 'Obsidian 商用必须购买商业授权。', product: 'Obsidian', requestId: 't5' });
  ok('不同产品不串用缓存', e.source_mode !== 'cache' || e.claim_text.includes('Obsidian'),
    `${d.source_mode} -> ${e.source_mode}`);
} else {
  rows.push('  ⏭️ 未配置模型/检索，跳过缓存用例（服务端 env 未加载时属预期）');
}

const empty = await verifyClaim({ claimText: '', requestId: 't6' });
ok('空句返回证据不足 + no_claim', empty.status === STATUS.INSUFFICIENT && empty.error_code === ERROR_CODE.NO_CLAIM,
  `${empty.status}/${empty.error_code}`);
ok('空句不编造依据', (empty.evidence || []).length === 0, `${(empty.evidence || []).length} 条`);

console.log(rows.join('\n'));
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
