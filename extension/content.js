// content.js —— 「保鲜」知乎就地核验
'use strict';

const BAOXIAN = {
  apiBase: 'http://127.0.0.1:8731', // 可在 popup 中修改并存入 storage
  // 对外只有四种结论。旧状态名保留在内部，但不再出现在界面上。
  STATUS_LABEL: {
    still_valid: '今天仍适用',
    no_longer_valid: '用法需调整',
    conditional: '使用时有条件',
    unverified: '暂未核实',
    pending: '正在查看'
  },
  state: { data: null, targetEl: null, targetUrl: '', selected: null, filter: 'all', pollToken: null, jobCache: new Map(), forceReload: false }
};
const RESULT_FILTERS = ['all', 'still_valid', 'no_longer_valid', 'conditional'];

// 读取已保存的 apiBase
function loadApiBase() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(['apiBase'], (r) => {
        if (r && r.apiBase) BAOXIAN.apiBase = r.apiBase;
        resolve(BAOXIAN.apiBase);
      });
    } catch (e) { resolve(BAOXIAN.apiBase); }
  });
}

// Use the same DOM-to-text mapping for submission and precise highlighting.
const CONTENT_SKIP = 'h1,h2,h3,h4,h5,h6,script,style,template,noscript,button,.Post-Title,.QuestionHeader-title,.ContentItem-actions,.Comments-container,[hidden],[aria-hidden="true"]';
const CONTENT_BLOCK = /^(?:P|DIV|SECTION|ARTICLE|LI|UL|OL|BLOCKQUOTE|PRE|TR|TABLE|FIGCAPTION)$/;

function findAnswerContainers() {
  if (!/\/(?:question|answer|p|pin)\/\d+/.test(location.pathname)) return [];
  const preferred = [
    '.AnswerItem .RichContent-inner .RichText', '.AnswerCard .RichContent-inner .RichText',
    '.Post-RichTextContainer .RichText', '.Post-Main .Post-RichTextContainer',
    '.PinItem-content .RichText', '.PinDetail .RichText', '[itemprop="articleBody"]', '[itemprop="text"].RichText',
  ];
  const matches = [...new Set(preferred.flatMap((selector) => [...document.querySelectorAll(selector)]))]
    .filter((node) => node.getClientRects().length && (node.textContent || '').trim().length >= 8);
  const bodies = matches.filter((node) => !matches.some((other) => other !== node && node.contains(other)));
  if (bodies.length) return bodies;
  return [...document.querySelectorAll('main .RichContent-inner .RichText, .QuestionRichText .RichText, main .RichText.ztext')]
    .filter((node) => node.getClientRects().length && (node.textContent || '').trim().length >= 8);
}

function readPostBody(container) {
  let text = '';
  const nodes = [];
  function boundary() {
    if (text && !text.endsWith('\n\n')) text += text.endsWith('\n') ? '\n' : '\n\n';
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue.replace(/\u00a0/g, ' ');
      if (!value) return;
      nodes.push({ node, start: text.length, end: text.length + value.length });
      text += value;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches(CONTENT_SKIP)) return;
    if (node.tagName === 'BR') { text += '\n'; return; }
    const block = CONTENT_BLOCK.test(node.tagName);
    if (block) boundary();
    for (const child of node.childNodes) visit(child);
    if (block) boundary();
  }
  visit(container);
  const offset = text.length - text.trimStart().length;
  return { text: text.trim(), offset, nodes };
}

function postMetadata(container) {
  const owner = container.closest('.AnswerItem,.AnswerCard,.Post-Main,.PinItem,.PinDetail') || container;
  const timestamp = owner.querySelector('meta[itemprop="datePublished"],time[datetime],.ContentItem-time time,.ContentItem-time,.Post-time');
  const raw = timestamp?.getAttribute('content') || timestamp?.getAttribute('datetime') || timestamp?.textContent || '';
  const date = /(\d{4})[-/年]\s*(\d{1,2})[-/月]\s*(\d{1,2})/.exec(raw);
  const answerId = owner.getAttribute('data-answer-id') || owner.getAttribute('data-id');
  const question = /^\/question\/(\d+)/.exec(location.pathname);
  const title = (owner.querySelector('.Post-Title') || document.querySelector('.QuestionHeader-title,.Post-Title'))?.textContent?.trim() || '';
  const sourceUrl = question && /^\d+$/.test(answerId || '')
    ? location.origin + '/question/' + question[1] + '/answer/' + answerId : location.href.split('#')[0];
  return { publishedAt: date ? [date[1], date[2].padStart(2, '0'), date[3].padStart(2, '0')].join('-') : '', sourceUrl, title: title.slice(0, 200) };
}

// 轮询任务进度：每 1.2 秒取一次，直到 state=done 或超时。
// 每拿到一版新结果就回调一次，页面上逐句把结论填上。
async function pollJob(jobId, onUpdate, opts) {
  const maxMs = (opts && opts.maxMs) || 30 * 60 * 1000;
  const t0 = Date.now();
  let lastSig = '';
  let failures = 0;
  for (;;) {
    if (opts?.cancelled) return null;
    if (Date.now() - t0 > maxMs) throw new Error('核验等待超时，可重新核验。');
    let j = null;
    try {
      const r = await fetch(BAOXIAN.apiBase + '/api/verify-job/' + encodeURIComponent(jobId), {
        cache: 'no-store', signal: AbortSignal.timeout(5000)
      });
      if (r.ok) j = await r.json();
    } catch (e) { /* 网络抖一下就下一轮再试 */ }
    if (j && !j.error) {
      failures = 0;
      const sig = j.done + '/' + j.total + '/' + j.state + '/' + (j.summary?.scope || '');
      if (sig !== lastSig) { lastSig = sig; try { onUpdate(j); } catch (e) { /* ignore */ } }
      if (j.state === 'done') return j;
    } else if (++failures >= 3) throw new Error('未能继续获取核验进度，可重新核验。');
    await new Promise((r) => setTimeout(r, 1200));
  }
}

// 收集当前这篇回答里的链接。只收选中那篇回答容器内的链接，
// 不然会把侧边推荐、评论区的链接也带进去，反而干扰判断。
// 链接偏移和事实句偏移使用同一份正文。
function extractLinks(container, body) {
  const out = [];
  const anchors = new Map();
  for (const { node, start } of body.nodes) {
    const link = node.parentElement?.closest('a[href]');
    if (link && container.contains(link) && !anchors.has(link)) anchors.set(link, Math.max(0, start - body.offset));
  }
  for (const [a, offset] of anchors) {
    const href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#')) continue;
    let url;
    try { url = new URL(href, location.href).href; } catch (e) { continue; }
    if (!/^https?:/i.test(url)) continue;
    const paragraph = a.closest('p,li,blockquote,pre,section');
    out.push({
      href: url,
      text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      offset,
      paragraphText: (paragraph?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200)
    });
    if (out.length >= 60) break; // 一篇回答几十条足够，防止异常页面拖慢
  }
  return out;
}

// 调后端核验（auto：本地证据库 + 未收录句子自动转实时联网核验）
async function verify(article, links, metadata) {
  const res = await fetch(BAOXIAN.apiBase + '/api/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ article, mode: 'auto', ...metadata, links: links || [] })
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

// 工具：转义正则
function escapeReg(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ---------- 在 DOM 文本节点中高亮一个句子 ----------
// 跨文本节点匹配：收集容器内所有 text node，拼成串定位，再按偏移切分包裹。
// The server returns exact offsets in readPostBody's source text.
function highlightInContainer(container, claim, finding = {}) {
  const body = readPostBody(container);
  if (body.text.slice(claim.start, claim.end) !== claim.text) return false;
  wrapRange(body.nodes, claim.start + body.offset, claim.end + body.offset, claim, finding);
  return true;
}

function wrapRange(nodes, start, end, claim, finding) {
  for (const item of nodes) {
    if (item.end <= start || item.start >= end) continue;
    const s = Math.max(start, item.start) - item.start;
    const e = Math.min(end, item.end) - item.start;
    const node = item.node;
    if (node.parentElement?.closest('.bx-hl')) continue;
    const txt = node.nodeValue;
    const mid = txt.slice(s, e);
    // 纯空白片段（通常是跨段落的换行/缩进）不包裹，避免产生空的高亮块
    if (!mid.replace(/\s+/g, '')) continue;
    const before = txt.slice(0, s), after = txt.slice(e);
    const frag = document.createDocumentFragment();
    if (before) frag.appendChild(document.createTextNode(before));
    const span = document.createElement('span');
    span.className = 'bx-hl ' + finding.status;
    span.dataset.claimId = claim.id;
    span.textContent = mid;
    // 悬浮即显解释（主交互）
    span.addEventListener('mouseenter', () => {
      if (HOVER.hideTimer) { clearTimeout(HOVER.hideTimer); HOVER.hideTimer = null; }
      if (HOVER.showTimer) clearTimeout(HOVER.showTimer);
      HOVER.showTimer = setTimeout(() => showTip(span, claim.id), 120);
    });
    span.addEventListener('mouseleave', () => {
      if (HOVER.showTimer) { clearTimeout(HOVER.showTimer); HOVER.showTimer = null; }
      scheduleHideTip();
    });
    // 点击仍可打开侧边栏看全部（次要入口）
    span.addEventListener('click', (ev) => {
      ev.stopPropagation();
      selectClaim(claim.id);
    });
    frag.appendChild(span);
    if (after) frag.appendChild(document.createTextNode(after));
    node.parentNode.replaceChild(frag, node);
  }
}

// ---------- 悬浮解释卡（鼠标滑过染色句即显，无需点击）----------
const HOVER = { el: null, hideTimer: null, showTimer: null, curId: null };

function ensureTip() {
  let t = document.getElementById('bx-tip');
  if (t) return t;
  t = document.createElement('div');
  t.id = 'bx-tip';
  // 鼠标进入悬浮卡本身时不隐藏，便于点链接/复制
  t.addEventListener('mouseenter', () => {
    if (HOVER.hideTimer) { clearTimeout(HOVER.hideTimer); HOVER.hideTimer = null; }
  });
  t.addEventListener('mouseleave', () => scheduleHideTip());
  document.body.appendChild(t);
  return t;
}

function scheduleHideTip() {
  if (HOVER.hideTimer) clearTimeout(HOVER.hideTimer);
  HOVER.hideTimer = setTimeout(() => {
    const t = document.getElementById('bx-tip');
    if (t) t.classList.remove('show');
    HOVER.curId = null;
  }, 260);
}

function tipHTML(claim, f, evidence) {
  f = f || { status: 'insufficient_evidence' };
  // 正在联网核验的句子：卡片先显示进度，而不是误报成"证据不足"
  if (f.pending) {
    const TN = { 1: '教程/操作', 2: '结论/因果', 3: '定义/定性', 4: '规则/标准', 5: '数据/事实' };
    const t0 = Array.isArray(claim.types) && claim.types.length
      ? '<div class="bx-types">' + claim.types.map((t) => '<span class="bx-type t' + t + '">' + (TN[t] || ('类型' + t)) + '</span>').join('') + '</div>'
      : '';
    const c0 = claim.context ? '<div class="bx-ctx">依赖上文：' + esc(claim.context) + '</div>' : '';
    return '<div class="bx-card pending" data-id="' + claim.id + '" id="bx-card-' + claim.id + '">'
      + '<div class="bx-status pending"><i></i>核验中…</div>'
      + t0
      + '<div class="bx-h">原句</div><div class="bx-quote">' + esc(claim.text) + '</div>'
      + c0
      + '<div class="bx-txt soft">正在判断这句需要查更新还是补充语境。</div></div>';
  }
  const st = f.status;
  // 悬浮卡只放最关键的三件事：结论、影响、第一条依据
  const ev = (f.evidence_ids || []).map((id) => evidence[id]).filter(Boolean)[0];
  const evHTML = ev
    ? `<div class="bx-tip-ev">
         <a href="${esc(ev.url)}" target="_blank" rel="noopener">${esc(ev.title || '查看来源')}</a>
         <div class="bx-tip-quote">${esc((ev.excerpt_zh || ev.excerpt || '').slice(0, 150))}</div>
       </div>`
    : (f.missing_evidence
        ? `<div class="bx-tip-miss">${esc(String(f.missing_evidence).slice(0, 150))}</div>` : '');
  const affected = (st === 'conditional_change' && f.affected_users)
    ? `<div class="bx-tip-aff">只影响：${esc(f.affected_users)}</div>` : '';
  const reviseBtn = (f.revision && f.revision.revised)
    ? `<button class="bx-tip-btn" data-id="${claim.id}">查看修订建议</button>` : '';
  return `<div class="bx-tip-body">
      ${tipResult(f)}
      ${affected}${evHTML}${reviseBtn}
    </div>`;
}

// 悬浮卡只放四态结论 + 一句最关键的说明，详细内容在侧边卡片里
function tipResult(f) {
  const r = f.result;
  const map = {
    still_valid: ['今天仍适用', 'ok'],
    no_longer_valid: ['今天已不适用', 'hot'],
    conditional: ['取决于条件', 'warm'],
    unverified: ['暂未核实', 'calm'],
  };
  const [label, tone] = f.result_reason === 'not_judged'
    ? [f.result_reason_label || '不判对错', 'calm'] : (map[r] || map.unverified);
  // 最新结论优先，其次条件，最后原句解读
  const bit = f.conclusion || (f.latest && f.latest.text) || (f.conditions && f.conditions[0] && f.conditions[0].if)
    || f.shortExplanation || f.conclusion || '';
  return `<div class="bx-tip-result ${tone}"><b>${esc(f.result_label || label)}</b>${bit ? `<span>${esc(String(bit).slice(0, 90))}</span>` : ''}</div>`;
}

function showTip(hlEl, claimId) {
  const data = BAOXIAN.state.data;
  if (!data) return;
  const claim = data.claims.find((c) => c.id === claimId);
  if (!claim) return;
  if (HOVER.curId === claimId) {
    if (HOVER.hideTimer) { clearTimeout(HOVER.hideTimer); HOVER.hideTimer = null; }
    return;
  }
  HOVER.curId = claimId;
  const t = ensureTip();
  t.className = 'bx-tip ' + ((data.findings[claimId] || {}).result || 'unverified');
  t.innerHTML = tipHTML(claim, data.findings[claimId], data.evidence || {});
  t.classList.add('show');
  // 绑定修订按钮
  const btn = t.querySelector('.bx-tip-btn');
  if (btn) btn.addEventListener('click', () => openRevision(claimId));
  positionTip(t, hlEl);
}

// 定位：优先显示在句子下方，空间不足则上方；左右不超出视口
// 为避免挡住紧邻的下一句（影响连续查看），偏移量留足并优先避开正文列中心
function positionTip(t, hlEl) {
  const r = hlEl.getBoundingClientRect();
  t.style.visibility = 'hidden';
  t.style.left = '0px';
  t.style.top = '0px';
  const tw = t.offsetWidth || 380;
  const th = t.offsetHeight || 200;
  const margin = 10;
  const gap = 12;

  // 水平：尽量贴着句子右侧外部，避免压住正文；空间不够再居中
  let left;
  const spaceRight = window.innerWidth - r.right - margin;
  const spaceLeft = r.left - margin;
  if (spaceRight >= tw + gap) {
    left = r.right + gap;              // 放右侧，完全不挡正文
  } else if (spaceLeft >= tw + gap) {
    left = r.left - tw - gap;          // 放左侧
  } else {
    left = r.left + r.width / 2 - tw / 2;  // 居中兜底
    left = Math.max(margin, Math.min(left, window.innerWidth - tw - margin));
  }

  // 垂直：与句子顶部对齐，超出视口再上移
  let top = r.top;
  if (top + th > window.innerHeight - margin) top = window.innerHeight - th - margin;
  if (top < margin) top = margin;

  t.style.left = Math.round(left) + 'px';
  t.style.top = Math.round(top) + 'px';
  t.style.visibility = 'visible';
}

// ---------- 侧边抽屉 ----------
function ensureDrawer() {
  let d = document.getElementById('bx-drawer');
  if (d) return d;
  d = document.createElement('div');
  d.id = 'bx-drawer';
  d.innerHTML = `
    <div class="bx-drawer-head">
      <span class="bx-logo">保鲜</span>
      <span class="bx-meta" id="bx-meta"></span>
      <button class="bx-stop" id="bx-stop" hidden>停止本次检查</button>
      <button class="bx-close" id="bx-close">✕</button>
    </div>
    <div class="bx-reading-summary" id="bx-reading-summary" aria-live="polite"></div>
    <div class="bx-filters" id="bx-filters" role="group" aria-label="核验结果筛选"></div>
    <div class="bx-cards" id="bx-cards"></div>
    <details class="bx-reading-summary" id="bx-coverage" hidden><summary>查看核验明细</summary><ul></ul></details>`;
  document.body.appendChild(d);
  d.querySelector('#bx-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('button[data-f]');
    if (!chip) return;
    applyFilter(chip.dataset.f);
  });
  d.querySelector('#bx-cards').addEventListener('click', (event) => {
    const revise = event.target.closest('.bx-revise');
    if (revise) { openRevision(revise.dataset.id); return; }
    if (event.target.closest('a, summary, .bx-patch, .bx-quote')) return;
    const card = event.target.closest('.bx-card');
    if (card) selectClaim(card.dataset.id, true, event.target.closest('button[data-offset]')?.dataset.offset);
  });
  d.querySelector('#bx-close').addEventListener('click', () => d.classList.remove('open'));
  // 停止：掐断本地轮询并清空高亮，下一次点击重新开始，不会被上一次的结果顶掉
  d.querySelector('#bx-stop').addEventListener('click', () => {
    if (BAOXIAN.state.pollToken) BAOXIAN.state.pollToken.cancelled = true;
    BAOXIAN.state.pollToken = null;
    setStopVisible(false);
    document.querySelectorAll('.bx-hl').forEach((el) => {
      const parent = el.parentNode; if (!parent) return;
      parent.replaceChild(document.createTextNode(el.textContent), el);
      parent.normalize();
    });
    setFab('已停止本次检查', false);
    showToast('已停止本次检查，可重新点击浮标再读一次。');
  });
  return d;
}

function setStopVisible(v){ const b=document.getElementById('bx-stop'); if (b) b.hidden = !v; }

function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}

function publicResult(finding) {
  return !finding || finding.pending || finding.result_reason === 'not_judged' ? '' : finding.result;
}

function needsAttention(finding) {
  return ['no_longer_valid', 'conditional'].includes(publicResult(finding));
}

function resultCounts(data) {
  const counts = Object.fromEntries(RESULT_FILTERS.map((key) => [key, 0]));
  counts.all = claimsForFilter('all').length;
  for (const claim of data.claims) {
    const result = publicResult(data.findings[claim.id]);
    if (result && result !== 'all' && Object.hasOwn(counts, result)) counts[result]++;
  }
  return counts;
}

function renderFilters() {
  const host = document.getElementById('bx-filters');
  if (!host.children.length) {
    host.innerHTML = RESULT_FILTERS.map((key) => `<button type="button" class="bx-chip" data-f="${key}"></button>`).join('');
  }
  const counts = resultCounts(BAOXIAN.state.data);
  for (const button of host.children) {
    const key = button.dataset.f;
    const active = BAOXIAN.state.filter === key;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    button.hidden = !counts[key] && !(active && key !== 'all');
    const attention = counts.no_longer_valid + counts.conditional;
    const label = key === 'all' ? (attention ? '需要留意' : '已核实内容') : BAOXIAN.STATUS_LABEL[key];
    if (!attention && key === 'still_valid' && BAOXIAN.state.filter === 'all') button.hidden = true;
    const text = `${label} ${counts[key]}`;
    if (button.textContent !== text) button.textContent = text;
  }
}

function claimsForFilter(filter) {
  const { claims, findings } = BAOXIAN.state.data;
  if (filter !== 'all') return claims.filter((claim) => publicResult(findings[claim.id]) === filter);
  const attention = claims.filter((claim) => needsAttention(findings[claim.id]));
  const confirmed = attention.length ? attention : claims.filter((claim) => publicResult(findings[claim.id]) === 'still_valid');
  return confirmed.concat(claims.filter((claim) => findings[claim.id]?.partial?.text));
}

function applyFilter(filter) {
  if (!RESULT_FILTERS.includes(filter)) return;
  BAOXIAN.state.filter = filter;
  BAOXIAN.state.selected = null;
  renderFilters();
  renderCards(filter);
  const first = filter === 'all' ? null : claimsForFilter(filter)[0];
  if (first) selectClaim(first.id);
}

function renderDrawer(data) {
  BAOXIAN.state.data = data;
  const d = ensureDrawer();
  const sim = data.is_simulated_evidence ? ' · 含模拟资料' : '';
  d.querySelector('#bx-meta').textContent =
    `查看于 ${data.verify_date}${sim}`;
  const summary = data.summary;
  d.querySelector('#bx-reading-summary').textContent = summary ? summary.message + summary.scope : data.coverage_note || '';
  const coverage = d.querySelector('#bx-coverage');
  const unresolved = data.claims.filter((claim) => publicResult(data.findings[claim.id]) === 'unverified');
  coverage.hidden = !unresolved.length || data.state === 'running';
  coverage.querySelector('ul').innerHTML = coverage.hidden ? '' : unresolved.map((claim) => {
    const finding = data.findings[claim.id];
    return `<li>${esc(claim.text)}<div class="soft">${esc(finding.missing_reason || finding.conclusion || '本次没有取得可核对的资料。')}</div></li>`;
  }).join('');
  renderFilters();
  renderCards(BAOXIAN.state.filter);
  d.classList.add('open');
}

// 就地更新单张卡片：只动内容有变化的那些，保留滚动位置和展开状态。
function updateCardsInPlace(j) {
  const data = BAOXIAN.state.data;
  const changed = [];
  for (const c of j.claims || []) {
    const before = (data.findings || {})[c.id];
    const after = (j.findings || {})[c.id];
    if (!after) continue;
    // 四态结论、解读正文、最新结论、条件分支任何一项变了都要重绘
    const earlier = data.claims.find((claim) => claim.id === c.id);
    if (!before || before.pending !== after.pending
      || before.result !== after.result
      || earlier?.other_offsets?.length !== c.other_offsets?.length
      || before.shortExplanation !== after.shortExplanation
      || (before.latest || {}).text !== (after.latest || {}).text
      || JSON.stringify(before.conditions || null) !== JSON.stringify(after.conditions || null)) {
      changed.push(c);
    }
  }
  for (const c of changed) {
    const old = document.getElementById('bx-card-' + c.id);
    if (!old) continue;
    const fresh = makeCard(c, j.findings[c.id], j.evidence);
    if (old.querySelector('details[open]') && fresh.querySelector('details')) fresh.querySelector('details').open = true;
    old.replaceWith(fresh);
  }
  renderDrawer(j);
}

// 复制补充草稿：作者自己粘到回答里，原文不用我们动手改
function bindPatchCopy(scope) {
  scope.querySelectorAll('.bx-copy').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const box = btn.closest('.bx-patch');
    const text = (box && box.querySelector('.bx-patch-text') || {}).textContent || '';
    const done = () => { btn.textContent = '已复制'; setTimeout(() => { btn.textContent = '复制这段补充'; }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => showToast('复制失败，请手动选中'));
    } else {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (_) { showToast('复制失败，请手动选中'); }
      ta.remove();
    }
  }));
  // 复制按钮不应触发卡片选中
  scope.querySelectorAll('.bx-patch').forEach((el) => el.addEventListener('click', (e) => e.stopPropagation()));
}

function makeCard(claim, finding, evidence) {
  const wrap = document.createElement('div');
  wrap.innerHTML = cardHTML(claim, finding, evidence);
  bindPatchCopy(wrap);
  return wrap.firstElementChild;
}

function renderCards(filter) {
  const { findings, evidence } = BAOXIAN.state.data;
  const box = document.getElementById('bx-cards');
  const list = claimsForFilter(filter);
  const wanted = new Set(list.map((claim) => claim.id));
  const existing = new Map();
  for (const card of [...box.children]) {
    if (wanted.has(card.dataset.id)) existing.set(card.dataset.id, card);
    else if (card.dataset.id || list.length) card.remove();
  }
  list.forEach((claim, index) => {
    const node = existing.get(claim.id) || makeCard(claim, findings[claim.id], evidence);
    const at = box.children[index] || null;
    if (at !== node) box.insertBefore(node, at);
  });
  markSelected(BAOXIAN.state.selected);
}

// 只给"读完之后新增的理解"。主区不再复述原句——原句在页面上已经被高亮了，
// 卡片里再抄一遍等于零信息。顺序固定为：用途标签 → 一句解释 → 必要条件 → 来源入口。
function cardHTML(claim, f, evidence) {
  f = f || { status: 'pending', pending: true };
  const TV = window.BX_TIME || {};
  const sources = (f.evidence_ids || []).map((id) => evidence[id]).filter(Boolean);
  const sourceHtml = sources.map((ev) => `<div class="bx-ev">
    ${ev.url ? `<a href="${esc(ev.url)}" target="_blank" rel="noopener">${esc(ev.title || '查看来源')}</a>` : `<b>${esc(ev.title || '当前原文')}</b>`}
    <div>${esc(ev.excerpt_zh || ev.excerpt || '')}</div><small>${esc(ev.source_type || '')}</small></div>`).join('');

  // 正在读：只给进度，不提前下任何结论
  if (f.pending) {
    return `<div class="bx-card pending" data-id="${claim.id}" id="bx-card-${claim.id}">
      <div class="bx-result-head"><span class="bx-result calm"><i></i>正在查看</span></div>
      <div class="bx-txt soft">正在判断这句今天还成不成立。</div></div>`;
  }

  // 四态正文：由 result 决定给哪几块（原句解读 / 最新结论 / 条件分支 / 核实渠道）
  const body = `<div class="bx-txt">${esc(f.conclusion || '')}</div>`
    + (f.result === 'conditional' && TV.conditionsBlock ? TV.conditionsBlock(f.conditions) : '')
    + (TV.changeBlock ? TV.changeBlock(f.change_event) : '');
  const links = Array.isArray(f.article_links) ? f.article_links.slice(0, 2) : [];
  const linkHtml = links.length
    ? `<div class="bx-links">文中链接：${links.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.text || l.host)}</a>`).join(' · ')}</div>` : '';
  const patchHtml = TV.patchBlock ? TV.patchBlock(f.patch) : '';

  return `<div class="bx-card ${f.result || ''}" data-id="${claim.id}" id="bx-card-${claim.id}">
    <div class="bx-result-head"><span class="bx-result ${esc(f.result_tone || 'calm')}"><i></i>${esc(f.partial ? '已核实部分说法' : f.result_label || '')}</span></div>
    <div class="bx-quote">${esc(claim.text.length > 92 ? claim.text.slice(0, 92) + '…' : claim.text)}</div>
    ${body}
    <button type="button" class="bx-locate">定位原句</button>
    ${(claim.other_offsets || []).map((offset, index) => `<button type="button" class="bx-locate" data-offset="${offset}">第 ${index + 2} 处</button>`).join('')}
    ${linkHtml}
    <details><summary>查看依据</summary>${claim.text.length > 92 ? `<div class="bx-quote">${esc(claim.text)}</div>` : ''}
      ${sourceHtml}
      ${f.missing_evidence ? `<p>${esc(f.missing_evidence)}</p>` : ''}</details>
    ${patchHtml}
    ${!f.patch && f.revision?.revised ? `<button class="bx-revise" data-id="${claim.id}">查看修订建议</button>` : ''}</div>`;
}

// 判断一段解释是否只是把原句重说一遍：去掉标点后，2-gram 覆盖率高就算复述
function normSame(a, b) {
  const g = (s) => {
    const t = String(s || '').replace(/[\s，。；、！？,.!?;:："'「」（）()]/g, '');
    const set = new Set();
    for (let i = 0; i + 2 <= t.length; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const ga = g(a); const gb = g(b);
  if (!ga.size || !gb.size) return false;
  let hit = 0;
  for (const x of ga) if (gb.has(x)) hit++;
  return hit / ga.size >= 0.8;
}

function selectClaim(id, scrollPage, otherOffset) {
  BAOXIAN.state.selected = id;
  ensureDrawer().classList.add('open');
  // 当前筛选可能不含，切回全部
  if (!document.getElementById('bx-card-'+id)) {
    BAOXIAN.state.filter = 'all';
    renderFilters();
    renderCards('all');
  }
  markSelected(id);
  const card = document.getElementById('bx-card-'+id);
  if (card) card.scrollIntoView({ behavior:'smooth', block:'nearest' });
  if (scrollPage === false) return;
  let container = BAOXIAN.state.targetEl;
  if (!container?.isConnected) {
    container = findAnswerContainers().find((body) => postMetadata(body).sourceUrl === BAOXIAN.state.targetUrl);
    if (!container) return;
    BAOXIAN.state.targetEl = container;
  }
  const selector = `.bx-hl[data-claim-id="${CSS.escape(id)}"]`;
  let hl = container.querySelector(selector);
  const data = BAOXIAN.state.data;
  const claim = data.claims.find((item) => item.id === id);
  if (claim && (otherOffset != null || (!hl && !needsAttention(data.findings[id])))) {
    const body = readPostBody(container);
    const offset = (otherOffset == null ? claim.start : Number(otherOffset)) + body.offset;
    const entry = body.nodes.find((node) => node.end > offset);
    entry?.node.parentElement?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (!hl && claim && needsAttention(data.findings[id]) && highlightInContainer(container, claim, data.findings[id])) {
    hl = container.querySelector(selector);
    markSelected(id);
  }
  if (hl && scrollPage !== false) hl.scrollIntoView({ behavior:'smooth', block:'center' });
}

function markSelected(id) {
  document.querySelectorAll('.bx-hl').forEach((el)=>el.classList.toggle('bx-sel', el.dataset.claimId===id));
  document.querySelectorAll('.bx-card').forEach((el)=>el.classList.toggle('bx-sel', el.dataset.id===id));
}

function openRevision(id) {
  const f = BAOXIAN.state.data.findings[id];
  const claim = BAOXIAN.state.data.claims.find((c)=>c.id===id);
  if (!f||!f.revision) return;
  const r = f.revision;
  let m = document.getElementById('bx-modal');
  if (!m){ m=document.createElement('div'); m.id='bx-modal'; document.body.appendChild(m); }
  const oq = (r.open_questions&&r.open_questions.length)?`<div class="bx-oq"><b>待核实的问题：</b><br/>${r.open_questions.map(esc).join('<br/>')}</div>`:'';
  m.innerHTML = `<div class="bx-modal-box"><div class="bx-modal-head"><h3>修订建议</h3><button id="bx-modal-close">✕</button></div>
    <div class="bx-diff"><div><h5>原句</h5><div class="bx-old">${esc(r.original||claim.text)}</div></div>
    <div><h5>建议修改稿</h5><div class="bx-new" id="bx-revised">${esc(r.revised)}</div></div></div>
    ${oq}<button id="bx-copy" class="bx-copy">复制修改稿</button><span id="bx-copyok" class="bx-copyok" hidden>已复制 ✓</span></div>`;
  m.classList.add('open');
  m.querySelector('#bx-modal-close').addEventListener('click',()=>m.classList.remove('open'));
  m.addEventListener('click',(e)=>{if(e.target.id==='bx-modal')m.classList.remove('open');});
  m.querySelector('#bx-copy').addEventListener('click', async ()=>{
    try{ await navigator.clipboard.writeText(r.revised); }
    catch(e){ const ta=document.createElement('textarea');ta.value=r.revised;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove(); }
    const ok=m.querySelector('#bx-copyok'); ok.hidden=false; setTimeout(()=>ok.hidden=true,1600);
  });
}

// ---------- 浮标按钮 ----------
function ensureFab() {
  let fab = document.getElementById('bx-fab');
  if (fab) return fab;
  fab = document.createElement('button');
  fab.id = 'bx-fab';
  fab.innerHTML = '<span class="bx-fab-logo">保鲜</span><span class="bx-fab-sub">看看今天怎么读</span>'
    + '<span class="bx-fab-reload" title="忽略上次结果，重新读一遍">重新读</span>';
  fab.addEventListener('click', (ev) => {
    // 点"重新读"：丢掉这一篇的缓存再跑，其余位置照常打开结果
    if (ev.target && ev.target.closest && ev.target.closest('.bx-fab-reload')) {
      ev.stopPropagation();
      BAOXIAN.state.forceReload = true;
      runOnPage();
      return;
    }
    runOnPage();
  });
  document.body.appendChild(fab);
  return fab;
}

function setFab(text, busy) {
  const fab = ensureFab();
  fab.querySelector('.bx-fab-sub').textContent = text;
  fab.classList.toggle('busy', !!busy);
}

// ---------- 主流程 ----------
// 三步：① 提交正文，服务端立刻回"识别到哪几句"；② 在页面原位染色；
// ③ 轮询进度，每完成一句就把那句的结论刷新上去。
// 为什么要这样：每句都要联网检索 + 抓官方页 + 模型判定，一句就要十几秒，
// 一篇五句同步等要一分钟以上，还容易被 90 秒硬超时整篇作废。
// 现在第一句往往 5~10 秒就有结论，剩下的陆续补齐，用户始终看得到进展。
async function runOnPage() {
  const containers = findAnswerContainers();
  if (!containers.length) { setFab('未找到回答正文'); return; }
  // 选当前视口中最靠上的、或最长的一个容器
  const visibleArea = (el) => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)); };
  const selected = window.getSelection()?.anchorNode;
  const container = containers.find((node) => selected && node.contains(selected))
    || containers.sort((a, b) => visibleArea(b) - visibleArea(a))[0];
  for (const old of container.querySelectorAll('.bx-hl')) old.replaceWith(document.createTextNode(old.textContent));
  const body = readPostBody(container);
  const article = body.text;
  if (article.length < 8) { setFab('正文太短'); return; }
  const metadata = postMetadata(container);

  // 同一篇重复点，先把上一次的轮询停掉，避免两轮抢着刷新同一批高亮
  if (BAOXIAN.state.pollToken) BAOXIAN.state.pollToken.cancelled = true;
  const token = { cancelled: false };
  BAOXIAN.state.pollToken = token;
  BAOXIAN.state.targetEl = container;
  BAOXIAN.state.targetUrl = metadata.sourceUrl;
  BAOXIAN.state.filter = 'all';
  BAOXIAN.state.selected = null;
  document.getElementById('bx-cards')?.replaceChildren();

  setFab('识别中…', true);
  setStopVisible(true);
  try {
    // 同一篇内容重复点击时复用上一次的结果，不再从头读一遍。
    // 键里含正文哈希 + 来源地址：换了一篇文章或换了回答地址都不会误用旧结果。
    const textHash = await hashText(article);
    const cacheKey = 'atomic-v2|' + metadata.sourceUrl + '|' + textHash;
    const force = !!BAOXIAN.state.forceReload;
    BAOXIAN.state.forceReload = false;
    const cached = !force && BAOXIAN.state.jobCache.get(cacheKey);
    if (cached) {
      const ageMin = Math.round((Date.now() - cached.at) / 60000);
      const replay = cached.data;
      replay.claims.forEach((c) => {
        const finding = replay.findings[c.id];
        if (needsAttention(finding)) highlightInContainer(container, c, finding);
      });
      renderDrawer(replay);
      ensureDrawer().classList.add('open');
      setFab(`已复用 ${ageMin} 分钟前的核验`, false);
      setStopVisible(false);
      showToast(`本篇 ${ageMin} 分钟前读过，直接复用上次结果。改动正文或点「重新读」可强制刷新。`);
      return;
    }
    const first = await verify(article, extractLinks(container, body), { ...metadata, forceRefresh: force });
    if (token.cancelled) return;
    if (first.error) {
      setStopVisible(false);
      setFab('核验未启动', false);
      showToast(first.message || first.error);
      return;
    }
    if ((!first.claims || !first.claims.length) && !first.job_id) {
      // 不能再说"未匹配到证据库覆盖的产品"：现在整篇都走实时联网核验，
      // 这句话会让用户以为是自己文章"不在覆盖范围内"，其实是没识别出可核对的句子。
      // 服务端已经在 message 里给了具体原因，照实显示。
      setFab('未发现自动检查重点', false);
      renderDrawer(Object.assign({ claims: [], findings: {}, evidence: {} }, first,
        { claims: [], findings: {} }));
      const box = document.getElementById('bx-cards');
      const why = first.message || '没有从本页正文里识别出可核对的陈述句。';
      if (box) box.innerHTML = `<div class="bx-empty">本篇未选出需要自动展开的重点，仍可使用「点查原句」。<br/>${esc(why)}</div>`;
      ensureDrawer().classList.add('open');
      return;
    }

    // ② 立刻染色：此时每句还是"核验中…"，但用户马上能看到哪些句子被选中
    let hit = 0;
    const highlighted = new Set();
    first.claims.forEach((c) => {
      const finding = first.findings[c.id];
      if (needsAttention(finding) && highlightInContainer(container, c, finding)) { hit++; highlighted.add(c.id); }
    });
    setFab('正在分段核验…', true);
    renderDrawer(first);
    ensureDrawer().classList.add('open');

    // ③ 轮询：每有一句完成就重刷染色与侧栏计数
    const jobId = first.job_id;
    if (!jobId) {
      // 兼容旧服务：没有任务号说明是同步返回，直接用结果
      setFab(`已标注 ${hit} 句`, false);
      return;
    }
    const paint = (j) => {
      if (token.cancelled) return;
      const current = new Set((j.claims || []).filter((claim) => needsAttention(j.findings[claim.id])).map((claim) => claim.id));
      for (const el of container.querySelectorAll('.bx-hl')) {
        if (current.has(el.dataset.claimId)) continue;
        highlighted.delete(el.dataset.claimId);
        el.replaceWith(document.createTextNode(el.textContent));
      }
      for (const c of j.claims || []) {
        if (current.has(c.id) && !highlighted.has(c.id) && highlightInContainer(container, c, j.findings[c.id])) highlighted.add(c.id);
      }
      // 已经染色的句子状态变了就刷新它的 class
      container.querySelectorAll('.bx-hl').forEach((el) => {
        const id = el.dataset.claimId;
        const f = (j.findings || {})[id];
        if (!f) return;
        el.className = 'bx-hl ' + (f.pending ? 'pending' : f.status)
          + (id === BAOXIAN.state.selected ? ' bx-sel' : '');
        el.dataset.pending = f.pending ? '1' : '';
      });
      const wasOpen = ensureDrawer().classList.contains('open');
      updateCardsInPlace(j);
      if (!wasOpen) ensureDrawer().classList.remove('open');
      setFab(j.state === 'done'
        ? (current.size ? `${current.size} 处需要留意` : '查看核验结果')
        : '正在分段核验…', j.state !== 'done');
    };
    const final = await pollJob(jobId, paint, token);
    if (final && !token.cancelled) {
      paint(final);
      // 结果交给生命周期：切到别的页面/关掉浮窗时，旧结果不能覆盖新的
      if (!final.summary?.results?.unverified) rememberResult(cacheKey, final);
      // 跑完直接把结果面板推到用户面前，不再要求用户手动再点一次。
      openResultsPanel();
    }
    setStopVisible(false);
  } catch (e) {
    if (token.cancelled) return;
    setStopVisible(false);
    setFab('可重新核验', false);
    const message = /核验/.test(e.message) ? e.message : '无法连接保鲜服务（' + BAOXIAN.apiBase + '）。';
    if (BAOXIAN.state.data?.state === 'running' && ensureDrawer().classList.contains('open')) {
      document.getElementById('bx-reading-summary').textContent = message;
    } else showToast(message);
  }
}

// 正文哈希：用来判断"还是不是同一篇"。只需要区分内容，不需要密码学强度。
async function hashText(text) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    // 非安全上下文没有 subtle，退回轻量哈希，作用相同
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16);
  }
}

// 记住本次结果，供同篇复用；只保留最近 8 篇，避免长时间浏览后无界增长
function rememberResult(key, data) {
  const m = BAOXIAN.state.jobCache;
  m.set(key, { at: Date.now(), data });
  while (m.size > 8) m.delete(m.keys().next().value);
}

// 核验完成后自动展示结果：打开侧栏、滚回顶部、给一句总览。
// 用户不需要再点任何按钮。
function openResultsPanel() {
  const d = ensureDrawer();
  d.classList.add('open');
  const box = d.querySelector('#bx-cards');
  if (box && !BAOXIAN.state.selected && BAOXIAN.state.filter === 'all') box.scrollTop = 0;
}

function showToast(msg) {
  let t = document.getElementById('bx-toast');
  if (!t){ t=document.createElement('div'); t.id='bx-toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 4200);
}

// 初始化
(async function init(){
  await loadApiBase();
  const mount = () => {
    const body = findAnswerContainers();
    if (body.length) ensureFab().hidden = false;
    else {
      const fab = document.getElementById('bx-fab');
      if (fab) fab.hidden = true;
    }
  };
  mount();
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; mount(); }, 250);
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
