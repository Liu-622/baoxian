#!/usr/bin/env node
// scripts/check-extract.js
// 「保鲜」原句提取回归自检 —— 对应 HANDOFF.md 第 5 节的 6 组用例。
//
// 为什么需要这个脚本：
//   提取逻辑（server/verify.js 的三道门槛）是踩过坑的地方——放宽容易引入噪声，
//   收紧容易漏掉真事实句。HANDOFF 第 5 节用表格记录了 6 组用例，但只有表格、
//   没有可执行断言，改代码时只能靠人肉对表。本脚本把那张表固化成可复跑的断言。
//
// 用法：
//   cd baoxian && node scripts/check-extract.js
//   node scripts/check-extract.js --verbose    # 打印每条抽到的原句与判定
//
// 零第三方依赖，不启动服务（直接 require 引擎），退出码非 0 表示有用例未通过。
// 改了 server/verify.js 的 TRIGGER_PATTERNS / EXCLUDE_PATTERNS / hasVerifiableFact
// 或 splitSentences 之后，必须跑一遍本脚本。

'use strict';

const fs = require('fs');
const path = require('path');
const { verifyArticle, STATUS } = require('../server/verify');

const DATA_DIR = path.join(__dirname, '..', 'data');
const VERBOSE = process.argv.includes('--verbose') || process.argv.includes('-v');

// ---------- 证据库加载（与 server/index.js 的 loadEvidenceDBs / pickDB 保持一致） ----------
// 说明：index.js 在模块顶层就 listen，不能 require，故此处复刻同一套选库逻辑。
// 若 index.js 改了选库规则，这里要同步。

function loadEvidenceDBs() {
  const dbs = {};
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (/^evidence\..+\.json$/.test(f)) {
      const db = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
      dbs[db.product.toLowerCase()] = db;
    }
  }
  return dbs;
}

function pickDB(article, dbs) {
  let best = null;
  let bestScore = -1;
  const lower = article.toLowerCase();
  for (const key of Object.keys(dbs)) {
    const db = dbs[key];
    let score = 0;
    for (const alias of [db.product, ...(db.product_aliases || [])]) {
      if (lower.includes(String(alias).toLowerCase())) score++;
    }
    if (score > bestScore) { bestScore = score; best = db; }
  }
  return { db: best, score: bestScore };
}

// ---------- 用例集 ----------
// expect: 期望抽到的原句条数（来自 HANDOFF 第 5 节）
// statuses: 可选，期望出现的状态集合（不要求顺序）
// boundary: true 表示这是「已知边界」而非理想行为，期望值 = 当前既有行为，
//           目的是把行为钉住，将来一旦变化能立刻被发现。

const CASES = [
  {
    id: 'A',
    name: 'VS Code 三句事实（权限 / PATH / 安装目录）',
    expect: 3,
    statuses: [STATUS.SUPPORTED, STATUS.CONDITIONAL, STATUS.CONFIRMED, STATUS.INSUFFICIENT],
    article: '在 Windows 上安装 VS Code 默认使用 User 安装程序，不需要管理员权限。'
      + '安装程序会自动把 code 命令添加到 PATH 环境变量。'
      + 'User 版默认安装到用户目录 %LOCALAPPDATA%\\Programs\\Microsoft VS Code。'
  },
  {
    id: 'B',
    name: '纯导航句 + 营销句 + 目录句（应全部排除）',
    expect: 0,
    article: '点击下方图片跳转链接：Notion 是目前最流行的笔记软件，强烈推荐大家都来试试。'
      + '目录：一、注册；二、使用；三、进阶。62篇Notion保姆级教程合集。'
  },
  {
    id: 'C',
    name: '混合正文（营销 + 导航 + 1 条事实，只应抽出事实句）',
    expect: 1,
    article: 'Notion 是目前最流行的笔记软件，强烈推荐。'
      + '点击下方链接领取模板：免费版最多可以邀请 5 位访客（guest）到你的页面一起编辑。'
  },
  {
    id: 'D',
    name: 'Obsidian 三句（免费 / 商用授权 / Sync 价格）',
    expect: 3,
    // 这三句应分别判出「仍支持 / 已确认变化 / 部分条件下变化」，是演示四态的主用例
    statuses: [STATUS.SUPPORTED, STATUS.CONFIRMED, STATUS.CONDITIONAL],
    exactStatuses: true,
    article: 'Obsidian 本体完全免费，无需注册账号。'
      + '但商用必须购买商业授权，每用户每年 50 美元。'
      + '官方 Sync 同步服务收费每月 8 美元。'
  },
  {
    id: 'E',
    name: '超范围正文（Photoshop 修图，证据库未覆盖）',
    expect: 0,
    article: '在 Photoshop 里修图时，先用污点修复画笔去掉瑕疵，再用曲线调整明暗。'
      + '磨皮推荐用高低频，保留皮肤质感。'
  },
  {
    id: 'F',
    name: '纯文章标题（应排除）',
    expect: 0,
    article: 'Notion 新手入门：从零搭建你的第一个笔记系统（2021 版）'
  },
  {
    id: 'E2',
    name: '已知边界：超范围正文含具体数值参数时仍会被提取',
    expect: 1,
    boundary: true,
    note: '含数字 + 配置类词的句子会过三道门槛。这不是 bug：它被判为 insufficient_evidence，'
      + '符合「宁可说证据不足也不编结论」的原则，只是会产生一条噪声。'
      + '若将来收紧 EXCLUDE_PATTERNS 使其归零，请同步更新本用例。',
    statuses: [STATUS.INSUFFICIENT],
    exactStatuses: true,
    article: '拍人像时建议把光圈开到 f/1.8，逆光时适当增加曝光补偿。'
      + '后期在 Photoshop 里用曲线提亮暗部即可。'
  }
];

// ---------- 不变量校验（HANDOFF 第 10 节） ----------
// 1. article.slice(claim.start, claim.end) === claim.text 必须恒成立
// 2. finding.evidence_ids 里的每个 ID 必须在 evidence 字典里存在
// 3. status 为 insufficient_evidence 时，不得输出确定的变更日期

const DEFINITE_DATE = /\d{4}\s*[-/年]\s*\d{1,2}\s*[-/月]|\d{4}\s*年\s*\d{1,2}\s*月|自\s*\d{4}|\d{4}\s*年\s*起/;

function checkInvariants(article, result, db) {
  const problems = [];
  const evById = {};
  for (const ev of db.evidence) evById[ev.id] = ev;

  for (const c of result.claims) {
    if (article.slice(c.start, c.end) !== c.text) {
      problems.push(`不变量1 破坏：claim ${c.id} 的 [${c.start},${c.end}) 与 text 不一致`);
    }
    const f = result.findings[c.id] || {};
    for (const id of (f.evidence_ids || [])) {
      if (!evById[id]) problems.push(`不变量2 破坏：claim ${c.id} 引用了不存在的证据 ID ${id}`);
    }
    if (f.status === STATUS.INSUFFICIENT) {
      const blob = [f.conclusion, f.impact, f.revision && f.revision.revised]
        .filter(Boolean).join(' ');
      if (DEFINITE_DATE.test(blob)) {
        problems.push(`不变量3 破坏：claim ${c.id} 为证据不足却给出了确定日期`);
      }
    }
  }
  return problems;
}

// ---------- 执行 ----------

function main() {
  const dbs = loadEvidenceDBs();
  const products = Object.values(dbs).map((d) => d.product).join('、');

  console.log('===== 保鲜 · 原句提取回归自检 =====\n');
  console.log(`已加载证据库 : ${Object.keys(dbs).length} 个（${products}）`);
  console.log(`用例来源     : HANDOFF.md 第 5 节「提取逻辑回归用例」`);
  console.log(`不变量       : HANDOFF.md 第 10 节（3 条）\n`);

  let failed = 0;
  let boundaryShifted = 0;
  const invariantProblems = [];

  for (const tc of CASES) {
    const { db, score } = pickDB(tc.article, dbs);
    const result = verifyArticle(tc.article, db, { engine: 'rule' });
    const got = result.claims.length;
    const statuses = result.claims.map((c) => (result.findings[c.id] || {}).status);

    const problems = checkInvariants(tc.article, result, db);
    invariantProblems.push(...problems.map((p) => `用例 ${tc.id}: ${p}`));

    let ok = got === tc.expect;

    // 状态集合校验（仅在声明了 statuses 时）
    if (ok && tc.statuses) {
      if (tc.exactStatuses) {
        const want = [...tc.statuses].sort().join(',');
        const have = [...statuses].sort().join(',');
        if (want !== have) { ok = false; }
      } else {
        const allowed = new Set(tc.statuses);
        if (!statuses.every((s) => allowed.has(s))) { ok = false; }
      }
    }

    const tag = ok ? 'PASS' : (tc.boundary ? 'SHIFT' : 'FAIL');
    if (!ok) { if (tc.boundary) boundaryShifted++; else failed++; }

    console.log(`[${tag}] 用例 ${tc.id} — ${tc.name}`);
    console.log(`        期望 ${tc.expect} 条 / 实得 ${got} 条`
      + `｜选中证据库 ${db.product}（匹配分 ${score}）`);
    if (statuses.length) console.log(`        状态: ${statuses.join(' , ')}`);
    if (tc.boundary) console.log(`        边界说明: ${tc.note}`);
    if (!ok && tc.statuses) {
      console.log(`        期望状态: ${tc.statuses.join(' , ')}`
        + (tc.exactStatuses ? '（要求完全一致）' : '（要求为子集）'));
    }
    if (VERBOSE) {
      for (const c of result.claims) {
        const f = result.findings[c.id] || {};
        console.log(`          · [${f.status}] ${c.text}`);
      }
    }
    console.log('');
  }

  if (invariantProblems.length === 0) {
    console.log('[PASS] 三个不变量 — 全部用例均未破坏\n');
  } else {
    console.log('[FAIL] 三个不变量 — 发现问题:');
    for (const p of invariantProblems) console.log(`        - ${p}`);
    console.log('');
    failed += invariantProblems.length;
  }

  const total = CASES.length;
  console.log('===== 自检结束 =====');
  console.log(`用例 ${total} 组：通过 ${total - failed - boundaryShifted}`
    + `，失败 ${failed}`
    + (boundaryShifted ? `，边界行为变化 ${boundaryShifted}` : ''));

  if (boundaryShifted) {
    console.log('\n注意：标记为 SHIFT 的是「已知边界」用例的行为发生了变化。');
    console.log('这不一定是错误——如果你刚收紧了排除规则，请核对后更新本脚本的期望值。');
  }
  if (failed) {
    console.log('\n提醒：提取逻辑放宽易引入噪声、收紧易漏掉真事实句，');
    console.log('修改 server/verify.js 前请先读 HANDOFF.md 第 3 节与第 6 节。');
  }

  process.exit(failed > 0 ? 1 : 0);
}

main();
