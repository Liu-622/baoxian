// scripts/replay.mjs —— 用真实帖子把整条链路跑一遍，输出四态分布
// 用法: node scripts/replay.mjs [样本名] [--samples 样本文件] [--max-unverified 10]
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(decodeURIComponent(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))), '..');

// 载入 .env.local（与运行时同一套变量）
delete process.env.MODEL_API_KEY;
delete process.env.SEARCH_API_KEY;
const envPath = path.join(ROOT, '.env.local');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Z_][A-Z0-9_]*)\s*=(.*)$/);
    if (m && !process.env[m[1]]) {
      const value = m[2].trim();
      process.env[m[1]] = value.replace(/^(['"])(.*)\1$/, '$2');
    }
  }
}

const live = require(path.join(ROOT, 'server/live.js'));
const reading = require(path.join(ROOT, 'server/reading-review.js'));
const { sectionsFor } = require(path.join(ROOT, 'server/reading-sections.js'));
const { selectClaimsForArticle, extractClaimsGeneric } = require(path.join(ROOT, 'server/verify.js'));
const { withTimeout } = require(path.join(ROOT, 'server/with-timeout.js'));
const { VERDICTS } = require(path.join(ROOT, 'server/verdict.js'));

const args = process.argv.slice(2);
const thresholdFlag = args.indexOf('--max-unverified');
let threshold = null;
if (thresholdFlag >= 0) {
  const value = args[thresholdFlag + 1];
  if (!value || !/^\d+(?:\.\d+)?$/.test(value) || Number(value) > 100) {
    console.error('--max-unverified 需要 0 到 100 之间的百分数，如 10。');
    process.exit(2);
  }
  threshold = Number(value);
  args.splice(thresholdFlag, 2);
}
const samplesFlag = args.indexOf('--samples');
const filename = samplesFlag < 0 ? path.join(ROOT, 'scripts/samples.json') : args[samplesFlag + 1];
if (!filename) throw new Error('--samples 需要一个 JSON 文件路径');
const only = args.filter((_, i) => samplesFlag < 0 || (i !== samplesFlag && i !== samplesFlag + 1))[0];
const SAMPLES = JSON.parse(fs.readFileSync(filename, 'utf8'));
const { hintForSentence } = require(path.join(ROOT, 'server/product-hints.js'));
const { normalizeLinks, linksNear } = require(path.join(ROOT, 'server/claim-links.js'));
const BX_MAX = Number(process.env.BX_MAX_CLAIMS) || Infinity;

async function runOne(sample) {
  const article = sample.text;
  const sections = sectionsFor(article);
  const claims = [];
  const references = normalizeLinks(sample.links, sample.url);
  const seen = new Set();
  let rulesSections = 0;
  for (const section of sections) {
    let selected;
    try {
      selected = await withTimeout(selectClaimsForArticle(section.text, {
        context: section.context, title: sample.title, semantic: true,
        modelJudgeRaw: (sys, user) => live.modelJudgeRaw(sys, user, null, { timeout: 12000, maxTokens: 4500 })
      }), 13500, 'reading-section');
    } catch (e) { selected = { claims: extractClaimsGeneric(section.text), byRules: true }; }
    if (selected.byRules) rulesSections++;
    for (const local of selected.claims || []) {
      if (claims.length >= BX_MAX) break;
      const start = section.start + local.start;
      const key = String(local.subject || '').toLowerCase() + '|' + local.text.replace(/\s+/g, '');
      if (seen.has(key)) continue;
      seen.add(key);
      claims.push({ ...local, start, end: section.start + local.end,
        id: 'c' + claims.length, context: local.context || article.slice(Math.max(0, start - 450), start) });
    }
  }
  const t0 = Date.now();
  const out = [];
  let i = 0;
  const worker = async () => {
    while (i < claims.length) {
      const c = claims[i++];
      const input = { claimText: c.text, context: [sample.title, c.context || c.paragraph].filter(Boolean).join('\n'),
        reviewKind: c.review_kind, readingSummary: c.reading_summary, readingNote: c.reading_note,
        sourceUrl: sample.url || '', publishedAt: sample.publishedAt || '',
        lookup: c.lookup, semanticSelected: c.semantic_selected,
        articleLinks: linksNear(references, { index: c.start, text: c.text }),
        product: hintForSentence(c.text, '', c.context || c.paragraph || '', c.subject)
          || hintForSentence(sample.title || '', '', article.slice(0, 180)) };
      const s = Date.now();
      let r;
      try { r = await reading.review(input); }
      catch (e) { r = { result: 'ERROR', result_label: 'ERR:' + e.message.slice(0, 40) }; }
      out.push({ text: c.text, result: r.result, label: r.result_label, kind: r.review_kind || c.review_kind,
        reason: r.result_reason, fresh: r.claim_freshness && r.claim_freshness.score,
        summary: (r.shortExplanation || r.conclusion || '').slice(0, 60),
        ms: Date.now() - s, trace: (r.trace && (r.trace.materials || []).map((m) => m.url)) || [],
        diag: r.diagnostics && r.diagnostics.code,
        missing: r.diagnostics?.message });
    }
  };
  await Promise.all(Array.from({ length: 3 }, worker));
  return { claims: out, ms: Date.now() - t0, rulesSections, sections: sections.length };
}

const live0 = live;
if (!live0.liveAvailable()) {
  console.error('!! 模型或检索未就绪（.env.local 缺 key），这次结果不是真实核验率，不能用来验收');
  process.exit(2);
}
try {
  const probe = await live.modelJudgeRaw('仅输出 JSON {"ready":true}。', '回放接口检查', null,
    { timeout: 10000, maxTokens: 40 });
  if (probe?.ready !== true) throw new Error('model response failed preflight');
} catch {
  console.error('!! 模型接口未通过预检。请检查 .env.local 中的密钥、接口地址和模型名称，并确认网络连通。');
  process.exit(2);
}

const list = only ? SAMPLES.filter((s) => s.name === only) : SAMPLES;
if (!list.length) {
  console.error('没有符合条件的回放样本。');
  process.exit(2);
}
const notPassed = [];
for (const sample of list) {
  console.log('\n=== ' + sample.name + ' (' + sample.text.length + '字) ===');
  const { claims, ms, rulesSections, sections } = await runOne(sample);
  const total = claims.length;
  const noJudge = claims.filter((c) => c.reason === 'not_judged').length;
  const judgedTotal = total - noJudge;
  const tally = Object.fromEntries(Object.keys(VERDICTS).map((key) => [key, 0]));
  let errors = 0;
  for (const c of claims) {
    if (c.reason === 'not_judged') continue;
    if (Object.hasOwn(tally, c.result)) tally[c.result]++;
    else errors++;
  }
  const failed = tally.unverified + errors;
  for (const c of claims) {
    console.log(`[${c.label || '不判对错'}] fresh=${c.fresh} ${c.kind || ''} ${c.reason || ''} | ${c.text.slice(0, 90)}`);
    if (process.env.V) console.log('     →', c.diag || '', c.missing || c.summary, '|', (c.trace || []).join(' '));
  }
  const unverifiedRate = judgedTotal ? `${(tally.unverified / judgedTotal * 100).toFixed(1)}%` : '不适用';
  const failureRate = judgedTotal ? `${(failed / judgedTotal * 100).toFixed(1)}%` : '不适用';
  console.log(`-- 合计 ${total} 句 ${JSON.stringify(tally)} 不判对错 ${noJudge} 句，运行错误 ${errors} 句，暂未核实率=${unverifiedRate}`
    + ` | 应核 ${judgedTotal} 句，核验失败 ${failed} 句，核验失败率=${failureRate} 规则回退=${rulesSections}/${sections} 耗时=${(ms / 1000).toFixed(0)}s`);
  const missed = (sample.expected?.facts || []).filter((fact) => !claims.some((claim) => claim.reason !== 'not_judged' && claim.text.includes(fact)));
  const noise = (sample.expected?.noise || []).filter((text) => claims.some((claim) => claim.reason !== 'not_judged' && claim.text.includes(text)));
  if (sample.expected) {
    console.log(`-- 标注校验 漏选 ${missed.length}，误选 ${noise.length}`, JSON.stringify({ missed, noise }));
  }
  if (threshold !== null && (errors || missed.length || noise.length
    || (judgedTotal && tally.unverified * 100 > threshold * judgedTotal))) {
    notPassed.push(sample.name);
  }
}
if (threshold !== null) {
  console.log(notPassed.length ? `-- 未达标（≤ ${threshold}%） ${notPassed.join('、')}`
    : `-- 验收通过（≤ ${threshold}%） ${list.length} 篇`);
  if (notPassed.length) process.exitCode = 1;
}
