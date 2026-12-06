// 领域半衰期图：一条横轴，每个领域一根柱子，标出"过多久它的可靠性掉一半"。
// 这不是装饰——保鲜度公式里的权重就是从这排数字来的。
(function () {
  const RAW = [
    { key: 'price', label: '价格 / 套餐', months: 12, hint: '改价、调额度随时发生' },
    { key: 'policy', label: '政策 / 合规', months: 18, hint: '备案、资质、条款调整' },
    { key: 'platform', label: '平台规则', months: 18, hint: '入口位置、功能开关、限制' },
    { key: 'digital', label: '数码 / 软件', months: 24, hint: '版本号、硬件规格、性能' },
    { key: 'career', label: '职业建议', months: 60, hint: '岗位、薪资、行业结构' },
    { key: 'medical', label: '医学 / 健康', months: 60, hint: '诊疗指南随证据更新' },
    { key: 'science', label: '科学 / 原理', months: 96, hint: '底层原理通常稳定' },
    { key: 'common', label: '常识 / 经验法则', months: 120, hint: '十年尺度才需要复核' },
  ];
  const MAX = 120;

  function bar(item, index) {
    const w = Math.max(4, (item.months / MAX) * 100);
    const years = item.months % 12 === 0 ? item.months / 12 + ' 年' : item.months + ' 个月';
    return `<div class="hl-row" style="--i:${index}">
      <span class="hl-name">${item.label}</span>
      <span class="hl-track"><i style="width:${w}%"></i></span>
      <span class="hl-val">${years}</span>
      <span class="hl-hint">${item.hint}</span>
    </div>`;
  }

  function render(el) {
    if (!el) return;
    const rows = RAW.map(bar).join('');
    el.innerHTML = `<div class="hl-head">
        <b>不同领域，知识掉一半的时间不一样</b>
        <span>保鲜度 = 100 × 2<sup>−已过月数 ÷ 领域半衰期</sup>。每过一个半衰期，剩余分数减半。</span>
      </div>
      <div class="hl-axis">${rows}</div>
      <div class="hl-foot">一句话：同一句话，"过了 2 年"对价格是重灾，对原理几乎无损——所以不能给所有句子一个统一的过期阈值。</div>`;
  }

  window.BX_HALFLIFE = { render, RAW };
})();
