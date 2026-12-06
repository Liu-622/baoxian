import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const live = require('../server/live');
const claim = require('../server/claim');
const reading = require('../server/reading-review');
const { selectClaimsForArticle } = require('../server/verify');
const sources = require('../server/claim-sources');
const { normalizeLinks, linksNear } = require('../server/claim-links');

let passed = 0;
function check(condition, message) { assert.ok(condition, message); passed++; console.log('PASS', message); }
const references = normalizeLinks([
  { href: 'https://github.com/owner/previous', offset: 18 },
  { href: 'https://zhida.zhihu.com/search?q=tool', offset: 1250 },
  { href: 'https://docs.example.com/tool', offset: 1260 }
], 'https://www.zhihu.com/question/123');
check(references.length === 2 && linksNear(references, { index: 1220 })[0].host === 'docs.example.com',
  'article evidence follows original-text offsets and ignores Zhihu search links');
live.liveAvailable = () => true;
let calls = 0;
claim.verifyClaim = async () => { calls++; throw new Error('non-factual sentences must not be searched'); };
for (const kind of ['author_statement', 'opinion', 'interpretation']) {
  live.modelJudgeRaw = async () => ({ kind, summary: '作者说明这段原文。', reading_note: '' });
  const result = await reading.review({ claimText: '我们把自己的项目命名为 Super-agent。' });
  check(result.status === kind && result.externally_verified === false, kind + ' retains attribution without claiming verification');
  check(result.evidence[0].url === '' && result.evidence[0].quote.includes('Super-agent'), 'original text has no invented URL');
}
check(calls === 0, 'author statements, opinions and explanations do not trigger factual search');
live.modelJudgeRaw = async () => ({ kind: 'fact', summary: '原文说一个版本支持某功能。', reading_note: '使用前确认版本。' });
claim.verifyClaim = async () => ({ status: 'still_supported', evidence: [{ tier: 'secondary', quote: 'A reference passage', url: 'https://example.org/paper' }], revised: 'An unverified rewrite' });
const reference = await reading.review({ claimText: '这个版本支持该功能。' });
check(reference.status === 'reference_material' && !reference.externally_verified && !reference.revised, 'non-vendor material is shown as reference, never promoted to a confirmed update');
claim.verifyClaim = async () => ({ status: 'insufficient_evidence', evidence: [], error_code: 'no_fetch' });
const unresolved = await reading.review({ claimText: '这个版本支持该功能。', context: '在 2.0 版本之后加入。' });
check(unresolved.status === 'insufficient_evidence' && unresolved.result === 'unverified'
  && !unresolved.externally_verified && !unresolved.evidence.length && !unresolved.shortExplanation
  && unresolved.conclusion.includes('读取正文'), 'failed fetch stays an unresolved verification with a specific reason');
const partial = reading.unresolvedResult({ claimText: '目前没有内置的跨会话记忆。' }, {
  error_code: 'missing_condition', message: '内置支持情况尚不明确。',
  partial: { text: '2.0 版支持通过插件跨会话保存。' },
  evidence: [{ url: 'https://example.org/releases', quote: 'Version 2.0 supports memory via a plugin.', tier: 'official' }],
});
check(partial.result === 'unverified' && partial.conclusion === partial.partial.text
  && partial.missing_reason.includes('内置') && partial.evidence.length === 1,
'a cited partial result retains scope and does not promote the entire sentence');
// No reading gain -> the claim is skipped rather than padded with a restatement.
const noGain = await reading.review({ claimText: '今天天气不错。', reviewKind: 'opinion', readingSummary: '作者认为天气不错。', readingNote: '' });
check(noGain.status === 'no_gain' && !noGain.shortExplanation && noGain.skip_reason, 'claims without added reading value are skipped instead of restating the sentence');
const layered = await reading.review({ claimText: '我们把这套调度层称为 Super-agent，把真正执行的进程称为 Sub-agent。', reviewKind: 'author_statement', readingSummary: '作者把两件事分开命名。', readingNote: '' });
check(/Super-agent/.test(layered.shortExplanation) && /Sub-agent/.test(layered.shortExplanation) && layered.basis_label === '术语解释', 'layered naming is explained as two different tiers, not as synonyms');
const crossref = await reading.review({ claimText: '具体触发器规则见本文第八节。', reviewKind: 'opinion', readingSummary: '规则在别处。', readingNote: '' });
check(crossref.cross_ref && /第八节/.test(crossref.shortExplanation), 'cross-section references are surfaced as their own reading gain');
const noClaims = await selectClaimsForArticle('我们分享一下各自的个人学习经历。', { modelJudgeRaw: async () => ({ claims: [] }) });
check(noClaims.claims.length === 0 && !noClaims.byRules, 'an intentional empty model selection is not replaced with noisy rule matches');
const quote = 'Free for commercial use.';
const external = claim.verifySupport({ evidence_quote: quote, evidence_page: 0 }, [{ text: quote, tier: 'secondary', allow_reference: true }], 'Commercial use is free.');
check(external.ok, 'the reading policy permits a traceable non-vendor passage');
const strict = claim.verifySupport({ evidence_quote: quote, evidence_page: 0 }, [{ text: quote, tier: 'secondary' }], 'Commercial use is free.');
check(!strict.ok, 'legacy strict callers do not silently change evidence policy');
const stats = reading.summary([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { a: { status: 'opinion' }, b: { status: 'still_supported' }, c: { status: 'pending', pending: true } });
check(stats.context === 1 && stats.supported === 1 && stats.pending === 1 && !('unresolved' in stats), 'pending and contextual results are not counted as failed verifications');

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response('<main><article>Free plan header</article><section>' + 'Plan comparison text. '.repeat(15) + 'File uploads up to 5 MB</section></main>', { status: 200 });
  const page = await sources.fetchPage('https://example.org/pricing', null, live);
  check(page?.text.includes('File uploads up to 5 MB'), 'pricing headers cannot hide the main comparison table');
} finally { globalThis.fetch = originalFetch; }
const { sectionsFor } = require('../server/reading-sections');
const shortText = '这一段说明版本功能。';
const longText = Array.from({ length: 400 }, (_, i) => `第${i}段描述独立功能与操作条件。`).join('\n');
const shortSections = sectionsFor(shortText);
const longSections = sectionsFor(longText);
check(shortSections.length === 1 && longSections.length > 1, 'section count grows with article length');
check(longSections.every((s) => longText.slice(s.start, s.end) === s.text) && longSections.at(-1).end === longText.trimEnd().length, 'long article coverage reaches the final paragraph with exact offsets');
const dense = Array.from({ length: 12 }, (_, i) => `功能${i}的上限是${i + 1}GB。`).join('');
const denseResult = await selectClaimsForArticle(dense, { modelJudgeRaw: async (sys, user) => {
  const numbered = [...user.matchAll(/^\[(\d+)\] /gm)];
  return { claims: numbered.map((m) => ({ idx: Number(m[1]), types: [4], review_kind: 'fact', summary: '原文中的功能限制' })) };
}});
check(denseResult.claims.length > 6, 'dense sections retain more than six distinct values instead of deduplicating them');
const selectionText = '# 参数教程\r\n大家好，欢迎来看这篇文章。\r\n版本历史只保留 30 天。\r\nFigma 被 Adobe 收购了，据说以后会有很大改变。\r\n这一点是它和旧版最大的区别。';
const selection = await selectClaimsForArticle(selectionText, { modelJudgeRaw: async () => ({ claims: [] }) });
check(selection.claims.length === 2
  && selection.claims.some((item) => item.text === '版本历史只保留 30 天。')
  && selection.claims.some((item) => item.text === 'Figma 被 Adobe 收购了')
  && selection.claims.every((item) => selectionText.slice(item.start, item.end) === item.text),
  'clear facts survive an empty model response, exclude filler and predictions, and keep exact CRLF offsets');
const introductions = await selectClaimsForArticle('第二个是数据库。第三是同步速度。不过有两点要注意。', {
  modelJudgeRaw: async () => { throw new Error('Topic headings must be filtered before reaching the model'); }
});
check(introductions.claims.length === 0, 'standalone topic signposts are not verification candidates');
const atomicSource = '很多人问 Figma 免费版够不够用，我用自己的账号试了一下。Figma 可以导出 PNG、JPG、SVG、PDF，还能导出 2x 多倍图。GitHub 免费账户可以创建私有仓库。';
const atomic = await selectClaimsForArticle(atomicSource);
check(atomic.claims.length === 3 && atomic.claims.every((claim) => atomicSource.slice(claim.start, claim.end) === claim.text)
  && atomic.claims.every((claim) => !claim.text.includes('很多人问')),
  'independent tool capabilities retain exact spans without a personal lead-in');
const semanticSource = '每次读取允许两个副本，同时缓存默认保留 7 天。我觉得它很方便。';
const semantic = await selectClaimsForArticle(semanticSource, {
  semantic: true,
  modelJudgeRaw: async (system, prompt) => {
    const { sentences } = JSON.parse(prompt.split('\n').at(-1));
    const row = sentences.find(([, value]) => value.includes('缓存默认保留'));
    return { facts: [[row[0], 'Example Storage', 'cache retention 7 days', '缓存默认保留 7 天'],
      [row[0], 'Example Storage', 'cache retention 14 days', '缓存默认保留 14 天']] };
  }
});
check(semantic.claims.length === 1 && semantic.claims[0].text === '缓存默认保留 7 天'
  && semanticSource.slice(semantic.claims[0].start, semantic.claims[0].end) === semantic.claims[0].text
  && semantic.claims[0].lookup === 'cache retention 7 days' && !semantic.byRules,
  'semantic selection keeps exact spans and treats lookup terms separately from article text');
const noiseText = [
  '本指南旨在介绍默认保留 7 天的缓存配置。', 'CACHE_MAX_SIZE=100', '我去年试了 5 次免费版。',
  '产品官方也做了个宣传视频。', '补测里的绿色旗标和素材备注都成功写了进去。',
  '在 50fps 时间线上，把一个100帧的片段设为50%速度，读回的时长变成200帧。',
  '队列默认保留 7 天。',
].join('\n');
const cleaner = await selectClaimsForArticle(noiseText, { semantic: true,
  modelJudgeRaw: async (system, prompt) => ({ facts: JSON.parse(prompt.split('\n').at(-1)).sentences.map(([index]) => [index, '队列服务', 'retention days']) }) });
check(cleaner.claims.length === 1 && cleaner.claims[0].text === '队列默认保留 7 天。',
  'table examples, article promotion, and quantified personal history are skipped before evidence search');
const explicit = '9月8日该软件更新到21.1。版本历史只保留 30 天。我这次用了三个示例。';
const retained = await selectClaimsForArticle(explicit, { semantic: true, modelJudgeRaw: async () => ({ facts: [] }) });
check(retained.claims.length === 2
  && retained.claims.every(({ start, end, text }) => explicit.slice(start, end) === text && !text.startsWith('我')),
  'explicit public release dates and hard limits survive selector omission while personal tests stay out');
const freshnessCandidates = await selectClaimsForArticle(
  'Obsidian 用于商业用途时必须购买商业许可。DeepSeek Harness 直到现在也没有内置跨会话记忆。9月8日该软件更新到21.1。',
  { semantic: true, freshness: true, modelJudgeRaw: async () => ({ facts: [] }) }
);
check(freshnessCandidates.claims.length === 2
  && freshnessCandidates.claims.every((item) => /商业许可|跨会话记忆/.test(item.text)),
  'license and current feature constraints survive model omission without turning a historical release date into a freshness alert');
const mixedDocker = '你可以简单地把镜像理解为可执行程序。在这台机器上VM1占用2G内存。镜像打包后可以在任何环境中运行。';
const reviewableDocker = await selectClaimsForArticle(mixedDocker, {
  semantic: true, freshness: true,
  modelJudgeRaw: async (system, prompt) => ({
    facts: JSON.parse(prompt.split('\n').at(-1)).sentences.map(([idx]) => [idx, 'Docker', 'platform compatibility'])
  })
});
check(reviewableDocker.claims.length === 1 && reviewableDocker.claims[0].text.includes('任何环境'),
  'whole-article checks skip teaching metaphors and example numbers while retaining the actual portability promise');
const { hintForSentence } = require('../server/product-hints');
check(hintForSentence('如果你的 Excel 2019 可以用 XLOOKUP。', 'notion', '旧版 VLOOKUP。', '如果') === 'excel',
  'an explicit product name wins over an incorrect model hint');
check(!/待确认|证据不足/.test(reading.summary([{ id: 'x' }], { x: { status: 'reading_context' } }, { done: 1, total: 1 }).message), 'reading summary contains useful outcomes instead of failed-verification categories');
// ---- 时间解读：三层读法 / 断言分型 / 领域半衰期 / 补丁 ----
const timeReading = require('../server/time-reading');
const patchDraft = require('../server/patch-draft');
const trHard = timeReading.timeReading({ claimText: 'Notion 免费版最多上传 5MB 文件。', publishedAt: '2019-03', hasSource: true, status: 'changed' });
check(trHard.assertion === 'hard_fact' && trHard.judged_by_time === true, 'prices and limits are classified as hard facts that time can invalidate');
check(trHard.domain === 'price' && trHard.half_life_months === 12, 'price claims are scored against the shortest half-life');
check(!!trHard.then && !!trHard.change && !!trHard.today, 'a judged claim always carries the three time layers');
check(/写于 2019-03/.test(trHard.then) && !/距今约 \d+ 个月，?$/.test(trHard.then), 'the "then" layer reads as a date plus age, not a bare month count');
const trOpinion = timeReading.timeReading({ claimText: '我觉得这种方式更优雅。', publishedAt: '2019-03', hasSource: true });
check(trOpinion.judged_by_time === false && trOpinion.verdict === 'not_judged', 'opinions are never judged stale');
const trExp = timeReading.timeReading({ claimText: '我在那家公司做了三年，转岗很顺利。', publishedAt: '2019-03', hasSource: true });
check(trExp.assertion === 'experience' && trExp.judged_by_time === false, 'personal experience is labelled with a sample time instead of being judged');
const trSoft = timeReading.timeReading({ claimText: '2023 年国内知识付费市场规模约 1800 亿。', publishedAt: '2023-01', hasSource: true });
check(trSoft.assertion === 'soft_fact', 'industry statistics are soft facts even though they contain numbers');
const trPred = timeReading.timeReading({ claimText: '未来三年 AI 会取代一半的翻译岗位。', publishedAt: '2020-01', hasSource: true });
check(trPred.assertion === 'prediction' && trPred.judged_by_time === false, 'predictions become verification tracking, not verdicts');
const trNoSrc = timeReading.timeReading({ claimText: 'Notion 免费版最多上传 5MB 文件。', publishedAt: '2019-03', hasSource: false, status: 'changed' });
check(trNoSrc.verdict === 'pending_evidence', 'a claim without sources is marked pending instead of red');
const fresh = timeReading.freshnessScore([{ assertion: 'hard_fact', domain: 'price', status: 'changed', confidence: 1 }], '2019-03', new Date(2020, 2, 1));
check(fresh.score === 50 && fresh.formula.includes('100') && fresh.basis.includes('半衰期'), 'freshness drops to 50 after one half-life');
const freshUnknown = timeReading.freshnessScore([{ assertion: 'hard_fact', domain: 'price', status: 'unknown', confidence: 0 }], '2019-03');
check(freshUnknown.penalty === 0 && freshUnknown.score === null,
  'claims without confidence contribute nothing to the penalty, and an unjudged article gets no score at all instead of a fake 100');
const freshOk = timeReading.freshnessScore([{ assertion: 'hard_fact', domain: 'price', status: 'still_ok', confidence: 1 }], '2019-03');
check(freshOk.score === 100 && freshOk.judged === 1, 'a claim that was actually checked can score a full 100');
const freshMixed = timeReading.freshnessScore([
  { assertion: 'hard_fact', domain: 'common', status: 'changed', confidence: 1 },
  { assertion: 'hard_fact', domain: 'price', status: 'changed', confidence: 1 },
], '2025-01', new Date(2026, 0, 1));
const wOf = (r, d) => r.detail.find((x) => x.domain === d).weight;
check(wOf(freshMixed, 'price') === 0.5 && wOf(freshMixed, 'common') < 0.1 && freshMixed.score > 0,
  'the same 12 months decay a price claim faster than a common-sense claim');
const patch = patchDraft.draftPatch({ claimText: 'Notion 免费版最多上传 5MB 文件。', timeReading: trHard, publishedLabel: '2019-03', conclusion: '现在免费版单文件上限已提高。', latestWhere: 'https://www.notion.so/pricing' });
check(patch.style === 'inline_update' && patch.author_confirmed === false, 'patches are drafts that wait for the author, never rewrites');
check(patch.text.startsWith('2026 更新') && patch.text.includes('https://www.notion.so/pricing'), 'a patch is dated, appended, and points at the current source');
check(!/错误|纠错|打脸|治理/.test(patchDraft.authorNotice(patch)), 'author-facing wording avoids correction language');
check(/7 年后再看/.test(patchDraft.reframePrompt('2019-03')), 'authors are invited to write their own "7 years later" line');
// ---- 四态收敛：对外只讲四种结论 ----
const verdict = require('../server/verdict');
const detail = require('../server/verdict-detail');
check(verdict.toVerdict({ status: 'still_supported', verified: true, hasEvidence: true }) === 'still_valid', 'a verified, still-supported claim reads as 今天仍适用');
check(verdict.toVerdict({ status: 'confirmed_change', verified: true, hasEvidence: true }) === 'no_longer_valid', 'a verified change reads as 今天已不适用');
check(verdict.toVerdict({ status: 'conditional_change', verified: true, hasEvidence: true }) === 'conditional', 'a conditional change reads as 取决于条件');
check(verdict.toVerdict({ status: 'confirmed_change', verified: true, hasEvidence: false }) === 'unverified', 'a model verdict cannot become a change alert without a cited source');
check(verdict.toVerdict({ status: 'confirmed_change', verified: false }) === 'unverified', 'any claim without sources falls back to 暂未核实');
check(verdict.toVerdict({ status: 'still_supported', verified: true, judged: false }) === null, 'opinions and experiences have no verification verdict');
const experienceOnly = reading.contextualResult({ claimText: '我在那家公司做了三年，转岗很顺利。', publishedAt: '2025-01' });
check(experienceOnly.result === null && experienceOnly.result_reason === 'not_judged'
  && experienceOnly.claim_freshness.score === null, 'personal experiences are not counted as unresolved or freshness-scored');
check(reading.summary([{ id: 'personal' }], { personal: experienceOnly }, { done: 1, total: 1 }).results.unverified === 0,
  'unjudged cards are excluded from article verification totals');
const mixed = reading.summary([{ id: 'change' }, { id: 'unknown' }, { id: 'partial' }], {
  change: { result: 'no_longer_valid' }, unknown: unresolved, partial,
}, { done: 1, total: 1 });
check(mixed.message.includes('1 处需按当前资料调整'), 'an applicability finding leads the article summary');
check(!mixed.message.includes('暂未核实') && mixed.scope.includes('另有 2 项'), 'unresolved facts appear as one coverage count');
const timeout = reading.unresolvedResult({ claimText: '当前只支持网页版。' }, { error_code: 'timeout' });
const allTimeout = reading.summary([{ id: 'one' }, { id: 'two' }], { one: timeout, two: timeout });
check(allTimeout.message === '本次联网核验超时，可重试。' && !allTimeout.scope,
  'a timed-out article shows a single retry message without claiming no changes');
check(!reading.summary([], {}, { failedSections: 1 }).message.includes('没有筛出'), 'selector fallback does not claim full coverage');
check(timeReading.assertionOf('Figma 的组件库在免费版里是可以用的，但你没法把共享组件库发布给整个团队用。').judged,
  'Figma library and publishing restrictions are checkable');
check(timeReading.assertionOf('如果你的 Excel 是 2019 版本或者 Microsoft 365 订阅版，可以直接用 XLOOKUP。').judged,
  'Excel function availability is checkable even when phrased conditionally');
check(Object.keys(verdict.LABELS).length === 4, 'the public result set has exactly four states, no legacy names leak through');

// 每种结果只给该给的内容
check(verdict.sectionsFor('still_valid').join() === 'reading', '今天仍适用 only needs the reading summary');
check(verdict.sectionsFor('no_longer_valid').includes('latest'), '今天已不适用 must carry the current conclusion');
check(verdict.sectionsFor('conditional').includes('conditions'), '取决于条件 must spell out the conditions');
check(verdict.sectionsFor('unverified').includes('channels'), '暂未核实 must tell readers where to verify by hand');

const conds = detail.conditionsFor('price');
check(conds.length >= 2 && conds.every((c) => c.if && c.then), 'conditions come as if/then branches, not a single vague sentence');
const chans = detail.channelsFor('price', 'https://example.org/a');
check(chans.length >= 3 && chans.some((c) => c.url), 'verification channels name concrete destinations and include the original link');

// 两个保鲜度
const cf = timeReading.claimFreshness({ assertion: 'hard_fact', domain: 'price', publishedAt: '2019-03' }, new Date(2021, 2, 1));
check(cf.label === '原句保鲜度' && cf.score === 25, 'two half-lives leave one quarter of the original freshness');
check(timeReading.claimFreshness({ assertion: 'hard_fact', domain: 'price' }).score === null, 'an unknown publication date has no original freshness score');
// 当月任何一天都算"本月刚写"，不该被月末边界算成一个月
const cfNew = timeReading.claimFreshness({ assertion: 'hard_fact', domain: 'price', publishedAt: '2026-11' },
  new Date(2026, 10, 1));
check(cfNew.score === 100, 'a brand-new claim scores full freshness');
const cfOpinion = timeReading.claimFreshness({ assertion: 'opinion', domain: 'common', publishedAt: '2019-03' });
check(cfOpinion.score === null, 'opinions get no freshness score at all');
const lf = timeReading.latestFreshness({ text: '现在上限提高了', date: '' }, 'price');
check(lf.label === '最新结论保鲜度' && lf.score === 100, 'a freshly verified conclusion starts at full freshness');

// 每个半衰期都有取值解释
const why = timeReading.HALF_LIFE_WHY;
check(Object.keys(why).length === Object.keys(timeReading.HALF_LIFE_MONTHS).length,
  'every half-life has an explanation, none is left as a bare number');
check(Object.entries(why).every(([k, v]) => v.months === timeReading.HALF_LIFE_MONTHS[k] && v.why.length > 40 && v.basis.length > 20),
  'each explanation states why the value is what it is, and stays in sync with the actual number');
console.log(`${passed} reading regression checks passed`);
