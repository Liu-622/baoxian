// point.js —— 网页入口的点查体验：粘贴 → 开启点查 → 点一句
// 复用与扩展完全相同的 /api/verify-claim 接口和文案规则。
'use strict';

(function () {
  const $ = (s, el = document) => el.querySelector(s);


  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const ST = { token: 0, hl: null, tip: null };

  // 视图切换
  document.querySelectorAll('button[data-view]').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('button[data-view]').forEach((item) => {
        item.classList.toggle('active', item === b);
        item.setAttribute('aria-pressed', String(item === b));
      });
      const v = b.dataset.view;
      $('#viewPoint').hidden = v !== 'point';
      $('#viewFull').hidden = v !== 'full';
      hideTip();
    });
  });

  // 能力提示
  fetch('/api/capabilities').then((r) => r.json()).then((c) => {
    const el = $('#pcCaps');
    if (!el) return;
    el.textContent = c.scope === 'public_documents' ? '点查结果可展开本次读到的资料。' : c.live_enabled
      ? '可联网核验官方资料'
      : '联网核验尚未启用。';
  }).catch(() => {});

  // 开始点查
  $('#pcStart').addEventListener('click', () => {
    const text = ($('#pcArticle').value || '').trim();
    if (text.length < 4) {
      showHint('请粘贴一句或一段教程');
      return;
    }
    renderStage(text);
  });

  $('#pcSample').addEventListener('click', () => {
    const sample = window.BaoxianWeb.currentSample();
    if (!sample) { showHint('示例暂时不可用。'); return; }
    $('#pcArticle').value = sample.text;
    $('#pcDate').value = sample.publishedAt;
    renderStage(sample.text);
  });

  $('#pcReedit').addEventListener('click', () => {
    $('#pcStage').hidden = true;
    $('#pcInputCard').hidden = false;
    hideTip();
  });

  function renderStage(text) {
    ST.sample = window.BaoxianWeb.sampleFor(text);
    $('#pcInputCard').hidden = true;
    const box = $('#pcArticleBox');
    // 按段落渲染，保留原文，供逐句点击
    const paras = text.split(/\n+/).filter((p) => p.trim());
    box.innerHTML = paras.map((p) => `<p class="pc-p">${esc(p)}</p>`).join('');
    $('#pcStage').hidden = false;
    hideTip();
    showHint('点正文里的任意一句话');
  }

  // 点击取句
  $('#pcArticleBox').addEventListener('click', (e) => {
    const p = e.target.closest('.pc-p');
    if (!p) return;
    const sel = window.getSelection();
    let claim = '';
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      claim = sel.toString().trim();
    }
    if (!claim) {
      const node = pickNode(p, e.clientX, e.clientY);
      if (!node) return;
      claim = sentenceAt(node.node, node.offset);
      if (node.node && node.start != null) {
        highlight(node.node, node.start, node.end);
      }
    } else {
      clearHl();
    }
    if (!claim || claim.length < 4) return;
    // 上文：本段前一句，帮助消解指代
    const ctx = p.textContent.slice(0, 160);
    ask({ claim, context: ctx, sourceUrl: ST.sample?.url, publishedAt: $('#pcDate').value });
  });

  function pickNode(root, x, y) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = w.nextNode())) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      for (const rect of r.getClientRects()) {
        if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) {
          let off = Math.floor((n.nodeValue || '').length / 2);
          if (document.caretRangeFromPoint) {
            const cr = document.caretRangeFromPoint(x, y);
            if (cr && cr.startContainer === n) off = cr.startOffset;
          }
          return { node: n, offset: off };
        }
      }
    }
    return null;
  }

  const NO_BREAK = /[0-9A-Za-z:._\-\/\\%]$/;
  function isAbbrev(t, i) {
    const ch = t[i], prev = t[i - 1] || '', next = t[i + 1] || '';
    if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) return true;
    if (ch === ':' && next === '/') return true;
    if (ch === '/' && (prev === '/' || prev === ':')) return true;
    if (ch === ':' && /[A-Za-z]/.test(prev) && /[\\/]/.test(next)) return true;
    return false;
  }
  function sentenceAt(node, offset) {
    const full = node.nodeValue || '';
    const END = /[。！？；\n]/;
    let s = offset, e = offset;
    while (s > 0) { const c = full[s - 1]; if (END.test(c) && !isAbbrev(full, s - 1)) break; s--; }
    while (e < full.length) { const c = full[e]; if (END.test(c) && !isAbbrev(full, e)) { e++; break; } e++; }
    const text = full.slice(s, e).trim();
    node.__bxRange = { start: s, end: e };
    return text;
  }
  function highlight(node, start, end) {
    clearHl();
    const full = node.nodeValue || '';
    if (start == null || end == null || start >= end || end > full.length) return;
    const span = document.createElement('span');
    span.className = 'bx-pc-hl';
    span.textContent = full.slice(start, end);
    const frag = document.createDocumentFragment();
    if (full.slice(0, start)) frag.appendChild(document.createTextNode(full.slice(0, start)));
    frag.appendChild(span);
    if (full.slice(end)) frag.appendChild(document.createTextNode(full.slice(end)));
    node.parentNode.replaceChild(frag, node);
    ST.hl = span;
  }
  function clearHl() {
    if (ST.hl && ST.hl.parentNode) {
      const p = ST.hl.parentNode;
      p.replaceChild(document.createTextNode(ST.hl.textContent), ST.hl);
      p.normalize();
    }
    ST.hl = null;
  }

  // 问服务端
  async function ask(ctx, condition, force) {
    const my = ++ST.token;
    const tip = ensureTip();
    tip.className = 'bx-tip2 show bottom loading';
    tip.innerHTML = `<div class="bx2-head"><span class="bx2-lbl">正在核验这句话…</span>
      <button class="bx2-x" type="button" aria-label="关闭">✕</button></div>
      <div class="bx2-sent">${esc(ctx.claim.slice(0, 80))}</div>`;
    bindClose(tip);
    positionTip(tip);

    let d;
    try {
      const res = await fetch('/api/verify-claim', {
        signal: AbortSignal.timeout(35000),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: 'web_' + Date.now().toString(36),
          claimText: ctx.claim,
          context: ctx.context || '',
          product: '',
          condition: condition || '',
          sourceUrl: ctx.sourceUrl || '',
          publishedAt: ctx.publishedAt || '',
          answerId: ctx.answerId || '',
          forceRefresh: !!force
        })
      });
      if (!res.ok) throw new Error('服务请求失败');
      d = await res.json();
    } catch (e) {
      const off = e && (e.name === 'TypeError' || /fetch|connect|refused|Failed/i.test(String(e.message)));
      d = {
        status: 'insufficient_evidence',
        result: 'unverified',
        error_code: /Timeout|Abort/.test(e.name || '') ? 'timeout' : 'no_model',
        conclusion: /Timeout|Abort/.test(e.name || '') ? '请求超时，请重试。' : off ? '连不上保鲜服务：确认本地服务开着（端口 8731）' : '核验请求失败：' + (e && e.message ? e.message : '未知错误')
      };
    }
    if (my !== ST.token) return; // 迟到的结果丢弃
    render(tip, d, ctx, condition);
  }

  function ensureTip() {
    if (ST.tip && document.body.contains(ST.tip)) return ST.tip;
    const t = $('#pcTip');
    ST.tip = t;
    return t;
  }
  function hideTip() {
    ST.token++;
    const t = $('#pcTip');
    if (t) { t.classList.remove('show'); t.innerHTML = ''; }
    clearHl();
  }
  function bindClose(t) {
    const x = t.querySelector('.bx2-x');
    if (x) x.addEventListener('click', (e) => { e.stopPropagation(); hideTip(); });
  }
  function positionTip() { /* 网页端固定为底栏，见 CSS */ }

  function render(tip, finding, ctx, condition) {
    const followup = finding.followup;
    const options = followup && Array.isArray(followup.options) ? followup.options : [];
    const canRevise = finding.externally_verified && finding.revised && !finding.patch?.text;
    tip.className = 'bx-tip2 show bottom';
    tip.innerHTML = '<div class="bx2-head"><span class="bx2-lbl">单句核验</span>'
      + '<button type="button" class="bx2-x" aria-label="关闭">✕</button></div>'
      + '<p class="bx2-sent">' + esc(ctx.claim) + '</p>'
      + window.BaoxianWeb.renderFinding(finding, undefined, ctx.publishedAt)
      + (options.length ? '<div class="bx2-ask"><div class="bx2-q">' + esc(followup.question)
        + '</div><div class="bx2-opts">' + options.map((option, index) =>
          '<button type="button" class="bx2-opt" data-option="' + index + '">' + esc(option) + '</button>').join('') + '</div></div>' : '')
      + (canRevise ? '<details class="finding-sources"><summary>建议修订</summary><blockquote>'
        + esc(finding.revised) + '</blockquote><button type="button" class="bx2-copy">复制修订句</button></details>' : '')
      + '<button type="button" class="bx2-retry quiet">重新核验</button>';

    bindClose(tip);
    tip.querySelector('.bx2-retry').addEventListener('click', () => ask(ctx, condition, true));
    tip.querySelectorAll('[data-option]').forEach((button) => {
      button.addEventListener('click', () => ask(ctx, options[Number(button.dataset.option)]));
    });
    const copy = tip.querySelector('.bx2-copy');
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(finding.revised); copy.textContent = '已复制'; }
      catch { copy.textContent = '复制失败'; }
    });
  }

  function showHint(msg) {
    const h = $('#pcHint');
    if (!h) return;
    h.textContent = msg;
    h.classList.add('show');
    clearTimeout(h.__t);
    h.__t = setTimeout(() => h.classList.remove('show'), 2600);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideTip();
  });
})();
