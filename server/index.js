// server/index.js —— 「保鲜」后端服务（Node 内置 http，零第三方依赖）
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { verifyArticle, extractClaimsGeneric, selectClaimsForArticle, guessProduct } = require('./verify');
const live = require('./live');
const reading = require('./reading-review');
const { ageMonths, decayWeight, domainOf } = require('./time-reading');
const { webSamples } = require('./web-samples');
const { sectionsFor } = require('./reading-sections');
const { normalizeLinks, linksNear } = require('./claim-links');
const { withTimeout } = require('./with-timeout');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const PORT = process.env.PORT || 0; // 0 = 系统分配端口
// 监听地址：本地默认只听回环；云端（AI Works 等）需要监听 0.0.0.0 才能被外部访问。
// 设置 HOST 可显式覆盖；检测到常见云环境变量时自动放开。
const IS_CLOUD = !!(process.env.AI_WORKS || process.env.DEPLOY_ENV
  || process.env.K_SERVICE || process.env.WEBSITE_INSTANCE_ID || process.env.DYNO);
const HOST = process.env.HOST || (IS_CLOUD ? '0.0.0.0' : '127.0.0.1');

// 环境变量（仅服务端读取，不下发到前端）
const MODEL_API_KEY = process.env.MODEL_API_KEY || '';
const MODEL_API_BASE = process.env.MODEL_API_BASE || '';
const MODEL_NAME = process.env.MODEL_NAME || '';
const ZHIHU_API_BASE = process.env.ZHIHU_API_BASE || ''; // 可选知乎接口

function loadJSON(p) {
  return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

// 实时状态码 → 前端四态 class
function mapLiveStatus(s) {
  return ({
    changed: 'confirmed_change',
    conditional: 'conditional_change',
    supported: 'still_supported',
    insufficient: 'insufficient_evidence'
  })[String(s || '').toLowerCase()] || 'insufficient_evidence';
}

// 整篇走实时核验（模型 + 联网检索 + 四道校验）
// 每句单独定产品线索：一篇讲多个产品/方案的文章，
// 用整篇的产品名去检索每一句，会把"Cloudflare R2 免费额度"拿 github 去搜，
// 结果所有句子都检索不到依据。这里优先用句子自身提到的产品，
// 句子没提时才回落到整篇线索（例如"个人免费版单个文件上限 5MB"这类省略主语的句子）。
// 带厂商前缀的专名：Cloudflare R2 / Amazon S3 / Microsoft Excel。
// 这类名字最可信，句子一提到就用它当线索。
const { hintForSentence } = require('./product-hints');

// 产品线索补全：知乎旧教程最常见的写法是"这款工具/它的免费版……"，
// 通篇用代词指代，全文可能一次都没出现产品名。
// 产品名定不出来 → 没有官方站可查 → 每句都只能拿公共搜索的二手博客 → 全判证据不足。
// 这里是整条链路上最上游的放大器，必须在开工前补上。
// 同一篇里多句都要用产品线索。一次核验只算一次，别每句都问模型。
const _productCache = new Map();

// 整篇产品识别的提问模板：多篇/多句共用，单句反查也复用它（见 live.reverseIdentifyProduct）。
// 问法很关键：直接问"这篇文章在讲哪个产品"，模型遇到通篇代词只会答"无法确定"。
// 改成"把特征逐条对照候选产品再下结论"，它就能从
// "5MB 上传上限 + Plus 10 美元 + 访客 10 人 + 版本历史 7 天"这组特征认出 Notion。
// 这不是猜：特征组合只符合一个产品时才让它回答，符合多个就返回空。
function buildProductPrompt(article) {
  const head = String(article || '').slice(0, 2600);
  const sys = '你是一个只能输出 JSON 的分类器。先在心里过一遍候选产品，再输出结论。';
  const user = '任务：判断下面这段教程文字在讲哪个软件产品。'
    + '步骤一：把文中所有具体特征列出来（版本档位名称、每个档位的额度数字、计费方式、功能限制、专属功能名）。'
    + '步骤二：列出所有"部分符合"的候选产品，逐个标注它对上了哪几条、又缺了哪几条。'
    + '步骤三：从候选里挑出最匹配的那一个，写进 product。'
    + '注意：作者常常不写产品名，只用"这个工具""它"指代——这时更要靠特征组合来认。'
    + '只有在候选之间确实无法分出高下（三四个产品对上的条数一样多）时，product 才留空。\n'
    + 'confidence 的含义：high=特征组合只指向这一个产品；medium=最匹配，但有个别特征没对上或也能部分对上别的产品；'
    + 'low=只是泛泛相似。只要你能说清"最可能是谁"，就给 medium 以上，不要因为不完美就返回空。\n'
    + '输出 {"product":"产品名或空字符串","confidence":"high|medium|low","match":"对上了哪几条特征","candidates":[{"name":"","hit":"","miss":""}]}。文字如下：\n\n' + head;
  return [sys, user];
}

async function inferProductByModel(article) {
  try {
    const { modelJudgeRaw } = require('./live');
    const key = String(article || '').slice(0, 400);
    if (_productCache.has(key)) return _productCache.get(key);
    const j = await modelJudgeRaw.apply(null, buildProductPrompt(article));
    const p = String((j && j.product) || '').trim();
    const conf = String((j && j.confidence) || 'low').toLowerCase();
    // 只接受 medium 以上：low 的猜测会把检索带到完全无关的官方站，
    // 那比没有线索更糟——用户会看到"官方页面不涉及该说法"，误以为原句错了。
    // （low 时仍保留下面的通用兜底，不会让整篇核验空转。）
    // 太长或像句子的一律不用，避免把一段描述当产品名拼出乱七八糟的域名
    const out = (!p || conf === 'low' || p.length > 40 || /[。！？，,]/.test(p)) ? '' : p;
    if (out) console.log('[inferProduct] 从特征组合识别为：' + out + '（' + conf + '）');
    if (out) {
      // 单句线索往往不够（"邀请访客 10 个"单独看无法定位产品），
      // 但整篇合起来的特征组合可以。把这个结论登记为"本篇产品线索"，
      // 供每一句核验时直接使用，避免逐句重复反查、逐句都判"无法确定"。
      try { require('./live').primeProduct(out); } catch (e) { /* ignore */ }
    }
    if (_productCache.size < 50) _productCache.set(key, out);
    return out;
  } catch (e) {
    return '';
  }
}

// ---------- 整篇核验：任务式（可轮询进度，不再让用户干等十几秒） ----------
// 旧实现是"同步跑完再一次性返回"，带来三个用户可见的坏结果：
//   ① 每句开工前错峰 4 秒，5 句就要排队 16 秒，页面一直转圈；
//   ② 整篇有个总预算，用尽后剩下的句子直接被标成"本次未核验（超出本篇核验时间预算）"；
//   ③ 外层 90 秒硬超时一到，已经抓到的结果整体作废，页面显示"实时核验异常：timeout after 90000ms"。
// 现在改成：立刻返回一个任务号，句子在后台一句句判，结果随时可查。
// 用户看到的是"第 1 句秒出结果、后面陆续补齐"，而不是先空等再失败。
const LIVE_JOBS = new Map();      // id -> job
const LIVE_JOB_TTL_MS = 30 * 60 * 1000;

function newJobId() {
  return 'job_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function gcJobs() {
  const now = Date.now();
  for (const [id, j] of LIVE_JOBS) {
    if (now - j.createdAt > LIVE_JOB_TTL_MS) LIVE_JOBS.delete(id);
  }
}

// 把一个"待在线核验的句子"排进任务队列。调度器统一从 _queue 取活，
// 不管这句是来自纯实时识别（mode=live）还是证据库未覆盖（mode=auto）。
function enqueueClaim(job, claim, weight) {
  job._queue = job._queue || [];
  job._queue.push({ claim, weight: Number(weight) || 0 });
}

function jobView(j) {
  const claims = j.claims.filter((claim) => j.findings[claim.id]?.result_reason !== 'not_judged');
  const total = claims.length;
  let done = 0;
  for (const c of claims) {
    const f = j.findings[c.id];
    if (f && !f.pending) done++;
  }
  // 每帧只算一次：之前同一帧里算了三次「全篇统计」，长文时是纯粹的开销
  const sum = reading.summary(claims, j.findings, {
    done: j.sectionsDone, total: j.sectionsTotal, publishedAt: j.publishedAt || '',
    running: j.state === 'running', failedSections: j.failedSections, omitted: j.omitted
  });
  return {
    job_id: j.id,
    state: j.state,                 // running | done
    total,
    done,
    claims: claims.sort((a, b) => a.start - b.start),
    findings: j.findings,
    evidence: j.evidence,
    verify_date: j.verifyDate,
    published_at: j.publishedAt || '',
    data_cutoff_date: '实时检索（无固定截止日期）',
    product: j.product || '实时识别',
    claim_select: j.claimSelect,
    summary: sum,
    coverage_note: sum.message + sum.scope,
    engine: 'live(model+web)',
    is_simulated_evidence: false,
    model_enabled: true,
    mode: 'live'
  };
}

async function runLiveVerify(res, article, productHintIn, metadata = {}) {
  if (!live.liveAvailable()) {
    return sendJSON(res, 200, { error: 'no_model', message: '联网核验尚未启用，请先配置模型。' });
  }
  const sections = sectionsFor(article);
  gcJobs();
  const job = {
    id: newJobId(), createdAt: Date.now(), state: 'running',
    claims: [], findings: {}, evidence: {}, product: productHintIn || hintForSentence(metadata.title, '', '') || '',
    claimSelect: 'segmented', sectionsDone: 0, sectionsTotal: sections.length, failedSections: 0, omitted: 0,
    articleLinks: normalizeLinks(metadata.links, metadata.sourceUrl || ''),
    verifyDate: new Date().toISOString().slice(0, 10),
    // 发布时间是时间解读的坐标原点：没有它就算不出"距今多久、半衰期走过多少"
    publishedAt: metadata.publishedAt || ''
  };
  LIVE_JOBS.set(job.id, job);
  sendJSON(res, 200, { job_id: job.id, ...jobView(job) });
  let sectionIndex = 0;
  let reviewIndex = 0;
  let selectionDone = false;
  const articleAge = ageMonths(metadata.publishedAt);
  const positions = new Set();
  const seen = new Map();
  // 全文最多整理多少句：不设上限时长文会选出上百句，每句都要联网核一遍，
  // 结果是一篇一万字的文章十几分钟也读不完。这里只限制总量，不限制短文，
  // 短文句子本来就少，永远碰不到这个上限。
  const configuredCap = Number(process.env.BX_MAX_CLAIMS);
  const MAX_CLAIMS = configuredCap > 0 ? Math.max(8, configuredCap) : Infinity;
  async function scanWorker() {
    while (sectionIndex < sections.length) {
      const section = sections[sectionIndex++];
      let selected;
      try {
        selected = await withTimeout(selectClaimsForArticle(section.text, {
          context: section.context, title: metadata.title, semantic: true, freshness: true,
          modelJudgeRaw: live.liveAvailable() ? (sys, user) => live.modelJudgeRaw(sys, user, null, { timeout: 12000, maxTokens: 4500 }) : null
        }), 13500, 'reading-section');
      } catch (error) {
        selected = { claims: extractClaimsGeneric(section.text), byRules: true };
      }
      if (selected.byRules) job.failedSections++;
      const prioritized = (selected.claims || []).map((claim) => ({
        claim, priority: decayWeight(articleAge, domainOf(claim.text)),
      })).sort((left, right) => right.priority - left.priority);
      for (const { claim: local } of prioritized) {
        const start = section.start + local.start;
        const end = section.start + local.end;
        if (positions.has(start + ':' + end) || article.slice(start, end) !== local.text) continue;
        const context = local.context || article.slice(Math.max(0, start - 450), start);
        const scope = (context.match(/(?:\d+\.\d+(?:\.\d+)?|Windows|macOS|Linux|arm64|amd64|免费版|付费版|年付|月付|如果[^。！？]{1,42}|不支持[^。！？]{1,22})/gi) || []).join('|');
        const subject = String(local.subject || '').trim().toLowerCase();
        const exact = JSON.stringify([subject, local.text, scope, subject ? '' : context]);
        const repeated = seen.get(exact);
        if (repeated) {
          repeated.other_offsets.push(start);
          positions.add(start + ':' + end);
          continue;
        }
        if (job.claims.length >= MAX_CLAIMS) { job.omitted++; continue; }
        positions.add(start + ':' + end);
        const claim = { ...local, start, end, id: 'reading_' + start + '_' + end,
          context, other_offsets: [] };
        seen.set(exact, claim);
        job.claims.push(claim);
        job.findings[claim.id] = { status: 'pending', pending: true, conclusion: '正在阅读…' };
      }
      job.sectionsDone++;
    }
  }
  async function reviewWorker() {
    while (!selectionDone || reviewIndex < job.claims.length) {
      const c = job.claims[reviewIndex];
      if (!c) { await new Promise((resolve) => setTimeout(resolve, 100)); continue; }
      reviewIndex++;
      let result;
      const input = {
        claimText: c.text, context: [metadata.title, c.context || c.paragraph].filter(Boolean).join('\n'),
        reviewKind: c.review_kind, readingSummary: c.reading_summary, readingNote: c.reading_note,
        product: hintForSentence(c.text, job.product, c.context || c.paragraph || '', c.subject), sourceUrl: metadata.sourceUrl || '',
        subject: c.subject, lookup: c.lookup, semanticSelected: c.semantic_selected,
        articleLinks: linksNear(job.articleLinks, { index: c.start, text: c.text }),
        publishedAt: metadata.publishedAt || '', answerId: metadata.sourceUrl || job.id,
        forceRefresh: !!metadata.forceRefresh
      };
      try { result = await reading.review(input); }
      catch (error) { result = reading.unresolvedResult(input, { error_code: 'review_failed' }); }
      const ids = [];
      for (const [i, ev] of (result.evidence || []).entries()) {
        const id = c.id + '_ev' + i;
        job.evidence[id] = { ...ev, id, excerpt: ev.quote, source_type: ev.provenance || result.source_label || '来源资料' };
        ids.push(id);
      }
      job.findings[c.id] = {
        ...result, evidence_ids: ids, impact: result.guidance || result.impact || '',
        article_links: (input.articleLinks || []).map((l) => ({ text: l.text, url: l.url, host: l.host })),
        affected_users: result.condition || '',
        revision: result.revised ? { original: c.text, revised: result.revised } : null
      };
    }
  }
  // 并发上限做成全局可配置：模型接口限流时，调小它比改代码更快。
  // 默认仍是 2 路选句 + 3 路解读；上限不超过片段数，避免空转。
  const scanConc = Math.max(1, Math.min(Number(process.env.BX_SCAN_CONCURRENCY) || 2, sections.length));
  const reviewConc = Math.max(1, Number(process.env.BX_REVIEW_CONCURRENCY) || 3);
  const scanners = Promise.all(Array.from({ length: scanConc }, scanWorker))
    .finally(() => { selectionDone = true; });
  Promise.all([scanners, ...Array.from({ length: reviewConc }, reviewWorker)])
    .catch(() => { job.failedSections++; })
    .finally(() => { job.state = 'done'; });
}

// 载入所有证据库（data/evidence.*.json）
function loadEvidenceDBs() {
  const dbs = {};
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (/^evidence\..+\.json$/.test(f)) {
      const db = loadJSON(path.join(DATA_DIR, f));
      dbs[db.product.toLowerCase()] = db;
    }
  }
  return dbs;
}

// 根据正文猜测适用的证据库（按产品名/别名命中数）
function pickDB(article, dbs) {
  let best = null, bestScore = -1;
  const lower = article.toLowerCase();
  for (const key of Object.keys(dbs)) {
    const db = dbs[key];
    let score = 0;
    for (const alias of [db.product, ...(db.product_aliases || [])]) {
      if (lower.includes(String(alias).toLowerCase())) score++;
    }
    if (score > bestScore) { bestScore = score; best = db; }
  }
  // 分数为 0 表示这篇文章里一次都没出现该产品名，不能算"匹配上了"。
  // 之前这里会把第一个证据库当成兜底返回，导致用 Notion 的规则去切 Figma 的文章，
  // 切出 0 条 → 前端显示"未匹配到证据库覆盖的产品"，而 auto 模式的实时核验也没机会跑。
  if (bestScore <= 0) return { db: null, score: 0 };
  return { db: best, score: bestScore };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  res.end(body);
}

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5e6) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = req.url.split('?')[0];

    // CORS 预检（插件跨域调用）
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
      });
      return res.end();
    }

    // 能力探测
    if (req.method === 'GET' && url === '/api/capabilities') {
      const dbs = loadEvidenceDBs();
      return sendJSON(res, 200, {
        model_enabled: !!MODEL_API_KEY,
        zhihu_enabled: !!ZHIHU_API_BASE,
        live_enabled: live.liveAvailable(),
        live_missing: live.liveAvailable() ? [] : [
          live.CFG.modelKey ? null : 'MODEL_API_KEY',
          live.CFG.modelBase ? null : 'MODEL_API_BASE',
          live.CFG.searchKey ? null : 'SEARCH_API_KEY'
        ].filter(Boolean),
        products: Object.values(dbs).map((d) => ({
          product: d.product,
          is_simulated: !!d.is_simulated,
          data_cutoff_date: d.data_cutoff_date,
          coverage_note: d.coverage_note,
          evidence_count: (d.evidence || []).length
        }))
      });
    }

    if (req.method === 'GET' && url === '/api/web-samples') {
      return sendJSON(res, 200, { samples: webSamples });
    }

    // 示例（预载核验结果，零配置可演示）
    if (req.method === 'GET' && url === '/api/sample') {
      const sample = loadJSON(path.join(DATA_DIR, 'sample.notion.json'));
      const db = loadJSON(path.join(DATA_DIR, 'evidence.notion.json'));
      // 附上证据详情，便于前端渲染证据卡
      const evMap = {};
      for (const ev of db.evidence) evMap[ev.id] = ev;
      return sendJSON(res, 200, { sample, evidence: evMap, data_cutoff_date: db.data_cutoff_date });
    }

    // 整篇核验的进度查询：前端每隔几百毫秒来取一次，逐句把结果填上。
    // 为什么要有：核验每句都要联网检索 + 抓官方页 + 模型判定，一篇五句就要几十秒。
    // 同步接口只能让用户盯着转圈，还容易被浏览器/代理的请求超时掐断。
    // 改成"立刻回任务号 + 轮询进度"后，第一句往往 5~10 秒就能出结果。
    if (req.method === 'GET' && url.startsWith('/api/verify-job/')) {
      const id = decodeURIComponent(url.slice('/api/verify-job/'.length)).split('?')[0];
      const j = LIVE_JOBS.get(id);
      if (!j) {
        return sendJSON(res, 404, {
          error: 'job_not_found',
          message: '这个核验任务已经结束或服务重启过，请重新核验本篇。'
        });
      }
      return sendJSON(res, 200, Object.assign({ job_id: j.id }, jobView(j)));
    }

    // 单句点查：扩展与网页共用。扩展/网页只传本句 + 必要上下文，不传整页 DOM。
    if (req.method === 'POST' && url === '/api/verify-claim') {
      const body = await readBody(req);
      let p;
      try { p = JSON.parse(body); } catch (e) { return sendJSON(res, 400, { error: '请求格式错误' }); }
      const claimText = String(p.claimText || '').trim();
      if (!claimText) {
        // 200 + 四态之一：前端按"这种句子没法核"渲染，不要抛成请求错误
        return sendJSON(res, 200, {
          requestId: p.requestId || null,
          claim_text: '',
          status: 'insufficient_evidence',
          error_code: 'no_claim',
          message: '没有取到要核验的句子。',
          conclusion: '没有取到可核验的句子，换一句或划选后再查。',
          evidence: [], followup: null, claims: [], history: '', revised: '',
          source_mode: 'local', duration_ms: 0
        });
      }
      // 产品线索：优先明示，其次从原句推断
      const product = String(p.product || '').trim() || guessProduct(claimText) || '';
      const out = await reading.review({
        requestId: p.requestId,
        claimText,
        context: p.context,
        product,
        condition: p.condition,
        answerId: p.answerId,
        // 句子所在网页与发表时间必须贯通到判定逻辑：
        // 少了这两个，模型会把「2021 年的教程」当成「今天写的」，
        // 也无法说明「当时成立、现在变了」。
        sourceUrl: p.sourceUrl || '',
        articleLinks: linksNear(normalizeLinks(p.links, p.sourceUrl || ''), {
          index: Number.isInteger(p.claimOffset) ? p.claimOffset : 0, text: claimText
        }),
        publishedAt: p.publishedAt || '',
        forceRefresh: !!p.forceRefresh
      });
      return sendJSON(res, 200, out);
    }

    // 真实核验：任意粘贴正文。mode: 'db'(默认规则引擎) | 'live'(模型+联网+校验)
    if (req.method === 'POST' && url === '/api/verify') {
      const body = await readBody(req);
      let payload;
      try { payload = JSON.parse(body); } catch (e) { return sendJSON(res, 400, { error: '请求格式错误' }); }
      const article = (payload.article || '').toString();
      if (!article.trim()) return sendJSON(res, 400, { error: '正文为空，请粘贴要核查的回答正文。' });
      const mode = (payload.mode || 'db').toString();

      if (mode === 'auto' || mode === 'live') {
        return await runLiveVerify(res, article, payload.product || '', {
          sourceUrl: payload.sourceUrl || '', publishedAt: payload.publishedAt || '',
          title: String(payload.title || '').slice(0, 200),
          links: payload.links || [], forceRefresh: !!payload.forceRefresh
        });
      }
      if (mode === 'live' && !live.liveAvailable()) {
        return sendJSON(res, 200, { error: '阅读检查需要模型配置，请先配置服务后重试。' });
      }

      // ---- 默认：本地证据库规则引擎；mode=auto 时对证据不足的句子自动补实时核验 ----
      const dbs = loadEvidenceDBs();
      const { db, score } = pickDB(article, dbs);

      // 本地没有任何可用证据库：auto 模式下直接整篇走实时
      if (!db) {
        if (mode === 'auto' && live.liveAvailable()) {
          return await runLiveVerify(res, article, payload.product || guessProduct(article));
        }
        return sendJSON(res, 200, { empty: true, message: '当前没有可用证据库。' });
      }

      const result = verifyArticle(article, db, {
        engine: MODEL_API_KEY ? 'rule+model' : 'rule'
      });
      const evMap = {};
      for (const ev of db.evidence) evMap[ev.id] = ev;
      result.evidence = evMap;
      result.matched_product_score = score;
      result.model_enabled = !!MODEL_API_KEY;

      return sendJSON(res, 200, result);
    }

    // 可选：通过链接读取知乎正文（仅当配置了接口）
    if (req.method === 'POST' && url === '/api/fetch-zhihu') {
      if (!ZHIHU_API_BASE) {
        return sendJSON(res, 200, { ok: false, reason: 'no_zhihu_api', message: '当前环境未配置知乎接口，请直接粘贴要核查的正文。' });
      }
      // 预留：此处可调用 ZHIHU_API_BASE 获取全文。为避免演示中断，默认返回未配置。
      return sendJSON(res, 200, { ok: false, reason: 'not_implemented', message: '知乎接口读取未启用，请粘贴正文。' });
    }

    // 静态资源
    if (req.method === 'GET') return serveStatic(req, res);
    res.writeHead(404); res.end('Not Found');
  } catch (e) {
    console.error(e);
    sendJSON(res, 500, { error: '服务器内部错误', detail: String(e && e.message || e) });
  }
});

// 进程级兜底：任何一处漏捕的 Promise 拒绝，过去都会让整个服务静默退出，
// 用户端表现为"点核验后连不上本地服务"，而现场什么日志都没留下。
// 现在只记录并继续服务——单句核验失败不该拖垮整个进程。
process.on('unhandledRejection', (e) => {
  console.error('[未处理的 Promise 拒绝]', e && (e.stack || e.message || e));
});
process.on('uncaughtException', (e) => {
  console.error('[未捕获异常]', e && (e.stack || e.message || e));
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  console.log(`[保鲜] 服务已启动: http://${HOST}:${addr.port}`);
  console.log(`[保鲜] 模型能力: ${MODEL_API_KEY ? '已启用' : '未配置（走规则引擎）'}`);
  console.log(`[保鲜] 知乎接口: ${ZHIHU_API_BASE ? '已配置' : '未配置（请粘贴正文）'}`);
});
