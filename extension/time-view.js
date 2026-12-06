// 四种结论，四种给法。
//
//   今天仍适用   -> 只解释原句
//   今天已不适用 -> 解释原句 + 如今的最新结论
//   取决于条件   -> 解释原句 + 取决于哪些条件 + 条件不同会得到什么结果
//   暂未核实     -> 解释原句 + 去哪些渠道能人工核实
//
// 原句与最新结论各自标一个保鲜度：一个回答"旧说法还剩多少可信度"，
// 一个回答"新说法自己能撑多久"。
(function (root) {
  const RESULT = {
    still_valid: { label: '今天仍适用', tone: 'ok' },
    no_longer_valid: { label: '今天已不适用', tone: 'hot' },
    conditional: { label: '取决于条件', tone: 'warm' },
    unverified: { label: '暂未核实', tone: 'calm' },
  };
  const ASSERTION = {
    hard_fact: '硬事实', soft_fact: '软事实', experience: '个人经验',
    opinion: '观点', prediction: '预测',
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function monthsText(months) {
    if (months == null) return '';
    if (months >= 12) return Math.floor(months / 12) + ' 年 ' + (months % 12) + ' 个月';
    return months + ' 个月';
  }

  // 保鲜度小标：原句和最新结论共用同一种视觉，方便并排比较
  function scoreChip(fresh, extraClass) {
    if (!fresh) return '';
    const cls = extraClass || '';
    if (fresh.score == null) return '';
    const tone = fresh.score >= 80 ? 'ok' : fresh.score >= 50 ? 'warm' : 'hot';
    return `<span class="bx-fresh ${tone} ${cls}" title="${esc(fresh.formula || '')}｜${esc(fresh.basis || '')}">`
      + `<span class="t">${esc(fresh.label || '保鲜度')}</span><b>${fresh.score}</b>`
      + `${fresh.age_text ? `<em>· ${esc(fresh.age_text)}</em>` : ''}</span>`;
  }

  function headerCard(f) {
    const notJudged = f.result_reason === 'not_judged';
    const r = notJudged ? null : (RESULT[f.result] || RESULT.unverified);
    const bits = [];
    if (f.assertion_label) bits.push(`<span class="bx-assert">${esc(f.assertion_label)}</span>`);
    if (f.domain_label) bits.push(`<span class="bx-domain">${esc(f.domain_label)}</span>`);
    // 只做原文解读时，显示对应的说明。
    const reason = ((notJudged || f.result === 'unverified') && f.result_reason_label)
      ? `<span class="bx-reason">${esc(f.result_reason_label)}</span>` : '';
    return `<div class="bx-result-head">
      ${r ? `<span class="bx-result ${r.tone}"><i></i>${esc(r.label)}</span>` : ''}${reason}
      ${bits.join('')}
      ${notJudged ? '' : scoreChip(f.claim_freshness)}
    </div>`;
  }

  // 原文解读：无论哪种结果都要给
  function readingBlock(text, sourceLabel) {
    if (!text) return '';
    return `<div class="bx-read">
      <div class="bx-read-label">原句解读${sourceLabel ? `<small>${esc(sourceLabel)}</small>` : ''}</div>
      <div class="bx-read-text">${esc(text)}</div>
    </div>`;
  }

  // 今天已不适用：给如今的最新结论，并标出它自己的保鲜度
  function latestBlock(latest, fresh) {
    if (!latest || !latest.text) return '';
    return `<div class="bx-latest">
      <div class="bx-latest-head">今天的最新结论${scoreChip(fresh, 'inline')}</div>
      <div class="bx-latest-text">${esc(latest.text)}</div>
      ${latest.url ? `<a class="bx-latest-link" href="${esc(latest.url)}" target="_blank" rel="noopener">${esc(latest.title || '查看最新来源')}</a>` : ''}
    </div>`;
  }

  // 取决于条件：说清取决于什么，以及条件不同会得到什么结果
  function conditionsBlock(conditions) {
    if (!Array.isArray(conditions) || !conditions.length) return '';
    const rows = conditions.map((c) => `<div class="bx-cond-row">
      <div class="bx-cond-if">${esc(c.if || '')}</div>
      ${c.then ? `<div class="bx-cond-then">${esc(c.then)}</div>` : ''}
    </div>`).join('');
    return `<div class="bx-conds">
      <div class="bx-conds-head">取决于这些条件</div>${rows}</div>`;
  }

  // 暂未核实：告诉读者去哪能人工核实，别只丢一句"请自行查证"
  function channelsBlock(channels) {
    if (!Array.isArray(channels) || !channels.length) return '';
    const rows = channels.map((c) => `<li>
      ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.name)}</a>` : `<b>${esc(c.name)}</b>`}
      <span>${esc(c.how || '')}</span></li>`).join('');
    return `<div class="bx-channels">
      <div class="bx-channels-head">可以这样人工核实</div>
      <ul>${rows}</ul></div>`;
  }

  // 三层时间（当年/变化/今天）作为补充，任何结果都给，但只保留有内容的层
  function timeLayers(tr) {
    if (!tr) return '';
    const rows = [];
    // "当年"栏只回答两件事：原句对不对、凭什么。服务端已给出 statement/basis，
    // 没有时退回时间坐标，绝不再堆领域通用理由。
    const judge = tr.statement && tr.statement.text ? tr.statement.text : tr.then;
    const basis = tr.basis && tr.basis.text ? `${tr.basis.text}${tr.basis.url ? '（' + esc(tr.basis.host || tr.basis.url) + '）' : ''}` : '';
    if (judge) rows.push(`<div class="bx-layer then"><b>当年</b><span>${esc(judge)}${basis ? '<br/><small>' + basis + '</small>' : ''}</span></div>`);
    if (tr.change) rows.push(`<div class="bx-layer change"><b>变化</b><span>${esc(tr.change)}</span></div>`);
    return rows.length ? `<div class="bx-layers">${rows.join('')}</div>` : '';
  }

  // 一句话卡片：按 result 决定给哪几块
  function cardBody(f, claimText) {
    if (!f) return '';
    const DEFAULT_NEED = {
      still_valid: ['reading'],
      no_longer_valid: ['reading', 'latest'],
      conditional: ['reading', 'conditions'],
      unverified: ['reading', 'channels'],
    };
    const need = f.result_reason === 'not_judged' ? ['reading']
      : (f.sections?.length ? f.sections : (DEFAULT_NEED[f.result] || ['reading']));
    const out = [];
    out.push(headerCard(f));
    // 三层时间放在最前：先讲"什么时候开始不对"，再讲具体内容
    out.push(timeLayers(f.time_reading));
    if (need.includes('reading')) {
      const explain = f.shortExplanation || f.conclusion || '';
      out.push(readingBlock(explain, f.basis_label));
    }
    if (need.includes('latest')) out.push(latestBlock(f.latest, f.latest_freshness));
    if (need.includes('conditions')) out.push(conditionsBlock(f.conditions));
    if (need.includes('channels')) out.push(channelsBlock(f.channels));
    return out.join('');
  }

  // 补丁草稿：原文一个字不动，只追加一段带年份的补充
  function patchBlock(patch) {
    if (!patch || !patch.text) return '';
    return `<details class="bx-patch" data-author="${patch.author_confirmed ? '1' : '0'}">
      <summary>给作者的补充草稿（原文不动）</summary>
      <div class="bx-patch-text">${esc(patch.text)}</div>
      <div class="bx-patch-actions">
        <button class="bx-copy" type="button">复制这段补充</button>
        <span class="bx-patch-hint">作者确认后才会出现在回答里</span>
      </div></details>`;
  }

  function reframe(text) {
    if (!text) return '';
    return `<div class="bx-reframe">${esc(text)}</div>`;
  }

  // 整篇：四态计数 + 原句平均保鲜度
  function scoreBlock(summary, mainDomainLabel) {
    if (!summary) return '';
    const res = summary.results || {};
    const chips = [
      ['no_longer_valid', '今天已不适用', 'hot'],
      ['conditional', '取决于条件', 'warm'],
      ['still_valid', '今天仍适用', 'ok'],
      ['unverified', '暂未核实', 'calm'],
    ].filter(([k, , ]) => (res[k] || 0) > 0)
      .map(([k, label, tone]) => `<span class="bx-count ${tone}">${label} <b>${res[k]}</b></span>`).join('');
    const avg = summary.claim_freshness_avg;
    const tone = avg == null ? 'calm' : avg >= 80 ? 'ok' : avg >= 50 ? 'warm' : 'hot';
    return `<div class="bx-score">
      <div class="bx-score-num ${tone}">${avg == null ? '—' : `<b>${avg}</b>`}<span>原句平均保鲜度</span></div>
      <div class="bx-score-body">
        <div class="bx-score-counts">${chips || '<span class="bx-count calm">暂无可判定结论</span>'}</div>
        <div class="bx-score-line soft">每过一个领域半衰期，剩余保鲜度减半${mainDomainLabel ? `　·　本篇主要领域：${esc(mainDomainLabel)}` : ''}</div>
      </div></div>`;
  }

  function changeBlock(change) {
    if (!change?.date || !change.before) return '';
    return `<div class="bx-change"><b>自 ${esc(change.date)} 起</b><div>旧规则 · ${esc(change.before)}</div></div>`;
  }

  root.BX_TIME = { cardBody, headerCard, timeLayers, patchBlock, reframe, scoreBlock, conditionsBlock, changeBlock,
    scoreChip, RESULT, ASSERTION, monthsText };
})(typeof window !== 'undefined' ? window : globalThis);
