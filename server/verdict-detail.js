'use strict';

// 四态各自要补的东西，都放在这里，别散落到各处。
//
//   今天仍适用   -> 只解释原句
//   今天已不适用 -> 解释原句 + 如今的最新结论
//   取决于条件   -> 解释原句 + 取决于哪些条件 + 条件不同会得到什么结果
//   暂未核实     -> 解释原句 + 去哪些渠道能人工核实

// ---------- 条件分支 ----------
// 读者真正想知道的是"我这种情况算不算"，所以条件必须落到可判断的分支上，而不是一句"视情况而定"。
const CONDITION_TEMPLATES = {
  price: [
    { if: '用的是免费版', then: '按旧文里写的额度用；超额部分需要升级或另找替代。' },
    { if: '已经付费或团队版', then: '额度更高，旧文里的上限对你不构成限制。' },
    { if: '只看功能不看额度', then: '这条结论对你不适用，可以直接跳过。' },
  ],
  policy: [
    { if: '在原文提到的地区或行业', then: '以最新公示文件为准，旧口径可能已废止。' },
    { if: '在尚未落地的地区', then: '旧口径通常还有过渡期，但仍需确认截止时间。' },
    { if: '只是了解、不实际办理', then: '当作历史背景读即可，不必按它操作。' },
  ],
  platform: [
    { if: '用的是原文那个版本', then: '入口和开关可能已经挪位置，按现在的界面找。' },
    { if: '已经升级到新版', then: '旧路径多半失效，直接看当前设置页。' },
    { if: '只为完成一次操作', then: '以当下界面为准，别照旧截图一步步点。' },
  ],
  digital: [
    { if: '仍在使用原文那个版本', then: '结论成立，可以照做。' },
    { if: '已升级到更新版本', then: '规格与界面可能已变，需按当前版本文档核对。' },
    { if: '要在新设备上复现', then: '旧结论只能作参考，参数以官方规格表为准。' },
  ],
  career: [
    { if: '在原文所说的行业和年份', then: '当时的判断成立，可作为历史样本。' },
    { if: '现在换行业或换城市', then: '岗位供给已经不同，需按当下招聘市场重新判断。' },
    { if: '只是参考方法论', then: '准备思路仍然可用，具体数字要换。' },
  ],
  medical: [
    { if: '用于了解常识', then: '可以读，但不能替代就诊。' },
    { if: '用于自我用药', then: '必须按当前指南与医生意见，旧文不可作依据。' },
    { if: '涉及具体剂量', then: '一律以最新说明书和处方为准。' },
  ],
  science: [
    { if: '关心原理层面', then: '结论通常仍然成立。' },
    { if: '要用到具体数值或实现', then: '需按当前论文与文档重新核对。' },
    { if: '只是建立概念', then: '旧解释够用，不必追新。' },
  ],
  common: [
    { if: '当作经验法则', then: '仍然适用。' },
    { if: '要用在具体产品上', then: '需按该产品当前规则核对。' },
    { if: '涉及金额或权益', then: '以官方页面为准。' },
  ],
};

function conditionsFor(domain, detail = []) {
  const base = CONDITION_TEMPLATES[domain] || CONDITION_TEMPLATES.common;
  const extra = Array.isArray(detail) ? detail.filter(Boolean).slice(0, 2) : [];
  return [...extra.map((text) => ({ if: text, then: '' })), ...base].slice(0, 3);
}

// 从原句里读出"它到底取决于什么"。
// 通用模板只能说明"视情况而定"，读者看完还是不知道自己算哪种；
// 真正有用的是把句子里的限额、版本、套餐、平台、角色抽出来，各自给一个结论分支。
const CONDITION_CUES = [
  { key: 'plan', test: /(免费版|个人版|基础版|专业版|团队版|企业版|Plus|Pro|Business|Team|Enterprise|Free)/i,
    label: (m) => m[1] },
  { key: 'version', test: /(\d{4}\s*版|Microsoft\s*365|\d+(?:\.\d+)+|最新版|旧版|新版|当前版本)/i,
    label: (m) => m[1] },
  { key: 'platform', test: /(Windows|macOS|Mac|Linux|iOS|Android|网页版|Web|桌面版|手机端)/i,
    label: (m) => m[1] },
  { key: 'role', test: /(管理员|所有者|owner|admin|访客|guest|成员|member|只读)/i,
    label: (m) => m[1] },
  { key: 'quota', test: /(\d+(?:\.\d+)?\s*(?:MB|GB|TB|个|块|篇|人|位|天|美元|元))/i,
    label: (m) => m[1] },
];

function conditionsFromClaim(claimText, domain) {
  const text = String(claimText || '');
  const found = [];
  for (const cue of CONDITION_CUES) {
    const m = text.match(cue.test);
    if (!m) continue;
    found.push({ kind: cue.key, value: m[1] });
  }
  if (!found.length) return [];
  const out = [];
  for (const f of found.slice(0, 2)) {
    if (f.kind === 'quota') {
      out.push({ if: `额度仍是 ${f.value} 的那一档`, then: '原句按旧额度成立，按上面的数用即可。' });
      out.push({ if: `额度已经调整（不是 ${f.value}）`, then: '原句的数字要按当前官方页面重新读，别照旧值算。' });
    } else if (f.kind === 'version') {
      out.push({ if: `用的就是 ${f.value}`, then: '原句在这一版本上成立。' });
      out.push({ if: `已经升到别的版本`, then: '原句描述的入口或行为可能已改，以当前版本文档为准。' });
    } else if (f.kind === 'plan') {
      out.push({ if: `用的是 ${f.value}`, then: '原句针对的正是这一档，可以照读。' });
      out.push({ if: `用的是其他档位`, then: '额度与权限不同，原句结论不能直接套用。' });
    } else if (f.kind === 'platform') {
      out.push({ if: `在 ${f.value} 上`, then: '原句说的是这一端的情况。' });
      out.push({ if: `换到其他端`, then: '功能与入口常有差别，按对应端的说明看。' });
    } else if (f.kind === 'role') {
      out.push({ if: `你是 ${f.value}`, then: '原句针对这个身份成立。' });
      out.push({ if: `你的角色不是 ${f.value}`, then: '权限不同，原句结论可能不适用。' });
    }
  }
  return out.slice(0, 3);
}

// 并列的"条件 → 结果"分支：原句抽得出就只用原句的，抽不出才退回领域模板
function conditionsForClaim(claimText, domain, detail = []) {
  const fromClaim = conditionsFromClaim(claimText, domain);
  if (fromClaim.length) return fromClaim;
  return conditionsFor(domain, detail);
}

// ---------- 人工核实渠道 ----------
// "暂未核实"不能只丢一句"请自行查证"。要给到具体能打开的地方，读者才知道下一步做什么。
const CHANNELS = {
  price: [
    { name: '产品官网定价页', how: '看当前的套餐表和额度说明，这是唯一有约束力的口径' },
    { name: '官方帮助中心', how: '搜"价格""套餐""额度"关键词，通常有变更公告' },
    { name: '更新日志 / Release Notes', how: '按时间倒序找最近一次涉及计费的改动' },
  ],
  policy: [
    { name: '主管部门官网公示', how: '找最新一版文件原文，注意施行日期与过渡期' },
    { name: '政务服务平台的办事指南', how: '办事口径以这里为准，比二手解读可靠' },
    { name: '12345 / 官方咨询电话', how: '涉及个人具体情况时，直接问经办口径' },
  ],
  platform: [
    { name: '平台规则中心', how: '看当前生效版本与生效日期' },
    { name: '平台公告 / 站内信', how: '规则调整通常会提前公告' },
    { name: '在客户端里实地找一遍', how: '界面是最终事实，按现在的菜单走一次' },
  ],
  digital: [
    { name: '官方文档当前版本', how: '确认版本号与你手上的对齐' },
    { name: '官方规格表', how: '硬件参数以规格表为准，不看测评转述' },
    { name: '更新日志', how: '看这项功能是哪一版加入或移除的' },
  ],
  career: [
    { name: '招聘平台的在招岗位', how: '看当前 JD 里的要求与薪资区间' },
    { name: '行业薪酬报告', how: '看最近一期的报告年份与样本范围' },
    { name: '在职者的公开分享', how: '优先看近一年内的，并注意样本偏差' },
  ],
  medical: [
    { name: '最新版临床指南', how: '看发布机构与修订年份' },
    { name: '药品说明书', how: '剂量与禁忌以说明书为准' },
    { name: '执业医师', how: '涉及个人病情时，只有面诊能定论' },
  ],
  science: [
    { name: '原始论文', how: '看发表日期与后续引用情况' },
    { name: '权威综述', how: '综述会汇总该领域的最新共识' },
    { name: '标准或规范文件', how: '涉及工程实现时以标准为准' },
  ],
  common: [
    { name: '官方说明页', how: '涉及具体产品时，去它自己的帮助页' },
    { name: '原文评论区', how: '常有人补充后续变化，可作线索' },
    { name: '直接问发布者', how: '作者本人最清楚当时的前提' },
  ],
};

function channelsFor(domain, articleUrl = '') {
  const list = (CHANNELS[domain] || CHANNELS.common).slice(0, 3);
  if (articleUrl) {
    list.push({ name: '回到原文与评论区', how: '看作者是否已在评论区补充过更新', url: articleUrl });
  }
  return list;
}

// ---------- 最新结论 ----------
// 只在"今天已不适用"时给。没有拿到新来源就别编，退回"暂未核实"的措辞。
function latestFor(input = {}) {
  const evidence = (input.evidence || []).filter((e) => e && e.url);
  if (!evidence.length) return null;
  const top = evidence[0];
  return {
    text: String(input.conclusion || '').trim() || '以最新官方说明为准。',
    url: top.url,
    title: top.title || '查看最新来源',
    date: top.fetched_at || '',
    source_label: top.source_label || '已读取的来源',
  };
}

module.exports = { conditionsFor, conditionsForClaim, channelsFor, latestFor, CONDITION_TEMPLATES, CHANNELS };
