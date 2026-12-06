'use strict';

const $ = (selector) => document.querySelector(selector);
const states = {
  still_valid: { label: '今天仍适用', tone: 'ok' },
  no_longer_valid: { label: '用法需调整', tone: 'hot' },
  conditional: { label: '使用时有条件', tone: 'warm' },
  unverified: { label: '暂未核实', tone: 'calm' },
};

const diagnostics = {
  no_model: '联网核验尚未启用。',
  no_search: '这次检索没有取得候选资料。',
  no_fetch: '找到了候选资料，但这次没有读到正文。',
  missing_condition: '取得的引文还不能覆盖原句的关键条件。',
  quote_not_found: '这次没有找到可逐字核对的引文。',
  secondary_only: '这次只取得参考资料，缺少官方依据。',
  model_fail: '判定服务暂未完成，请重试。',
  timeout: '此次核验超时，请重试。',
};

const state = { samples: [], sample: null, data: null, article: '', selected: null, filter: 'all', controller: null, caps: null };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function safeUrl(value) {
  try {
    const parsed = new URL(value);
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function sourcesFor(finding, evidence = {}) {
  const refs = finding.evidence_ids?.length
    ? finding.evidence_ids.map((id) => evidence[id]) : finding.evidence;
  return (refs || []).filter((source) => source && source.tier !== 'original' && safeUrl(source.url))
    .map((source) => ({ ...source, quote: source.quote || source.excerpt || '' }));
}

function renderFinding(finding, evidence, publishedAt) {
  if (!finding || finding.pending) return '<p class="result-note">等待核验…</p>';

  const result = states[finding.result];
  const sources = sourcesFor(finding, evidence);
  const unjudged = finding.result_reason === 'not_judged';
  const title = unjudged ? '无需时效核验' : finding.partial ? '已核实部分说法'
    : finding.result_label || result?.label || '核验未完成';
  const detail = unjudged ? ''
    : finding.result === 'unverified'
      ? (finding.conclusion || diagnostics[finding.diagnostics?.code || finding.error_code]
        || '本次没有取得能对应原句的资料。')
      : (finding.latest?.text || finding.conclusion || '');

  const top = '<div class="finding-head"><span class="result-pill ' + (result?.tone || 'calm') + '">' + escapeHtml(title) + '</span>'
    + (finding.domain_label && !unjudged ? '<span class="result-note">' + escapeHtml(finding.domain_label) + '</span>' : '') + '</div>';
  const timeline = publishedAt ? '<div class="result-note">原文发布于 ' + escapeHtml(publishedAt) + '</div>' : '';
  const change = finding.change_event;
  const changeHTML = change?.date && change.before ? '<p class="result-note">自 ' + escapeHtml(change.date)
    + ' 起 · 旧规则 ' + escapeHtml(change.before) + '</p>' : '';
  const condition = typeof finding.condition === 'string' && finding.result === 'conditional'
    ? '<p class="result-condition">' + escapeHtml(finding.condition) + '</p>' : '';
  const branches = finding.result === 'conditional' && Array.isArray(finding.conditions)
    ? finding.conditions.filter((branch) => branch?.if && branch?.then) : [];
  const branchesHTML = branches.length ? '<div class="condition-table"><strong>各条件下的结论</strong><dl>'
    + branches.map((branch) => {
      const url = safeUrl(branch.url);
      return '<div><dt>' + escapeHtml(branch.if) + '</dt><dd>' + escapeHtml(branch.then)
        + (url ? ' <a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">依据 ↗</a>' : '')
        + '</dd></div>';
    }).join('') + '</dl></div>' : '';
  const channels = finding.result === 'unverified'
    ? (finding.channels || []).filter((channel) => safeUrl(channel.url)).slice(0, 3) : [];
  const evidenceHTML = sources.length && !unjudged ? '<details class="finding-sources"><summary>'
    + (finding.externally_verified || finding.partial ? '来源引文' : '参考资料') + '</summary>'
    + sources.map((source) => '<div class="source-entry"><a href="' + escapeHtml(safeUrl(source.url))
      + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(source.title || new URL(source.url).hostname) + '</a>'
      + (source.quote ? '<blockquote>' + escapeHtml(source.quote) + '</blockquote>' : '') + '</div>').join('') + '</details>' : '';
  const channelsHTML = channels.length ? '<div class="finding-channels">' + channels.map((channel) =>
    '<a href="' + escapeHtml(safeUrl(channel.url)) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(channel.name) + '</a>').join('') + '</div>' : '';
  const missing = finding.partial && finding.missing_reason ? '<p class="result-note">' + escapeHtml(finding.missing_reason) + '</p>' : '';
  const patchHTML = finding.patch?.text && finding.externally_verified
    ? '<details class="finding-sources"><summary>作者补注</summary><blockquote>'
      + escapeHtml(finding.patch.text) + '</blockquote><button type="button" class="btn ghost small" data-copy-patch>复制补注</button>'
      + ' <span role="status" class="result-note"></span></details>' : '';
  return top + (detail ? '<p class="finding-conclusion">' + escapeHtml(detail) + '</p>' : '') + missing + condition + branchesHTML + changeHTML + timeline
    + evidenceHTML + channelsHTML + patchHTML;
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-copy-patch]');
  if (!button) return;
  const parent = button.closest('details');
  const draft = parent.querySelector('blockquote');
  const feedback = parent.querySelector('[role="status"]');
  try {
    await navigator.clipboard.writeText(draft.textContent);
    feedback.textContent = '已复制';
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(draft);
    selection.removeAllRanges();
    selection.addRange(range);
    feedback.textContent = '已选中，可以手动复制';
  }
});

async function fetchJSON(url, options = {}) {
  const signals = [AbortSignal.timeout(options.timeout || 10000)];
  if (options.signal) signals.push(options.signal);
  const response = await fetch(url, { ...options, signal: AbortSignal.any(signals), cache: 'no-store' });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.message || '本次请求未完成，请重试。');
  return data;
}

function setWorking(isWorking) {
  const button = $('#verifyBtn');
  button.disabled = isWorking;
  button.textContent = isWorking ? '正在核验…' : '核验整篇';
}

function clearError() {
  $('#errorBox').hidden = true;
  $('#errorBox').textContent = '';
}

function showError(message) {
  $('#errorBox').textContent = message;
  $('#errorBox').hidden = false;
}

function cancelReview() {
  state.controller?.abort();
  state.controller = null;
  setWorking(false);
}

function chooseSample(sample, scroll = false) {
  cancelReview();
  clearError();
  state.sample = sample;
  $('#articleInput').value = sample.text;
  $('#dateInput').value = sample.publishedAt;
  $('#urlInput').value = sample.url || '';
  document.querySelectorAll('#sampleChoices button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.sample === sample.name));
  });
  if (sample.preview) {
    showResult(sample.preview, sample.text, scroll);
  } else {
    state.data = null;
    $('#result').hidden = true;
    if (scroll) $('#articleInput').focus();
  }
}

function clearSample() {
  state.sample = null;
  document.querySelectorAll('#sampleChoices button').forEach((button) => button.setAttribute('aria-pressed', 'false'));
}

function showResult(data, article, scroll) {
  state.article = article;
  state.filter = 'all';
  state.selected = null;
  $('#result').hidden = false;
  renderResult(data);
  if (scroll) $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function verifyArticle() {
  const article = $('#articleInput').value;
  if (!article.trim()) return;
  cancelReview();
  clearError();
  if (state.caps?.live_enabled === false) {
    showError('联网核验尚未启用。配置模型后可重新核验，示例结果仍可查看。');
    return;
  }
  const controller = new AbortController();
  state.controller = controller;
  setWorking(true);
  try {
    let data = await fetchJSON('/api/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ article, mode: 'auto', sourceUrl: $('#urlInput').value, publishedAt: $('#dateInput').value }),
    });
    if (controller.signal.aborted) return;
    showResult(data, article, true);
    const deadline = Date.now() + 15 * 60 * 1000;
    while (data.job_id && data.state !== 'done' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (controller.signal.aborted) return;
      data = await fetchJSON('/api/verify-job/' + encodeURIComponent(data.job_id), { signal: controller.signal });
      if (controller.signal.aborted) return;
      renderResult(data);
    }
    if (data.state === 'running') $('#coverageBar').textContent = '部分句子尚未完成，可重新核验。';
  } catch (error) {
    if (controller.signal.aborted) return;
    showError(error.name === 'TimeoutError' ? '核验请求超时，输入已保留。' : error.message);
    if (state.data?.state === 'running' && !$('#result').hidden) $('#coverageBar').textContent = '未能继续获取进度，已收到的结果仍可查看。';
  } finally {
    if (state.controller === controller) {
      state.controller = null;
      setWorking(false);
    }
  }
}

function renderResult(data) {
  state.data = data;
  const preview = data.engine === 'preview';
  $('#resultTitle').textContent = state.sample?.title || '整篇核验结果';
  $('#resultMeta').textContent = (preview ? '历史核验 · 资料采集于 ' : '联网核验 · ') + (data.verify_date || '');
  const eligible = data.claims.map((claim) => data.findings[claim.id]).filter((finding) => finding && !finding.pending);
  const totals = Object.fromEntries(Object.keys(states).map((key) => [key, 0]));
  for (const finding of eligible) {
    if (!Object.hasOwn(totals, finding.result) || finding.result_reason === 'not_judged') continue;
    totals[finding.result]++;
  }
  $('#coverageBar').textContent = preview ? '示例原句用于演示。点击「核验整篇」可在线复核。'
    : data.coverage_note || '正在核验，结果会陆续出现。';
  const coverage = $('#coverageDetails');
  coverage.hidden = !totals.unverified || data.state === 'running';
  coverage.querySelector('ul').innerHTML = coverage.hidden ? '' : data.claims.filter((claim) => resultOf(data.findings[claim.id]) === 'unverified').map((claim) => {
    const finding = data.findings[claim.id];
    return '<li>' + escapeHtml(claim.text) + '<p class="result-note">'
      + escapeHtml(finding.missing_reason || finding.conclusion) + '</p></li>';
  }).join('');
  const attention = totals.no_longer_valid + totals.conditional;
  totals.all = defaultClaims(data).length;
  $('#filters').innerHTML = [['all', attention ? '需要留意' : '已核实内容'], ...Object.entries(states).filter(([key]) => key !== 'unverified').map(([key, view]) => [key, view.label])]
    .filter(([key]) => (attention || key !== 'still_valid' || state.filter !== 'all') && (totals[key] || (state.filter === key && key !== 'all')))
    .map(([key, label]) => '<button type="button" class="chip" data-filter="' + key + '" aria-pressed="'
      + (state.filter === key) + '">' + label + ' ' + totals[key] + '</button>').join('');
  renderArticle();
  renderCards();
}

function renderArticle() {
  const { claims, findings } = state.data;
  let offset = 0;
  const fragments = [];
  for (const claim of [...claims].sort((left, right) => left.start - right.start)) {
    if (claim.start < offset || claim.end <= claim.start || claim.end > state.article.length) continue;
    const result = resultOf(findings[claim.id]);
    if (!needsAttention(result) && !(result === 'still_valid' && claim.id === state.selected)) continue;
    const tone = states[result].tone;
    fragments.push(escapeHtml(state.article.slice(offset, claim.start)));
    fragments.push('<button type="button" class="claim-hl ' + tone + (claim.id === state.selected ? ' selected' : '')
      + '" data-claim="' + escapeHtml(claim.id) + '">' + escapeHtml(state.article.slice(claim.start, claim.end)) + '</button>');
    offset = claim.end;
  }
  fragments.push(escapeHtml(state.article.slice(offset)));
  $('#articlePane').innerHTML = fragments.join('');
}

function visibleClaims() {
  const { data } = state;
  return state.filter === 'all' ? defaultClaims(data)
    : data.claims.filter((claim) => resultOf(data.findings[claim.id]) === state.filter);
}

function defaultClaims({ claims, findings }) {
  const attention = claims.filter((claim) => needsAttention(resultOf(findings[claim.id])));
  const checked = attention.length ? attention : claims.filter((claim) => resultOf(findings[claim.id]) === 'still_valid');
  return checked.concat(claims.filter((claim) => findings[claim.id]?.partial?.text));
}

function resultOf(finding) {
  return !finding || finding.pending || finding.result_reason === 'not_judged' ? '' : finding.result;
}

function needsAttention(result) {
  return result === 'no_longer_valid' || result === 'conditional';
}

function renderCards() {
  const { data } = state;
  const claims = visibleClaims();
  $('#cardPane').innerHTML = claims.length ? claims.map((claim) => {
    const finding = data.findings[claim.id];
    const tone = states[finding?.result]?.tone || 'calm';
    return '<article class="card ' + tone + (claim.id === state.selected ? ' selected' : '') + '" id="card-'
      + escapeHtml(claim.id) + '"><h4><button type="button" class="claim-hl ' + tone + '" data-locate="'
      + escapeHtml(claim.id) + '" aria-label="定位原句">' + escapeHtml(claim.text) + '</button></h4>'
      + renderFinding(finding, data.evidence, data.published_at || $('#dateInput').value) + '</article>';
  }).join('') : '';
}

$('#verifyForm').addEventListener('submit', (event) => { event.preventDefault(); verifyArticle(); });
$('#clearArticle').addEventListener('click', () => {
  cancelReview();
  clearSample();
  clearError();
  for (const selector of ['#articleInput', '#urlInput', '#dateInput']) $(selector).value = '';
  $('#result').hidden = true;
  $('#articleInput').focus();
});
for (const selector of ['#articleInput', '#urlInput', '#dateInput']) {
  $(selector).addEventListener('input', () => {
    cancelReview();
    clearSample();
    clearError();
    $('#result').hidden = true;
  });
}
$('#filters').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-filter]');
  if (!button) return;
  state.filter = button.dataset.filter;
  state.selected = state.filter === 'all' ? null : visibleClaims()[0]?.id || null;
  $('#filters').querySelectorAll('button').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
  locateInArticle();
});
$('#cardPane').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-locate]');
  if (!button) return;
  state.selected = button.dataset.locate;
  locateInArticle();
});

function locateInArticle() {
  renderArticle();
  renderCards();
  const highlight = [...$('#articlePane').querySelectorAll('[data-claim]')]
    .find((item) => item.dataset.claim === state.selected);
  highlight?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('#articlePane').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-claim]');
  if (!button) return;
  state.selected = button.dataset.claim;
  if (state.filter !== 'all') {
    state.filter = 'all';
    renderResult(state.data);
  } else {
    renderArticle();
    renderCards();
  }
  document.getElementById('card-' + state.selected)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

window.BaoxianWeb = {
  renderFinding,
  currentSample: () => state.sample || state.samples[0],
  sampleFor: (text) => state.samples.find((sample) => sample.text.trim() === text.trim()),
};

fetchJSON('/api/capabilities').then((caps) => {
  state.caps = caps;
  $('#coverageLine').textContent = caps.scope === 'public_documents' ? '无需登录或密钥 · 联网核验已覆盖的软件主题'
    : caps.live_enabled ? '可联网核验官方资料' : '联网核验尚未启用，仍可查看示例。';
}).catch(() => { $('#coverageLine').textContent = '暂时无法读取核验服务状态。'; });

fetchJSON('/api/web-samples').then(({ samples }) => {
  state.samples = samples;
  const list = $('#sampleChoices');
  for (const sample of samples) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.sample = sample.name;
    button.textContent = sample.title;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => chooseSample(sample));
    list.append(button);
  }
  const startBlank = new URLSearchParams(window.location.search).get('new') === '1';
  if (!startBlank && !$('#articleInput').value && !state.controller && samples.length) chooseSample(samples[0]);
}).catch(() => { $('#sampleChoices').textContent = '示例暂不可用。'; });
