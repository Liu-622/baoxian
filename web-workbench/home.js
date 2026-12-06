'use strict';

const get = (id) => document.getElementById(id);
const tabs = document.querySelectorAll('[data-case]');
const examples = document.querySelectorAll('.example');
const result = get('result');
const status = get('status');
const evidence = get('evidence');
const evidenceButton = get('show-evidence');
const copyButton = get('copy');
const retry = get('retry');
const draft = get('draft');
let active = get('obsidian');
let request = null;

function showEvidence(open) {
  evidence.hidden = !open;
  evidenceButton.setAttribute('aria-expanded', String(open));
}

function clearResult() {
  result.hidden = true;
  retry.hidden = true;
  draft.hidden = true;
  draft.value = '';
  get('copy-status').textContent = '';
  status.textContent = '';
  evidence.replaceChildren();
  showEvidence(false);
}

function choose(id) {
  request?.abort();
  request = null;
  active = get(id);
  clearResult();
  get('answer').setAttribute('aria-busy', 'false');
  get('placeholder').hidden = false;
  for (const tab of tabs) tab.setAttribute('aria-pressed', String(tab.dataset.case === id));
  for (const example of examples) {
    example.hidden = example !== active;
    example.querySelector('.quote').setAttribute('aria-expanded', 'false');
  }
}

function display(finding) {
  const urls = new Set();
  for (const source of finding.evidence || []) {
    if (typeof source.url !== 'string' || !/^https:\/\//i.test(source.url) || urls.has(source.url)) continue;
    urls.add(source.url);
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = source.title || source.url;
    item.append(link);
    evidence.append(item);
  }
  get('badge').textContent = finding.result_label || '已核对';
  const date = finding.change_event?.date || '';
  get('effective').dateTime = date;
  get('effective').textContent = date ? `${date} 起` : '';
  get('conclusion').textContent = finding.conclusion;
  status.textContent = '';
  evidenceButton.hidden = !urls.size;
  copyButton.hidden = !finding.patch?.text;
  draft.value = finding.patch?.text || '';
  result.hidden = false;
}

async function check() {
  if (request) return;
  const controller = new AbortController();
  request = controller;
  clearResult();
  get('placeholder').hidden = true;
  get('answer').setAttribute('aria-busy', 'true');
  status.textContent = '正在核对来源…';
  const quote = active.querySelector('.quote');
  quote.setAttribute('aria-expanded', 'true');
  try {
    const response = await fetch('/api/verify-claim', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12500)]),
      body: JSON.stringify({
        claimText: quote.textContent.trim(),
        publishedAt: active.dataset.date,
        sourceUrl: active.querySelector('a').href,
      }),
    });
    if (!response.ok) throw new Error('Request failed');
    const finding = await response.json();
    if (request !== controller) return;
    if (!finding.externally_verified) throw new Error('Source unavailable');
    display(finding);
  } catch {
    if (request !== controller) return;
    status.textContent = '这次没读到依据。';
    retry.hidden = false;
  } finally {
    if (request === controller) {
      get('answer').setAttribute('aria-busy', 'false');
      request = null;
    }
  }
}

for (const tab of tabs) tab.addEventListener('click', () => choose(tab.dataset.case));
for (const example of examples) example.querySelector('.quote').addEventListener('click', check);
retry.addEventListener('click', check);
evidenceButton.addEventListener('click', () => showEvidence(evidence.hidden));
copyButton.addEventListener('click', async () => {
  const text = draft.value;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (draft.value === text) get('copy-status').textContent = '已复制';
  } catch {
    if (draft.value !== text) return;
    draft.hidden = false;
    draft.focus();
    draft.select();
    get('copy-status').textContent = '已选中，可手动复制';
  }
});
