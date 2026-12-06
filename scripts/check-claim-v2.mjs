#!/usr/bin/env node
/**
 * 单句核验回归（第二轮）：完全离线，不联网
 *   node scripts/check-claim-v2.mjs
 *
 * 覆盖导师验收第二轮提出的 6 个问题中可离线判定的部分：
 *   P1 缓存串上下文 / requestId 串请求 / forceRefresh / 失败不缓存 / 在途合并 / finally 不误删
 *   P2 引文存在 ≠ 判词成立（相关性闸、否定/数字/周期/安装方式、多主张逐项、异常 JSON）
 *   P3 上下文与来源链接贯通（上下文进缓存键、进判定输入）
 * 做法：给 server/live.js 打桩（假检索 + 假模型），跑真实 verifyClaim 全链路。
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const live = require(path.join(root, 'server', 'live.js'));
const claim = require(path.join(root, 'server', 'claim.js'));
const { verifyClaim, STATUS, ERROR_CODE, cacheKey, checkRelevance, _cache, _inflight } = claim;

let pass = 0, fail = 0;
const rows = [];
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; rows.push(`  ✅ ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; rows.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
};
const head = (t) => rows.push(`\n${t}`);

// ---------- 桩：假检索 + 假模型 ----------
const NOTION_PRICING = [
  'Free $0 per seat / month For individuals to organize personal projects and life.',
  'Business $24 per seat / month For teams to collaborate and manage projects.',
  'External guest limit 10 on the Free plan.',
  'Enterprise $0 per seat / month For large organizations with advanced controls.'
].join(' ');

let modelCalls = 0;
let modelQueue = [];      // 逐次返回的判定 JSON
let modelDelay = 0;
function resetStubs() {
  modelCalls = 0;
  modelQueue = [];
  modelDelay = 0;
}

live.liveAvailable = () => true;
live.officialDomainsFor = (name) => (String(name).toLowerCase().includes('notion') ? ['notion.com'] : []);
live.sourceTier = (url, product) =>
  /notion\.(com|so)/i.test(String(url)) ? 'official' : 'secondary';
live.webSearch = async () => ([
  { url: 'https://www.notion.com/pricing', title: 'Notion Pricing', text: NOTION_PRICING }
]);
live.fetchDocText = async () => NOTION_PRICING;
live.fetchClaimPage = async (url) => ({ url, title: 'Notion Pricing', text: NOTION_PRICING });
live.fetchOfficialPages = async () => ([]);
live.modelJudgeRaw = async (sys, user) => {
  modelCalls++;
  // planQueriesSmart 也走 modelJudgeRaw：系统提示里带"检索助手"时返回检索规划
  if (String(sys).includes('检索助手')) {
    return { product: 'Notion', site: 'notion.com', keywords: ['pricing', 'free plan'], query: 'notion pricing free plan' };
  }
  if (modelDelay) await new Promise((r) => setTimeout(r, modelDelay));
  const next = modelQueue.shift();
  if (next === '__THROW__') throw new Error('mock model down');
  if (next === '__BADJSON__') return {};        // 异常 JSON：模型返回空对象
  return next || {
    status: 'supported',
    conclusion: '默认结论',
    evidence_quote: 'Free $0 per seat / month',
    evidence_page: 0
  };
};

const base = {
  claimText: '这个版本可以免费使用。',
  product: 'Notion',
  answerId: 'ans-1'
};

// ---------- P1：缓存与 requestId ----------
head('P1-1 缓存键必须包含上下文（防止串上下文）');
ok('同句不同上文 → 键不同',
  cacheKey({ ...base, context: '个人版' }) !== cacheKey({ ...base, context: '商业版' }));
ok('同句不同条件 → 键不同',
  cacheKey({ ...base, condition: '年付' }) !== cacheKey({ ...base, condition: '月付' }));
ok('同句不同来源页 → 键不同',
  cacheKey({ ...base, sourceUrl: 'https://a' }) !== cacheKey({ ...base, sourceUrl: 'https://b' }));
ok('同句不同发表时间 → 键不同',
  cacheKey({ ...base, publishedAt: '2020-01-01' }) !== cacheKey({ ...base, publishedAt: '2025-01-01' }));
ok('空格/大小写差异归一到同一键',
  cacheKey({ claimText: '  Free  Plan ', context: 'X' }) === cacheKey({ claimText: 'free plan', context: 'x' }));

head('P1-2 实际调用：个人版与商业版不能互相命中');
resetStubs(); _cache.clear(); _inflight.clear();
modelQueue = [
  { status: 'supported', conclusion: '个人版免费', evidence_quote: 'Free $0 per seat / month', evidence_page: 0 },
  { status: 'supported', conclusion: '商业版免费', evidence_quote: 'Business $24 per seat / month', evidence_page: 0 }
];
const r1 = await verifyClaim({ ...base, context: 'Notion 个人版（Personal）', requestId: 'CALLER-A' });
const r2 = await verifyClaim({ ...base, context: 'Notion 商业版（Business）', requestId: 'CALLER-B' });
ok('第一次走实时', r1.source_mode === 'live', r1.source_mode);
ok('第二次不同上文没有命中缓存', r2.source_mode !== 'cache', r2.source_mode);
ok('两次结论不串用', r1.conclusion !== r2.conclusion, `${r1.conclusion} / ${r2.conclusion}`);

head('P1-3 requestId 每个调用者各拿各的');
ok('两次调用 requestId 不同', r1.requestId !== r2.requestId, `${r1.requestId} vs ${r2.requestId}`);
ok('requestId 不是调用方传进来的值（服务端自生成）', r1.requestId !== 'CALLER-A', r1.requestId);
ok('调用方 id 单独保留，便于对日志', r1.caller_request_id === 'CALLER-A' && r2.caller_request_id === 'CALLER-B');

head('P1-4 同句同上文：第二次命中缓存，但仍给本次 requestId');
const r3 = await verifyClaim({ ...base, context: 'Notion 个人版（Personal）', requestId: 'CALLER-A2' });
ok('命中缓存并如实标记', r3.source_mode === 'cache', r3.source_mode);
ok('缓存命中也返回本次 requestId', r3.requestId !== r1.requestId, r3.requestId);
ok('缓存命中附带缓存时间', !!r3.cache_at, r3.cache_at || '-');

head('P1-5 forceRefresh 真绕过缓存');
resetStubs();
modelQueue = [{ status: 'supported', conclusion: '刷新后结论', evidence_quote: 'Free $0 per seat / month', evidence_page: 0 }];
const r4 = await verifyClaim({ ...base, context: 'Notion 个人版（Personal）', forceRefresh: true });
ok('forceRefresh 重新联网', r4.source_mode === 'live', r4.source_mode);
ok('forceRefresh 确实调用了模型', modelCalls > 0, `${modelCalls} 次`);

head('P1-6 失败结果不长期缓存');
resetStubs(); _cache.clear(); _inflight.clear();
modelQueue = ['__THROW__'];
const f1 = await verifyClaim({ ...base, context: '失败用例', forceRefresh: true });
ok('模型失败给出证据不足', f1.status === STATUS.INSUFFICIENT, `${f1.status}/${f1.error_code}`);
const f2 = await verifyClaim({ ...base, context: '失败用例' });
ok('失败结果第二次不命中缓存', f2.source_mode !== 'cache', f2.source_mode);

head('P1-7 在途合并与 finally 不误删');
resetStubs(); _cache.clear(); _inflight.clear();
modelDelay = 60;
const [m1, m2] = await Promise.all([
  verifyClaim({ ...base, context: '并发合并', requestId: 'M1' }),
  verifyClaim({ ...base, context: '并发合并', requestId: 'M2' })
]);
// 规划调用不计入：modelCalls 由桩累加，规划与判定都走 modelJudgeRaw，这里只约束判定次数
ok('并发同句只调用一次判定模型（在途合并生效）', modelCalls <= 2, `model 调用 ${modelCalls} 次（含一次检索规划）`);
ok('合并的两个请求各有自己的 requestId', m1.requestId !== m2.requestId, `${m1.requestId} / ${m2.requestId}`);
ok('合并结果标记如实', m2.merged === true || m2.source_mode === 'coalesced', `${m2.merged}/${m2.source_mode}`);
ok('在途表已清空（finally 正确删除）', _inflight.size === 0, `size=${_inflight.size}`);

// ---------- P2：引文相关性 ----------
head('P2-1 相关性闸：引文只证明相邻说法时不能判 supported');
const relCases = [
  ['个人版可以免费无限创建区块。', 'Free $0 per seat / month for individuals.', false, '免费≠区块不限'],
  ['免费版最多 10 个访客。', 'External guest limit 10', true, '数字与范围都对上'],
  ['免费版最多 100 个访客。', 'External guest limit 10', false, '数字不符'],
  ['Sync 每月 5 美元。', 'Sync costs $5 per month.', true, '周期一致'],
  ['Obsidian 不需要联网即可使用。', 'Obsidian works offline and syncs when connected.', false, '否定未覆盖'],
  ['用 ZIP 包免安装。', 'Download the ZIP and run it without installing.', true, '安装方式一致']
];
for (const [c, q, want, why] of relCases) {
  const r = checkRelevance(c, q);
  ok(`${why}：${c}`, r.ok === want, r.ok ? 'pass' : `miss ${JSON.stringify(r.misses)}`);
}

head('P2-2 端到端：引文存在但相关性不足 → 降级证据不足');
resetStubs(); _cache.clear(); _inflight.clear();
modelQueue = [{
  status: 'supported',
  conclusion: '个人版免费',
  claims: [],
  evidence_quote: 'Free $0 per seat / month',
  evidence_page: 0
}];
const e1 = await verifyClaim({
  claimText: '个人版可以免费无限创建区块。', product: 'Notion',
  context: 'Notion 个人版', answerId: 'ans-block', forceRefresh: true
});
ok('判词为 insufficient 而非 still_supported', e1.status === STATUS.INSUFFICIENT, `${e1.status}/${e1.error_code}`);
ok('给出为何不可用的原因', /未覆盖|没有覆盖/.test(e1.message || ''), (e1.message || '').slice(0, 60));

head('P2-3 多主张句：任一项无依据 → 整句不给确定结论');
resetStubs(); _cache.clear(); _inflight.clear();
modelQueue = [{
  status: 'supported',
  conclusion: '两项都成立',
  evidence_quote: 'Free $0 per seat / month',
  evidence_page: 0,
  claims: [
    { part: '个人版免费', status: 'supported', conclusion: '免费', evidence_quote: 'Free $0 per seat / month', evidence_page: 0 },
    { part: '个人版不限区块', status: 'supported', conclusion: '不限', evidence_quote: 'Free $0 per seat / month', evidence_page: 0 }
  ]
}];
const e2 = await verifyClaim({
  claimText: '个人版免费，而且不限区块数量。', product: 'Notion',
  context: 'Notion 个人版', answerId: 'ans-multi', forceRefresh: true
});
ok('多主张有一项虚 → 整句证据不足', e2.status === STATUS.INSUFFICIENT, `${e2.status}/${e2.error_code}`);
ok('指出是哪一项缺依据', /不限区块/.test(e2.message || ''), (e2.message || '').slice(0, 70));
ok('claims 逐项带上是否覆盖', Array.isArray(e2.claims) && e2.claims.length === 2
  && e2.claims.some((c) => c.covered === false), JSON.stringify((e2.claims || []).map((c) => c.covered)));

head('P2-4 异常 JSON 可控降级');
resetStubs(); _cache.clear(); _inflight.clear();
modelQueue = ['__BADJSON__'];
const e3 = await verifyClaim({ ...base, context: '异常JSON', forceRefresh: true });
ok('模型返回空对象 → 证据不足，不崩溃', e3.status === STATUS.INSUFFICIENT, `${e3.status}/${e3.error_code || '-'}`);
ok('不编造证据', (e3.evidence || []).length === 0, `${(e3.evidence || []).length} 条`);

head('P2-5 history / revised 必须绑定依据');
resetStubs(); _cache.clear(); _inflight.clear();
modelQueue = [{
  status: 'supported', conclusion: '仍适用',
  evidence_quote: 'Free $0 per seat / month', evidence_page: 0,
  history: '官方 2023 年曾调整过免费额度。',   // 无 release notes 页面支撑
  revised: ''
}];
const e4 = await verifyClaim({ ...base, context: '历史无据', forceRefresh: true });
ok('无官方变更文档时 history 被清空', !e4.history, e4.history || '(空)');
ok('同时标记 history_unverified', e4.history_unverified === true, String(e4.history_unverified));

// ---------- P3：上下文与来源贯通 ----------
head('P3-1 sourceUrl / publishedAt 进入判定输入与结果');
resetStubs(); _cache.clear(); _inflight.clear();
let seenUser = '';
const origJudge = live.modelJudgeRaw;
live.modelJudgeRaw = async (sys, user) => {
  if (String(sys).includes('检索助手')) return { product: 'Notion', site: 'notion.com', keywords: ['pricing'], query: 'notion pricing' };
  seenUser = String(user);
  return { status: 'supported', conclusion: '仍适用', evidence_quote: 'Free $0 per seat / month', evidence_page: 0 };
};
const p3 = await verifyClaim({
  claimText: '个人版免费。', product: 'Notion', context: '这一段在讲个人版套餐',
  sourceUrl: 'https://zhuanlan.zhihu.com/p/123', publishedAt: '2021-05-01',
  answerId: 'ans-src', forceRefresh: true
});
live.modelJudgeRaw = origJudge;
ok('判定输入里带上句子所在网页', seenUser.includes('zhuanlan.zhihu.com/p/123'));
ok('判定输入里带上教程发表日期', seenUser.includes('2021-05-01'));
ok('判定输入里带上上下文', seenUser.includes('这一段在讲个人版套餐'));
ok('结果里回显 source_url', p3.source_url === 'https://zhuanlan.zhihu.com/p/123', p3.source_url || '-');
ok('当下适用性与发布日分开表达',
  p3.applicability && p3.applicability.tutorial_published_at === '2021-05-01'
  && p3.applicability.as_of !== '2021-05-01',
  JSON.stringify(p3.applicability || {}));


// ---------- 超时：底层请求必须被真正取消 ----------
head('P4-1 超时后底层请求被取消（不是只让界面停止等待）');
{
  const past = process.env.CLAIM_TIMEOUT_MS;
  process.env.CLAIM_TIMEOUT_MS = '120';
  const origDirect = live.fetchClaimPage;
  live.fetchClaimPage = async () => { await new Promise(r => setTimeout(r, 600)); return null; };
  const origNew = live.newAbortScope;
  const origAbort = live.abortScope;

  let createdScopes = 0;
  let destroyed = 0;
  live.newAbortScope = () => {
    createdScopes++;
    const sc = new Set();
    sc.add({ destroy() { destroyed++; } });
    return sc;
  };
  live.abortScope = (sc) => {
    if (!sc) return 0;
    let n = 0;
    for (const r of sc) { try { r.destroy(); n++; } catch (e) {} }
    sc.clear();
    return n;
  };
  live.webSearch = async () => { await new Promise((r) => setTimeout(r, 600)); return []; };
  live.modelJudgeRaw = async (sys) => {
    if (String(sys).includes('检索助手')) {
      return { product: 'Notion', site: 'notion.com', keywords: ['x'], query: 'x' };
    }
    return {};
  };
  _cache.clear(); _inflight.clear();
  const t0 = Date.now();
  const tl = await verifyClaim({ claimText: '这个版本可以免费使用。', product: 'Notion', context: '超时用例', forceRefresh: true });
  const ms = Date.now() - t0;
  ok('超时后立刻返回，不等满底层耗时', ms < 500, ms + 'ms');
  ok('返回 timeout 错误码', tl.error_code === ERROR_CODE.TIMEOUT, tl.error_code || '-');
  ok('创建了取消作用域', createdScopes >= 1, createdScopes + ' 个');
  ok('作用域里的在途请求被 destroy', destroyed >= 1, destroyed + ' 个');

  live.fetchClaimPage = origDirect;
  live.newAbortScope = origNew;
  live.abortScope = origAbort;
  if (past == null) delete process.env.CLAIM_TIMEOUT_MS;
  else process.env.CLAIM_TIMEOUT_MS = past;
}

head('P5 跨语言同义证据与个人经历');
{
  const previousJudge = live.modelJudgeRaw;
  live.modelJudgeRaw = async (sys) => {
    if (sys.includes('独立证据审查员')) return { entailed: true };
    return { status: 'supported', conclusion: '个人版无需付费。', evidence_quote: 'Free $0 per seat / month', evidence_page: 0 };
  };
  const crossLanguage = await verifyClaim({ claimText: 'Notion 个人版无需付费。', product: 'Notion', forceRefresh: true });
  ok('中文否定可由英文免费规则支持，仍保留实际引文', crossLanguage.status === STATUS.STILL_SUPPORTED && crossLanguage.evidence.length > 0);
  live.modelJudgeRaw = async () => ({ verifiable: false, reason: '这是个人经历，无需时效核验。' });
  const personal = await verifyClaim({ claimText: '我花了三个月学习，觉得很累。', forceRefresh: true });
  ok('个人经历不进入无意义的网页搜索', personal.error_code === 'no_claim' && personal.evidence.length === 0);
  live.modelJudgeRaw = previousJudge;
}

head('P6 多页证据保留各自的原文和链接');
{
  const monthly = 'https://www.notion.com/pricing';
  const annual = 'https://www.notion.com/help/plans';
  const monthlyQuote = 'Plus 月付每人每月 10 美元。';
  const annualQuote = 'Plus 年付折算每人每月 8 美元。';
  const docs = new Map([[monthly, monthlyQuote], [annual, annualQuote]]);
  live.fetchDocText = async (url) => docs.has(url) ? docs.get(url).repeat(14) : '';
  live.fetchClaimPage = async (url) => docs.has(url)
    ? { url, title: '测试套餐说明', text: docs.get(url).repeat(14) } : null;
  live.webSearch = async () => [];
  let omitAnnual = false;
  live.modelJudgeRaw = async (sys, user) => {
    if (sys.includes('检索助手')) return { product: 'Notion', keywords: ['Plus'] };
    if (sys.includes('独立证据审查员')) {
      const { quotes } = JSON.parse(user);
      return { entailed: quotes.includes(monthlyQuote) && quotes.includes(annualQuote) };
    }
    return { status: omitAnnual ? 'conditional' : 'supported', evidence_quote: monthlyQuote,
      claims: [
        { part: 'Plus 月付每人每月 10 美元', status: 'supported', evidence_quote: monthlyQuote },
        { part: 'Plus 年付折算每人每月 8 美元', status: 'supported',
          evidence_quote: omitAnnual ? '网页上不存在的年付引文' : annualQuote }
      ] };
  };
  const input = { claimText: '价格上，Notion Plus 版是每人每月 10 美元，年付的话是 8 美元。',
    product: 'Notion', forceRefresh: true, articleLinks: [{ url: annual }] };
  const result = await verifyClaim(input);
  ok('原文链接与官方直取可共同支持一个多主张句', result.status === STATUS.STILL_SUPPORTED);
  ok('两条引文各自对应正确链接', result.evidence.some((e) => e.url === monthly && e.quote === monthlyQuote)
    && result.evidence.some((e) => e.url === annual && e.quote === annualQuote));
  omitAnnual = true;
  const missing = await verifyClaim(input);
  ok('一项缺证据时不会以条件结论代替未核实', missing.status === STATUS.INSUFFICIENT && missing.evidence.length === 0);

  let includeSecond = true;
  live.modelJudgeRaw = async (sys, user) => {
    if (sys.includes('检索助手')) return { product: 'Notion', keywords: ['Plus'] };
    if (sys.includes('独立证据审查员')) return { entailed: JSON.parse(user).branches.length === 2 };
    const conditions = [{ if: 'Plus 月付', then: '每人每月 10 美元', evidence_quote: monthlyQuote }];
    if (includeSecond) conditions.push({ if: 'Plus 年付', then: '折算每人每月 8 美元', evidence_quote: annualQuote });
    return { status: 'conditional', condition: '月付与年付', conditions };
  };
  const conditional = await verifyClaim(input);
  ok('条件结论保留两个场景各自的结论和链接', conditional.status === STATUS.CONDITIONAL
    && conditional.conditions.length === 2 && conditional.conditions[0].url === monthly && conditional.conditions[1].url === annual);
  includeSecond = false;
  const unsupported = await verifyClaim(input);
  ok('只有一个场景有官方依据，不输出条件结论', unsupported.status === STATUS.INSUFFICIENT);
}

head('P7 排他规则的反证必须说明替代方式');
{
  const url = 'https://help.figma.com/hc/en-us/articles/360039827194-What-are-the-system-requirements-for-Figma';
  let quote = 'Figma can run in a browser on Linux.';
  live.officialDomainsFor = () => ['figma.com'];
  live.sourceTier = (candidate) => candidate === url ? 'official' : 'secondary';
  live.fetchDocText = async (candidate) => candidate === url ? quote.repeat(30) : '';
  live.webSearch = async () => [];
  live.modelJudgeRaw = async (system) => system.includes('独立证据审查员')
    ? { entailed: true, evidence_quote: quote, evidence_page: 0, conclusion: '存在替代方式。', counterexample: quote }
    : { status: 'changed', evidence_quote: quote, evidence_page: 0 };
  const input = { claimText: 'Figma 在 Linux 上只能用网页版。', product: 'Figma', forceRefresh: true };
  const sameOption = await verifyClaim(input);
  ok('同一平台可用网页版，不能反驳原句的排他规则', sameOption.status === STATUS.INSUFFICIENT
    && sameOption.trace.materials.some((item) => item.url === url));
  quote = 'Linux users can install the official desktop app.';
  const alternate = await verifyClaim(input);
  ok('官方逐字引文给出同一平台的替代方式时可以判失效', alternate.status === STATUS.CHANGED
    && alternate.evidence.some((item) => item.quote === quote));
}

head('P8 原文仓库发布记录与可核对的部分结果');
{
  const repo = 'https://github.com/example/session-tool';
  const release = repo + '/releases';
  const passage = 'Version 2.0 supports cross-session memory through the optional storage plugin.';
  live.officialDomainsFor = () => [];
  live.sourceTier = () => 'reference';
  live.fetchDocText = async (url) => url === release ? passage.repeat(3) : '';
  live.fetchClaimPage = async () => null;
  live.webSearch = async () => [];
  let quote = passage;
  let entailed = true;
  live.modelJudgeRaw = async (system) => system.includes('部分发现') ? { entailed } : {
    status: 'insufficient', missing: '缺少内置记忆的资料。',
    partial: { text: '2.0 版通过可选插件支持跨会话记忆。', evidence_quote: quote, evidence_page: 0 },
  };
  const input = { claimText: 'session-tool 目前没有内置的跨会话记忆。', product: 'session-tool',
    articleLinks: [{ url: repo }], allowReference: true, forceRefresh: true };
  const partial = await verifyClaim(input);
  ok('仓库发布记录可提供带引文的部分结果，整句仍未核实', partial.status === STATUS.INSUFFICIENT
    && partial.evidence[0]?.url === release && partial.evidence[0].quote === passage
    && partial.evidence[0].tier === 'official' && partial.partial?.text.includes('插件'));
  entailed = false;
  const wrongScope = await verifyClaim(input);
  ok('独立审查拒绝的部分结论不展示', !wrongScope.partial && !wrongScope.evidence.length);
  entailed = true;
  quote = 'This quotation does not exist.';
  const invented = await verifyClaim(input);
  ok('只接受发布记录里实际出现的引文', !invented.partial && !invented.evidence.length);
}

head('P9 Docker 具体操作优先直取主题页');
{
  const homepage = 'https://www.docker.com/';
  const pullDocs = 'https://docs.docker.com/reference/cli/docker/image/pull/';
  const buildDocs = 'https://docs.docker.com/build/concepts/overview/';
  const quote = 'Download an image from a registry using docker pull.';
  const fetched = [];
  live.officialDomainsFor = () => ['docker.com', 'docs.docker.com'];
  live.sourceTier = (url) => new URL(url).hostname.endsWith('docker.com') ? 'official' : 'secondary';
  live.fetchDocText = async (url) => {
    fetched.push(url);
    return url === pullDocs ? quote.repeat(5) : '';
  };
  live.webSearch = async () => [{ url: homepage }];
  live.modelJudgeRaw = async () => ({
    status: 'supported', conclusion: 'docker pull 从镜像仓库拉取镜像。', evidence_quote: quote, evidence_page: 0,
  });
  const result = await verifyClaim({ claimText: 'docker pull 从镜像仓库下载镜像。', product: 'docker',
    lookup: 'Docker build and Docker pull', forceRefresh: true });
  ok('原句中的拉取命令命中 CLI 参考页', result.status === STATUS.STILL_SUPPORTED && result.evidence[0]?.url === pullDocs);
  ok('完整命令已定位时不会让主页或扩展检索词占据来源', !fetched.includes(homepage) && !fetched.includes(buildDocs));
}

head('P10 规则更新的日期和新旧条文来自同一份公告');
{
  const url = 'https://obsidian.md/blog/free-for-work/';
  const previous = 'Previously, teams needed a commercial license for work.';
  const current = 'Starting today, a commercial license is optional for work.';
  const article = `<div>February 20, 2025</div><article>${previous} ${current} ${'Additional announcement information. '.repeat(10)}</article>`;
  const text = live.htmlToText(article);
  live.officialDomainsFor = () => ['obsidian.md'];
  live.sourceTier = () => 'official';
  live.fetchDocText = async (candidate) => candidate === url ? text : '';
  live.webSearch = async () => [];
  let date = '2025-02-20';
  live.modelJudgeRaw = async (system) => {
    if (system.includes('独立证据审查员') || system.includes('历史证据')) return { entailed: true };
    return { status: 'changed', conclusion: '工作使用时商业许可可选。', evidence_quote: current, evidence_page: 0,
      change_event: { page: 0, date, date_quote: 'February 20, 2025', before: '团队工作使用须买许可。', before_quote: previous,
        after: '商业许可可选。', after_quote: current } };
  };
  const input = { claimText: 'Obsidian 工作使用必须购买商业许可。', product: 'Obsidian', forceRefresh: true };
  const update = await verifyClaim(input);
  ok('公告正文外的日期保留到抓取文本', text.includes('February 20, 2025'));
  ok('有效日期和新旧引文被一并返回', update.change_event?.date === date && update.change_event?.quotes.includes(previous));
  date = '2025-02-21';
  const mismatch = await verifyClaim(input);
  ok('公告日期对不上时仅返回现行结论', mismatch.status === STATUS.CHANGED && !mismatch.change_event);
}

console.log(rows.join('\n'));
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
