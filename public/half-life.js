// 领域半衰期图：一条横轴，每个领域一根柱子，标出"过多久它的可靠性掉一半"。
// 每根柱子都带一句"为什么是这个数"——不解释取值依据，分数就还是玄学。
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
  // 与服务端 HALF_LIFE_WHY 保持同一份措辞
  const WHY = {
    price: '价格是所有变量里最没耐心的：改价、换套餐、调额度不需要任何技术理由，一次促销、一次财报压力就能改。一年之内大概率至少动过一次，所以它比数码还短。',
    policy: '政策有公示—过渡—施行三段，常见过渡期是 6 到 12 个月；再加上此前征求意见的时间，一条政策从发布到真正改变实践往往一年到一年半。一年半之后，再引用旧口径风险明显上升。',
    platform: '平台规则改得快，但改的是"位置和开关"而不是底层逻辑：入口会挪、权限会调、功能会下架，可同一产品的核心玩法通常能撑一两年。平台型产品平均一年半左右做一次会影响写法的规则调整。',
    digital: '数码与软件的结论绑在版本号上：一个大版本约 12 至 18 个月，两个大版本之后（约两年）界面、接口、硬件规格就基本对不上了，旧截图里的按钮可能已经不存在。',
    career: '职业建议依赖的是行业结构与岗位供给，这两样变化以"年"为单位：一轮招聘周期、一次产业转移，通常三到五年成型。五年内，方法论层面的建议基本还能用。',
    medical: '医学结论以指南更新为节奏：主流诊疗指南通常三到五年修订一次，个别领域更快。但已进入指南的共识相对稳固，五年是"仍可参照"与"需要重新查证"的分界。',
    science: '基础原理和方法论是这组里最稳的：物理常数、算法复杂度、统计方法不会因为产品改版而失效。八年足以覆盖一次主流范式的迁移，但在那之前，原理层面的表述很少需要推翻。',
    common: '常识和生活经验法则变化最慢：它们不依赖具体产品或政策，靠的是一代人的共同经验。十年是一个人对"常识"的感知开始整体换代的时间尺度。',
  };
  const MAX = 120;

  function bar(item, index) {
    const w = Math.max(4, (item.months / MAX) * 100);
    const years = item.months % 12 === 0 ? item.months / 12 + ' 年' : item.months + ' 个月';
    return `<div class="hl-row" style="--i:${index}">
      <div class="hl-top">
        <span class="hl-name">${item.label}</span>
        <span class="hl-track"><i style="width:${w}%"></i></span>
        <span class="hl-val">${years}</span>
      </div>
      <p class="hl-why">${WHY[item.key] || ''}</p>
    </div>`;
  }

  function render(el) {
    if (!el) return;
    el.innerHTML = RAW.map(bar).join('');
  }

  window.BX_HALFLIFE = { render, RAW, WHY };
})();
