// pointcheck.js —— 「保鲜」点查模式：点一句 → 单句核验 → 原句旁小浮窗
//
// 交互原则（对应验收 B 组）：
//   · 默认保持正常阅读，点查是一个可开关的模式
//   · 一次只开一个浮窗；Esc / 点外部 / 关闭按钮都能收起
//   · 浮窗先出现再异步填结果，绝不假装进度
//   · 快点点 A 再点 B，A 的迟到结果不得覆盖 B（用 token 作废）
'use strict';

(function () {
  // 避免重复注入
  if (window.__BX_POINTCHECK__) return;
  window.__BX_POINTCHECK__ = true;

  const EST = {
    enabled: false,        // 点查模式开关
    apiBase: 'http://127.0.0.1:8731',
    tip: null,             // 当前浮窗
    token: 0,              // 请求作废令牌
    current: null,         // 当前查询上下文
    hl: null,              // 当前高亮 span
    lastAsked: null        // 上一次的说明是否已提示
  };

  const LABEL = {
    still_supported: '今天仍适用',
    confirmed_change: '今天已不适用',
    conditional_change: '取决于条件',
    author_statement: '作者自述',
    opinion: '作者观点',
    interpretation: '原文解读',
    reading_context: '原文解读',
    reference_material: '资料参考',
    pending: '正在查看',
    insufficient_evidence: '原文解读'
  };
  // 失败原因 → 一行短因（不暴露内部阶段名）
  const REASON = {
    no_claim: '这句话没有可核验的时效主张',
    need_selection: '没定位到完整句子，请划选后再查',
    no_model: '实时核验暂不可用',
    no_search: '联网没有找到候选资料',
    no_fetch: '找到了相关页面，但读不到正文',
    model_fail: '判定服务暂时没响应',
    quote_not_found: '资料尚不能确认这句的当前状态',
    secondary_only: '仅找到相关资料，仍需交叉核对',
    missing_condition: '尚未找到能直接回答这句的资料',
    timeout: '没在限定时间内查完，可点「重试」'
  };

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  // ---------- API 地址 ----------
  function loadApiBase() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get(['apiBase'], (r) => {
          if (r && r.apiBase) EST.apiBase = r.apiBase;
          resolve();
        });
      } catch (e) { resolve(); }
    });
  }

  // ---------- 句子提取：从点击处取完整句子 ----------
  // 关键：中文标点断句，但不得在 C:\、https://、3.8、v1.2.3 中间断开
  const SENT_END = /[。！？；\n]/;
  const NO_BREAK_BEFORE = /[0-9A-Za-z:._\-\/\\%]$/;

  function isAbbrev(text, i) {
    // i 为句末标点位置，检查是否是 . 且处在数字/路径/域名/版本号中
    const ch = text[i];
    if (ch !== '.' && ch !== ':' && ch !== '/') return false;
    const prev = text[i - 1] || '';
    const next = text[i + 1] || '';
    // 版本号 3.8 / 1.2.3
    if (ch === '.' && /\d/.test(prev) && /\d/.test(next)) return true;
    // 域名 https:// 与路径分隔
    if (ch === ':' && next === '/') return true;
    if (ch === '/' && (prev === '/' || prev === ':')) return true;
    // Windows 盘符 C:\
    if (ch === ':' && /[A-Za-z]/.test(prev) && /[\\/]/.test(next)) return true;
    return false;
  }

  // 标题/小标题不是"作者提出的主张"，不该被当成一句话去查真伪。
  // 判断依据：节点所在块是 h1–h6；或整块文字与页面大标题（h1/h2、知乎题名）相同。
  // 只认结构信号，不靠"字数短"猜——短句也可能是真主张（"免费版上限 5MB。"）。
  function isHeadingNode(node) {
    const el = node && node.parentElement;
    if (!el) return false;
    const block = el.closest('h1,h2,h3,h4,h5,h6,blockquote header');
    if (block) return true;
    const own = (el.innerText || el.textContent || '').replace(/\s+/g, '').trim();
    if (!own || own.length > 60) return false;
    const heads = document.querySelectorAll(
      'h1,h2,.QuestionHeader-title,.Post-Title,.Title,.RichText h1,.RichText h2'
    );
    for (const h of heads) {
      if (h.contains(el)) return true;
      const t = (h.innerText || h.textContent || '').replace(/\s+/g, '').trim();
      // 克隆出来的节点不在文档里时 innerText 可能取不到，用 textContent 兜住
      const tt = t || (h.textContent || '').replace(/\s+/g, '').trim();
      if (tt && tt === own) return true;
    }
    return false;
  }

  function expandToSentence(node, offset) {
    const full = node.nodeValue || '';
    if (!full.trim()) return null;
    if (isHeadingNode(node)) return null;

    // 向前找起点
    let start = offset;
    while (start > 0) {
      const c = full[start - 1];
      if (SENT_END.test(c) && !isAbbrev(full, start - 1)) break;
      // 在数字/路径中间不切
      if (/[.:、]/.test(c) && isAbbrev(full, start - 1)) { start--; continue; }
      start--;
    }
    // 向后找终点
    let end = offset;
    while (end < full.length) {
      const c = full[end];
      if (SENT_END.test(c) && !isAbbrev(full, end)) { end++; break; }
      end++;
    }

    let text = full.slice(start, end).trim();
    // 去掉前导空白后的偏移修正
    const lead = full.slice(start, end).length - full.slice(start, end).replace(/^\s+/, '').length;
    start += lead;

    // 允许跨行/跨节点扩展：优先只用本节点，够长就返回
    if (text.length >= 6) return { text, start, end, node };

    // 太短时，向上合并到块级容器的整段里再切
    const block = node.parentElement && node.parentElement.closest('p,li,div');
    if (block) {
      const bt = block.innerText || '';
      const idx = bt.indexOf(text);
      if (idx >= 0 && bt.length > text.length) {
        const seg = sliceFrom(bt, idx, idx + text.length);
        if (seg && seg.length >= 6) return { text: seg, start: -1, end: -1, node: null, block, blockText: bt, blockStart: idx };
      }
    }
    return text.length ? { text, start, end, node } : null;
  }

  // 在整段文本里按同一套规则切出完整句子
  function sliceFrom(full, from, to) {
    let start = from;
    while (start > 0) {
      const c = full[start - 1];
      if (SENT_END.test(c) && !isAbbrev(full, start - 1)) break;
      start--;
    }
    let end = to;
    while (end < full.length) {
      const c = full[end];
      if (SENT_END.test(c) && !isAbbrev(full, end)) { end++; break; }
      end++;
    }
    const s = full.slice(start, end).trim();
    return s.length >= 4 ? s : null;
  }

  // ---------- 定位所属回答 / 文章 ----------
  function findAnswerRoot(el) {
    let n = el;
    while (n && n !== document.body) {
      if (n.matches && n.matches('.AnswerItem, .List-item, .ContentItem, .Post, article, .RichContent')) {
        // .List-item 包着回答，往上再确认一层
        return n;
      }
      n = n.parentElement;
    }
    return el.closest('.RichText, .RichContent-inner') || null;
  }

  function collectAnswerMeta(root, textNode) {
    const meta = { answerId: '', link: '', date: '', modified: '', product: '' };
    if (!root) return meta;

    // 回答标识：优先用 data-zop / data-za 里的 id，其次用"回答链接里的 answer id"
    const card = root.closest('.AnswerItem, .List-item, .ContentItem, .Post') || root;

    // 关键顺序：先取链接里的 answer id（唯一且稳定）。
    // 只取卡片前 200 字做哈希是不够的——两条回答开头常常都是"谢邀…"，
    // 会让第二条被认成第一条，浮窗也就绑错。
    const linkEl = card.querySelector && (card.querySelector('a[href*="/answer/"]') || card.querySelector('meta[itemprop="url"]'));
    if (linkEl) {
      const href = linkEl.getAttribute('href') || linkEl.getAttribute('content') || '';
      if (href) {
        meta.link = href.startsWith('//') ? 'https:' + href : href;
        const m = href.match(/\/answer\/(\d+)/);
        if (m) meta.answerId = 'a' + m[1];
        const zp = href.match(/\/p\/(\d+)/);
        if (!meta.answerId && zp) meta.answerId = 'p' + zp[1];
      }
    }
    const idAttr = card.getAttribute && (card.getAttribute('name') || card.getAttribute('data-zop-id'));
    if (!meta.answerId && idAttr) meta.answerId = 'n' + idAttr;

    if (!meta.answerId) {
      // 最后退化：用"同类元素中的序号 + 卡片长度 + 结尾文字"做哈希。
      // 比起只用开头文字，这样对"两条回答开头相同"也能区分开。
      const peers = card.parentElement
        ? Array.from(card.parentElement.children).filter((el) => el.matches && el.matches('.AnswerItem, .List-item, .ContentItem, .Post'))
        : [];
      const idx = peers.indexOf(card);
      const txt = card.innerText || '';
      meta.answerId = 'h' + hashStr(`${idx}|${txt.length}|${txt.slice(-160)}`);
    }

    // 日期：找 time 元素或 itemprop=datePublished
    const head = card.querySelector && card.querySelector('meta[itemprop="datePublished"]');
    const mod = card.querySelector && card.querySelector('meta[itemprop="dateModified"]');
    const t = (head || mod || (card.querySelector && card.querySelector('time')));
    // 发表时间与编辑时间分开记：编辑时间不能当发表时间用
    if (head) meta.date = head.getAttribute('content') || head.getAttribute('datetime') || '';
    else if (t) meta.date = t.getAttribute('content') || t.getAttribute('datetime') || (t.innerText || '');
    if (mod) meta.modified = mod.getAttribute('content') || mod.getAttribute('datetime') || '';
    return meta;
  }

  function hashStr(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
  }

  // 上文：帮助模型消解"它/这个版本"指的是什么。
  // v1 只读前一个兄弟元素，知乎里常规段落是 <p>，正文往往连续多个 <p>，
  // 而且"个人版/商业版"这种关键限定常写在同一段的**前一句**里，
  // 所以这里三段一起取：本段内该句之前 → 前一段 → 前两段。
  function collectContext(block, sentence) {
    if (!block) return '';
    const parts = [];

    // 1) 同一段、该句之前的文字（最关键：「个人版」常在上一句）
    try {
      const fullText = block.innerText || block.textContent || '';
      const idx = sentence ? fullText.indexOf(sentence) : -1;
      if (idx > 0) {
        const before = fullText.slice(0, idx).trim();
        if (before) parts.push(before.slice(-160));
      }
    } catch (e) { /* ignore */ }

    // 2) 前一个同级块 + 前两个同级块
    let prev = block.previousElementSibling;
    for (let i = 0; i < 2 && prev; i++) {
      const t = (prev.innerText || prev.textContent || '').trim();
      if (t) parts.push(t.slice(-160));
      prev = prev.previousElementSibling;
    }

    // 3) 都没有时，退到父容器里靠前的文字
    if (!parts.length && block.parentElement) {
      const pt = (block.parentElement.innerText || '').trim();
      if (pt) parts.push(pt.slice(0, 160));
    }

    // 从远到近拼，让"紧邻的上一句"离原句最近，模型更容易对齐
    return parts.reverse().join(' ');
  }

  // 抓取所在页面的发布时间：编辑时间不能当作发表时间
  function collectPublishedAt() {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return '';
      const raw = el.getAttribute('content') || el.getAttribute('datetime') || el.innerText || '';
      return String(raw).trim();
    };
    // 优先明确的发布时间
    const direct = pick('meta[property="article:published_time"]')
      || pick('meta[itemprop="datePublished"]')
      || pick('time[datetime]')
      || pick('meta[name="publishdate"]');
    if (direct) return direct.slice(0, 32);
    // 其次才看正文里"发布于"这类文字；"编辑于/修改于"不是发表时间，直接放弃
    const body = document.body ? document.body.innerText.slice(0, 4000) : '';
    const m = body.match(/(?:发布于|发表于|创建于)\s*([0-9]{4}[-年./][0-9]{1,2}[-月./][0-9]{1,2})/);
    if (m) return m[1];
    return '';
  }

  // ---------- 浮窗 ----------
  function ensureTip() {
    if (EST.tip && document.body.contains(EST.tip)) return EST.tip;
    const t = document.createElement('div');
    t.className = 'bx-tip2';
    t.setAttribute('role', 'dialog');
    t.setAttribute('aria-live', 'polite');
    t.addEventListener('mousedown', (e) => e.stopPropagation());
    t.addEventListener('click', (e) => e.stopPropagation());
    document.body.appendChild(t);
    EST.tip = t;
    return t;
  }

  function closeTip() {
    EST.token++; // 作废在途请求
    if (EST.tip) { EST.tip.classList.remove('show'); EST.tip.innerHTML = ''; }
    clearHighlight();
    EST.current = null;
  }

  function clearHighlight() {
    if (EST.hl && EST.hl.parentNode) {
      const p = EST.hl.parentNode;
      p.replaceChild(document.createTextNode(EST.hl.textContent), EST.hl);
      p.normalize();
    }
    EST.hl = null;
    document.querySelectorAll('.bx-pc-hl').forEach((el) => {
      const p = el.parentNode;
      if (p) { p.replaceChild(document.createTextNode(el.textContent), el); p.normalize(); }
    });
  }

  function highlight(node, start, end) {
    try {
      if (!node || start == null || end == null || start >= end) return null;
      const full = node.nodeValue || '';
      if (end > full.length) return null;
      const before = full.slice(0, start);
      const mid = full.slice(start, end);
      const after = full.slice(end);
      const span = document.createElement('span');
      span.className = 'bx-pc-hl';
      span.textContent = mid;
      const frag = document.createDocumentFragment();
      if (before) frag.appendChild(document.createTextNode(before));
      frag.appendChild(span);
      if (after) frag.appendChild(document.createTextNode(after));
      node.parentNode.replaceChild(frag, node);
      EST.hl = span;
      return span;
    } catch (e) { return null; }
  }

  // 浮窗定位：避开原句，贴近视口边缘时自动换位；窄屏走底部
  function positionTip(t, anchorEl) {
    const narrow = window.innerWidth < 720;
    t.classList.toggle('bottom', narrow);
    if (narrow) {
      t.style.left = '';
      t.style.top = '';
      return;
    }
    const r = anchorEl ? anchorEl.getBoundingClientRect() : { left: 100, right: 300, top: 200, bottom: 220, width: 200 };
    const w = t.offsetWidth || 340;
    const h = t.offsetHeight || 180;
    const m = 12, gap = 10;

    let left;
    if (window.innerWidth - r.right - m >= w + gap) left = r.right + gap;
    else if (r.left - m >= w + gap) left = r.left - w - gap;
    else left = Math.max(m, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - m));

    let top = r.top - 4;
    if (top + h > window.innerHeight - m) top = window.innerHeight - h - m;
    if (top < m) top = m;

    t.style.left = Math.round(left) + 'px';
    t.style.top = Math.round(top) + 'px';
  }

  function renderLoading(claimText) {
    const t = ensureTip();
    t.className = 'bx-tip2 show loading';
    t.innerHTML = `
      <div class="bx2-head"><span class="bx2-dot"></span><span class="bx2-lbl">正在查看这句话，最多等待 30 秒…</span>
        <button class="bx2-x" aria-label="关闭">✕</button></div>
      <div class="bx2-sent">${esc(claimText.slice(0, 80))}${claimText.length > 80 ? '…' : ''}</div>`;
    bindClose(t);
    return t;
  }

  function renderResult(d, ctx) {
    const t = ensureTip();
    const st = d.status || 'insufficient_evidence';
    const unjudged = d.result_reason === 'not_judged' || d.error_code === 'no_claim';
    const label = unjudged ? '无需时效核验' : d.partial ? '已核实部分说法' : d.result_label || LABEL[st] || '本次未完成';
    const modeChip = unjudged ? '' : d.source_mode === 'live'
      ? '<span class="bx2-mode live">本次联网</span>'
      : (d.from_cache ? '<span class="bx2-mode cache">历史核验</span>'
        : '<span class="bx2-mode local">未联网</span>');

    // 一行来源摘要
    const ev0 = (d.evidence || []).find((item) => item.tier !== 'original');
    let srcLine;
    if (ev0) {
      const siteName = shortHost(ev0.url);
      srcLine = `<button class="bx2-src" data-act="detail">${esc(d.source_label || siteName)} · 展开</button>`;
    } else if (!d.conclusion && !unjudged) {
      const why = REASON[d.error_code] || '未取得能回答这句的资料';
      srcLine = `<span class="bx2-nosrc">${esc(why)}</span>`;
    } else srcLine = '';

    // 条件追问
    let ask = '';
    if (d.followup && d.followup.question) {
      ask = `<div class="bx2-ask"><div class="bx2-q">${esc(d.followup.question)}</div>
        <div class="bx2-opts">${d.followup.options.map((o) =>
          `<button class="bx2-opt" data-cond="${esc(o)}">${esc(o)}</button>`).join('')}
          <button class="bx2-opt ghost" data-cond="不确定">不确定</button></div></div>`;
    }

    // 拆成两句独立主张
    let multi = '';
    if (Array.isArray(d.claims) && d.claims.length > 1) {
      multi = `<div class="bx2-multi"><div class="bx2-mh">这句包含两项说法</div>
        ${d.claims.map((c) => `<div class="bx2-mi"><b>${esc(LABEL[c.status] || c.status || '')}</b> ${esc(c.part || '')}：${esc(c.conclusion || '')}</div>`).join('')}</div>`;
    }

    t.className = 'bx-tip2 show ' + st;
    // 长条件不能整行不渲染（v1 里 condition.length >= 60 直接消失，用户看到的结论就没有前提了）
    const condHtml = d.condition
      ? (String(d.condition).length <= 60
        ? `<div class="bx2-cond">${esc(d.condition)}</div>`
        : `<div class="bx2-cond fold"><span class="bx2-cond-t">${esc(String(d.condition).slice(0, 60))}…</span>
             <button class="bx2-more" data-act="cond">展开条件</button></div>`)
      : '';
    // 已确定结论也提供重新核验（证据会变，用户有权重查）
    const retryBtn = ctx
      ? (d.error_code && !(d.evidence || []).length
        ? '<button class="bx2-retry" aria-label="重试">重试</button>'
        : '<button class="bx2-retry quiet" aria-label="重新核验">重新核验</button>')
      : '';
    t.innerHTML = `
      <div class="bx2-head">
        <span class="bx2-status ${st}"><i></i>${esc(label)}</span>
        ${modeChip}
        <button class="bx2-x" aria-label="关闭">✕</button>
      </div>
      ${unjudged ? '' : `<div class="bx2-concl">${esc(d.conclusion || '')}</div>`}
      ${d.partial && d.missing_reason ? `<div class="bx2-cond">${esc(d.missing_reason)}</div>` : ''}
      ${window.BX_TIME?.changeBlock?.(d.change_event) || ''}
      ${unjudged ? '' : condHtml + multi + ask}
      ${srcLine ? `<div class="bx2-foot">${srcLine}</div>` : ''}
      <div class="bx2-detail" hidden></div>
      ${retryBtn}`;

    bindClose(t);
    const rt = t.querySelector('.bx2-retry');
    if (rt) {
      rt.addEventListener('click', () => {
        // 失败态走"换个说法再查"：保留原句但强制刷新；
        // 已确定态走"重新核验"：同为强制刷新，语义不同但动作一致
        if (ctx) { ctx.forceRefresh = true; queryClaim(ctx); }
      });
    }
    const cm = t.querySelector('[data-act="cond"]');
    if (cm) {
      cm.addEventListener('click', () => {
        const box = cm.closest('.bx2-cond');
        const full = String(d.condition);
        box.classList.toggle('fold');
        if (box.classList.contains('fold')) {
          box.querySelector('.bx2-cond-t').textContent = full.slice(0, 60) + '…';
          cm.textContent = '展开条件';
        } else {
          box.querySelector('.bx2-cond-t').textContent = full;
          cm.textContent = '收起';
        }
      });
    }
    t.querySelectorAll('.bx2-opt').forEach((b) => {
      b.addEventListener('click', () => {
        const cond = b.dataset.cond;
        if (cond === '不确定') return showAllConditions(d);
        if (ctx) requery(ctx, cond);
      });
    });
    const det = t.querySelector('[data-act="detail"]');
    if (det) det.addEventListener('click', () => toggleDetail(t, d));
    positionTip(t, EST.hl || (ctx && ctx.anchor));
  }

  // 查不到时说明"查了什么"，避免看起来像没反应
  function whyLine(d) {
    if (!d.error_code) return '';
    const tr = d.trace || {};
    const q = (tr.queries || []).slice(0, 2).map(esc).join(' / ');
    if (!q) return '';
    const prod = (tr.plan && tr.plan.product) || '';
    return '<div class="bx2-why">' + (prod ? '识别为「' + esc(prod) + '」；' : '') + '查了：' + q + '</div>';
  }

  function shortHost(url) {
    try {
      const h = new URL(url).hostname.replace(/^www\./, '');
      return h;
    } catch (e) { return '来源'; }
  }

  function toggleDetail(t, d) {
    const box = t.querySelector('.bx2-detail');
    if (!box) return;
    if (!box.hidden) { box.hidden = true; return; }
    const evs = (d.evidence || []).slice(0, d.change_event ? 6 : 2);
    box.innerHTML = evs.map((ev) => `
      <div class="bx2-ev">
        ${ev.url ? `<a class="bx2-ev-t" href="${esc(ev.url)}" target="_blank" rel="noopener">${esc(ev.title || shortHost(ev.url))}</a>` : `<b>${esc(ev.title || '当前选文')}</b>`}
        <div class="bx2-ev-q">${esc(ev.quote || '')}</div>
        <div class="bx2-ev-m">${esc(shortHost(ev.url))}${ev.fetched_at ? ' · 读取于 ' + esc(ev.fetched_at.slice(0,10)) : ' · 用户提供的原文'}${ev.published_date ? ' · 发布 ' + esc(ev.published_date) : ''}</div>
      </div>`).join('') || '<div class="bx2-ev-m">没有可展开的依据。</div>';

    // 调试信息全部收进展开层，不占主面板
    const ap = d.applicability || {};
    const meta = [];
    if (d.requestId) meta.push('请求 ' + d.requestId);
    if (typeof d.duration_ms === 'number') meta.push('耗时 ' + (d.duration_ms / 1000).toFixed(1) + 's');
    if (d.source_mode) meta.push('来源 ' + ({ live: '本次联网', cache: '缓存', coalesced: '合并请求' }[d.source_mode] || d.source_mode));
    if (d.caller_request_id) meta.push('调用方 ' + d.caller_request_id);
    if (meta.length) box.innerHTML += `<div class="bx2-meta">${esc(meta.join(' · '))}</div>`;

    const rows = [];
    if (ap.as_of) rows.push(`核验日 ${esc(ap.as_of)}`);
    if (ap.tutorial_published_at) rows.push(`教程发布 ${esc(ap.tutorial_published_at)}`);
    if (d.context) rows.push(`所用上文：${esc(d.context)}`);
    if (d.history_unverified) rows.push('历史沿革缺少官方变更公告，已隐藏');
    if (rows.length) box.innerHTML += `<div class="bx2-metabox">${rows.map((r) => `<div>${r}</div>`).join('')}</div>`;

    const draft = d.patch?.text || d.revised;
    if (draft) {
      box.innerHTML += `<div class="bx2-rev"><div class="bx2-rev-h">作者补充草稿</div>
        <div class="bx2-rev-t">${esc(draft)}</div>
        <button class="bx2-copy" data-rev="1">复制草稿</button></div>`;
    }
    box.hidden = false;
    const cp = box.querySelector('[data-rev]');
    if (cp) {
      cp.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(draft); cp.textContent = '已复制 ✓'; }
        catch (e) { cp.textContent = '复制失败'; }
        setTimeout(() => { cp.textContent = '复制草稿'; }, 1500);
      });
    }
    positionTip(t, EST.hl);
  }

  function showAllConditions(d) {
    const t = ensureTip();
    const box = t.querySelector('.bx2-detail');
    if (!box) return;
    box.hidden = false;
    box.innerHTML = `<div class="bx2-ev-m">结论会随条件不同：</div>
      <div class="bx2-cond-list">
        <div>· 已核验：${esc(d.condition || '默认条件')}</div>
        <div>· 其他条件需要重新查询才能确认，点上方选项可分别核验。</div>
      </div>`;
    positionTip(t, EST.hl);
  }

  function bindClose(t) {
    const x = t.querySelector('.bx2-x');
    if (x) x.addEventListener('click', (e) => { e.stopPropagation(); closeTip(); });
    t.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));
  }

  // ---------- 单句核验 ----------
  async function queryClaim(ctx) {
    const myToken = ++EST.token;
    const t = renderLoading(ctx.claimText);
    // 每次请求打上指纹，迟到结果必须与当前指纹一致才允许渲染
    ctx._reqId = 'q_' + myToken + '_' + Date.now().toString(36);
    t.setAttribute('data-req', ctx._reqId);
    positionTip(t, ctx.anchor);
    const started = Date.now();

    let d;
    try {
      d = await postClaim(ctx);
    } catch (e) {
      const m = String((e && e.message) || e);
      const offline = /failed to fetch|networkerror|refused|ERR_|没有响应|no response|ext:/i.test(m);
      d = {
        status: 'insufficient_evidence',
        error_code: offline ? 'no_model' : 'model_fail',
        source_mode: 'unavailable',
        conclusion: offline
          ? '连不上本地保鲜服务：先双击项目里的 start 脚本启动，再来点这句'
          : '核验没走通：' + m.slice(0, 60)
      };
    }
    // 迟到的结果直接丢弃：不允许覆盖后点的那句
    // 这里同时处理两种迟到：A 先点、B 后点（B 覆盖 A），以及关窗后再点同一句（旧请求迟到）。
    // 只比 token 号不够——关窗再点会拿到"更大"的 token 而放行旧结果，
    // 所以再核对一次请求指纹：句子/上下文/条件/回答都必须同一次。
    if (myToken !== EST.token) return;
    if (EST.current !== ctx) return;
    if (!EST.tip || !EST.tip.classList.contains('show')) return;
    if (EST.tip.getAttribute('data-req') !== ctx._reqId) return;

    d === null
      ? null
      : renderResult(d, ctx);
  }

  function postClaim(ctx) {
    const post = findAnswerContainers().find((node) => node.contains(ctx.anchor));
    const body = post ? readPostBody(post) : null;
    const index = body?.text.indexOf(ctx.claimText) ?? -1;
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        type: 'BX_VERIFY_CLAIM',
        payload: {
          requestId: 'pc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          claimText: ctx.claimText,
          context: ctx.context || '',
          product: ctx.product || '',
          answerId: ctx.answerId || '',
          sourceUrl: ctx.link || location.href,
          links: index >= 0 ? extractLinks(post, body) : [],
          claimOffset: index,
          // 发表时间优先用回答卡片的 datePublished；没有则退到页面级发布时间。
          // 编辑时间（ctx.modified）绝不充作发表时间。
          publishedAt: ctx.date || collectPublishedAt(),
          condition: ctx.condition || '',
          forceRefresh: !!ctx.forceRefresh
        }
      }, (resp) => {
        if (chrome.runtime.lastError) return reject(new Error('ext:' + chrome.runtime.lastError.message));
        if (!resp) return reject(new Error('no response'));
        // 服务端/后台已经给出四态结构时优先用它，别把可用信息丢成一句"请求失败"
        if (!resp.ok) {
          if (resp.data && resp.data.status) return resolve(resp.data);
          return reject(new Error(resp.error || 'request failed'));
        }
        resolve(resp.data);
      });
    });
  }

  function requery(ctx, condition) {
    ctx.condition = condition;
    ctx.forceRefresh = false;
    queryClaim(ctx);
  }

  // ---------- 点击处理 ----------
  function onClick(e) {
    if (!EST.enabled) return;
    // 已有浮窗内的点击不处理
    if (e.target.closest('.bx-tip2')) return;
    // 交互元素放行：链接、按钮、表单、代码复制、展开全文等
    const interactive = e.target.closest(
      'a,button,input,textarea,select,label,[contenteditable="true"],' +
      '.ContentItem-actions,.RichContent-actions,.VoteButton,.CommentButton,' +
      '.Button,.CopyrightRichText-richText-copy,.RichContent-collapsedText'
    );
    if (interactive) return;

    // 有选区时优先用选区（划选 → 查这句）
    // 注意：选区是"用户在正文里拖选"，不是拖选浮窗文字。浮窗内的选区要放行，
    // 否则在浮窗里复制依据文字会误触发一次新查询。
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      const a = sel.anchorNode;
      if (a && a.parentElement && a.parentElement.closest('.bx-tip2,#bx-bar,.bx-pc-bar')) {
        return; // 浮窗里的选区，交给浏览器默认复制行为
      }
      const picked = handleSelection(sel);
      if (picked) { e.preventDefault(); e.stopPropagation(); }
      return;
    }

    // 点在空白处（没命中任何正文文本节点）→ 关闭浮窗。
    // v1 这里直接 return，浮窗会一直挂在屏幕上。
    const node = pickTextNode(e.target, e.clientX, e.clientY);
    if (!node) { closeTip(); return; }
    const info = expandToSentence(node.node, node.offset);
    // 取不到成句的内容（太短、只有标点、页脚说明之类）也按"点到了空白"处理，
    // 否则用户点页脚/导航会被莫名其妙地查一句无关的话。
    if (!info || !info.text || info.text.trim().length < 6) { closeTip(); return; }

    e.preventDefault();
    e.stopPropagation();

    // 先确认这条句子"属于哪一篇回答"，再做后续取上下文/取元信息。
    // 知乎列表页里两篇回答都是 .List-item，必须从被点的那个文本节点往上找，
    // 不能从页面级的第一个回答开始找，否则短的第二条会被绑到第一条上。
    const root = findAnswerRoot(node.node.parentElement);
    const meta = collectAnswerMeta(root, node.node);
    // 段落块也限定在该回答内部，避免跨回答取到别人的上文
    let block = node.node.parentElement && node.node.parentElement.closest('p,li,div');
    if (root && block && !root.contains(block)) block = node.node.parentElement;

    const hlEl = highlight(node.node, info.start, info.end);

    const ctx = {
      claimText: info.text,
      context: collectContext(block, info.text),
      product: '', // 交给服务端从原句推断，避免误带上别的产品
      answerId: meta.answerId,
      link: meta.link,
      date: meta.date,
      condition: '',
      anchor: hlEl || node.node.parentElement
    };
    EST.current = ctx;
    queryClaim(ctx);
  }

  // 精确到点击位置的文本节点与偏移
  // 可点查的正文容器：回答正文、专栏正文、评论正文。
  // 只靠"点在文字上"是不够的——页脚的说明文字、导航、页眉也都是文字节点，
  // 用户点它们是想要关掉浮窗/离开，不该被当成一句话去查。
  // 另外把标题类容器（标题、题名、小标题）排除在外：标题不是可核验主张。
  const BODY_SEL = 'p,.RichText,.RichContent-inner,.Post-RichText,.RichContent,.AnswerItem .RichText,' +
    '.Post-RichTextContainer,.CommentContent,.ztext';
  const TITLE_SEL = 'h1,h2,h3,h4,h5,h6,.Post-Title,.QuestionHeader,.QuestionHeader-title,' +
    '.ContentItem-title,.RichText h1,.RichText h2';

  function pickTextNode(target, x, y) {
    if (!target || target.nodeType !== 1) return null;
    // 标题/题名里点，不算命中
    if (target.closest && target.closest(TITLE_SEL)) return null;
    // 没落在正文容器里，直接不算命中
    const hostEl = target.closest ? target.closest(BODY_SEL) : null;
    if (!hostEl) return null;
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (!n.nodeValue || !n.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (n.parentElement && n.parentElement.closest('.bx-tip2,.bx-pc-hl,.bx-fab,#bx-tip,#bx-drawer,.bx2-bar,#bx-bar,.bx2-metabox,.bx2-detail')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let best = null;
    while (walker.nextNode()) {
      const n = walker.currentNode;
      const r = document.createRange();
      r.selectNodeContents(n);
      const rects = r.getClientRects();
      for (const rect of rects) {
        if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) {
          best = n; break;
        }
      }
      if (best) break;
    }
    if (!best) return null;
    // 计算点击在该节点内的字符偏移
    let offset = 0;
    const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    if (range && range.startContainer === best) offset = range.startOffset;
    else {
      // 退化：取中点
      offset = Math.floor((best.nodeValue || '').length / 2);
    }
    return { node: best, offset };
  }

  // 选区核验
  function handleSelection(sel) {
    const text = sel.toString();
    if (!text || !text.trim()) return false;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (!node || node.nodeType !== 3) return false;

    // 跨两篇回答的选区：提示重新选择
    const startRoot = findAnswerRoot(node.parentElement);
    const endNode = range.endContainer;
    const endRoot = endNode && endNode.nodeType === 3 ? findAnswerRoot(endNode.parentElement) : startRoot;
    if (startRoot && endRoot && startRoot !== endRoot) {
      showInlineHint('选区跨了两篇回答，请只在一篇里选');
      return false;
    }

    const meta = collectAnswerMeta(startRoot, node);
    const block = node.parentElement && node.parentElement.closest('p,li,div');
    const ctx = {
      claimText: text.trim().slice(0, 400),
      context: collectContext(block, text),
      product: '',
      answerId: meta.answerId,
      link: meta.link,
      date: meta.date,
      condition: '',
      anchor: block
    };
    EST.current = ctx;
    clearHighlight();
    queryClaim(ctx);
    return true;
  }

  function showInlineHint(msg) {
    let h = document.getElementById('bx-hint');
    if (!h) {
      h = document.createElement('div');
      h.id = 'bx-hint';
      document.body.appendChild(h);
    }
    h.textContent = msg;
    h.classList.add('show');
    clearTimeout(h.__t);
    h.__t = setTimeout(() => h.classList.remove('show'), 2600);
  }

  // ---------- 模式开关 ----------
  function setEnabled(on) {
    EST.enabled = !!on;
    document.documentElement.classList.toggle('bx-pc-on', EST.enabled);
    const bar = ensureBar();
    bar.classList.toggle('on', EST.enabled);
    bar.querySelector('.bx2-bar-txt').textContent = EST.enabled ? '点查已开启 · 点正文里的一句话' : '点查原句';
    // 点查开启时把"核验这篇"的整篇浮标收起来：
    // 两个入口同时挂着，用户分不清点哪个，热区也容易叠在一起。
    const fab = document.getElementById('bx-fab');
    if (fab) fab.style.display = EST.enabled ? 'none' : '';
    if (!EST.enabled) closeTip();
    try { chrome.storage.local.set({ pointcheck: EST.enabled }); } catch (e) {}
  }

  function ensureBar() {
    let bar = document.getElementById('bx-bar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'bx-bar';
    bar.innerHTML = `<button class="bx2-bar-btn" title="开启后点击正文任意一句即可核验">
      <span class="bx2-bar-ico">◉</span><span class="bx2-bar-txt">点查原句</span></button>`;
    bar.querySelector('.bx2-bar-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      setEnabled(!EST.enabled);
      if (EST.enabled && !EST.lastAsked) {
        EST.lastAsked = true;
        showInlineHint('点正文里的一句话，就能看到它今天还成不成立');
      }
    });
    document.body.appendChild(bar);
    return bar;
  }

  // ---------- 全局监听 ----------
  document.addEventListener('click', onClick, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && EST.tip && EST.tip.classList.contains('show')) {
      closeTip();
    }
  }, true);

  // 点外部收起（点正文时如果开了点查，交给 onClick 处理新句子）
  document.addEventListener('mousedown', (e) => {
    if (!EST.tip || !EST.tip.classList.contains('show')) return;
    if (e.target.closest('.bx-tip2') || e.target.closest('#bx-bar')) return;
    if (EST.enabled) return; // 点查模式下点正文 = 查新句，由 onClick 接管
    closeTip();
  }, true);

  // 滚动/缩放时跟随，避免浮窗悬在错误位置
  let raf = null;
  const follow = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = null;
      if (EST.tip && EST.tip.classList.contains('show') && EST.hl) positionTip(EST.tip, EST.hl);
    });
  };
  window.addEventListener('scroll', follow, true);
  window.addEventListener('resize', follow);

  // ---------- 初始化 ----------
  (async function init() {
    await loadApiBase();
    try {
      chrome.storage.local.get(['pointcheck'], (r) => {
        // 默认关闭，保持正常阅读
        setEnabled(false);
      });
    } catch (e) { setEnabled(false); }
    // 等知乎异步内容加载后挂载入口
    let n = 0;
    const iv = setInterval(() => {
      n++;
      if (document.querySelector('.RichText, .Post-RichTextContainer')) { ensureBar(); clearInterval(iv); }
      if (n > 15) clearInterval(iv);
    }, 1000);
  })();
})();
