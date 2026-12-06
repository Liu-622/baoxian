#!/usr/bin/env node
// scripts/check-live.js —— 实时核验链路一键自检
// 用法：
//   node scripts/check-live.js
// 可选环境变量：
//   MODEL_API_KEY / MODEL_API_BASE / MODEL_NAME   模型（实时判定必需）
//   SEARCH_PROVIDER=tavily  SEARCH_API_KEY=tvly-xxx  使用 Tavily 检索
//
// 脚本只做只读探测：逐项检查检索通道、正文抓取、来源分级、模型判定，
// 并打印每一环的真实结果，便于确认配好 key 之后是否真正可用。
'use strict';

const path = require('path');
const live = require(path.join(__dirname, '..', 'server', 'live.js'));

const PASS = '[PASS]';
const FAIL = '[FAIL]';
const SKIP = '[SKIP]';

function line(tag, name, detail) {
  console.log(`${tag} ${name}${detail ? ' — ' + detail : ''}`);
}

async function main() {
  console.log('===== 保鲜 · 实时核验链路自检 =====\n');

  // 0) 配置概览（不回显密钥，只显示是否已配置）
  const cfg = live.CFG;
  console.log('检索源 SEARCH_PROVIDER :', cfg.searchProvider);
  console.log('检索密钥 SEARCH_API_KEY :', cfg.searchKey ? '已配置' : '未配置');
  console.log('模型地址 MODEL_API_BASE :', cfg.modelBase || '未配置');
  console.log('模型名称 MODEL_NAME     :', cfg.modelName || '未配置');
  console.log('模型密钥 MODEL_API_KEY  :', cfg.modelKey ? '已配置' : '未配置');
  console.log('实时模式可用 liveAvailable():', live.liveAvailable());
  console.log('');

  let fails = 0;

  // 1) 检索通道
  const query = 'Obsidian commercial license free pricing';
  let results = [];
  try {
    results = await live.webSearch(query);
    if (results.length) {
      const withText = results.filter((r) => (r.text || '').length > 120).length;
      line(PASS, '检索通道', `返回 ${results.length} 条，其中 ${withText} 条自带正文`);
      results.slice(0, 3).forEach((r) => console.log('        -', r.url));
    } else {
      line(FAIL, '检索通道', '返回 0 条'); fails++;
    }
  } catch (e) {
    line(FAIL, '检索通道', e.message); fails++;
  }
  console.log('');

  // 2) 官方站点直取
  try {
    const off = await live.fetchOfficialPages('Obsidian', 'license', 2);
    if (off.length) {
      line(PASS, '官方站点直取', `取回 ${off.length} 页`);
      off.forEach((p) => console.log(`        - ${p.url} (正文 ${p.text.length} 字符)`));
    } else {
      line(FAIL, '官方站点直取', '未取回任何官方页'); fails++;
    }
  } catch (e) {
    line(FAIL, '官方站点直取', e.message); fails++;
  }
  console.log('');

  // 3) 来源分级（闸3）
  const tierCases = [
    ['https://obsidian.md/license', 'Obsidian', 'official'],
    ['https://notionchina.co/x', 'Notion', 'secondary'],
    ['https://zhuanlan.zhihu.com/p/1', 'Notion', 'secondary']
  ];
  let tierOk = 0;
  tierCases.forEach(([u, p, exp]) => {
    const got = live.sourceTier(u, p);
    if (got === exp) tierOk++;
    else console.log(`        期望 ${exp} 实际 ${got}: ${u}`);
  });
  if (tierOk === tierCases.length) line(PASS, '来源分级（闸3）', `${tierOk}/${tierCases.length}`);
  else { line(FAIL, '来源分级（闸3）', `${tierOk}/${tierCases.length}`); fails++; }
  console.log('');

  // 4) 模型判定
  if (!cfg.modelKey || !cfg.modelBase) {
    line(SKIP, '模型判定', '未配置 MODEL_API_KEY / MODEL_API_BASE');
  } else {
    try {
      const j = await live.modelJudge(
        { text: 'Obsidian 商用必须购买商业授权', conditions: {} },
        [{
          url: 'https://obsidian.md/license',
          title: 'Obsidian License',
          tier: 'official',
          text: 'Obsidian is free for all purposes, including personal, commercial, and non-profit use.'
        }]
      );
      if (j && j.status) {
        line(PASS, '模型判定', `status=${j.status}`);
        console.log('        结论:', String(j.conclusion || '').slice(0, 90));
        // 闸2 自检：摘录是否真的来自给定正文
        const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
        const src = 'Obsidian is free for all purposes, including personal, commercial, and non-profit use.';
        const quoteOk = j.evidence_quote && norm(src).includes(norm(j.evidence_quote));
        if (quoteOk) line(PASS, '摘录溯源（闸2）', '模型摘录确实出自给定正文');
        else { line(FAIL, '摘录溯源（闸2）', '摘录未能在正文中找到（应被降级为证据不足）'); fails++; }
      } else {
        line(FAIL, '模型判定', '返回结构异常'); fails++;
      }
    } catch (e) {
      line(FAIL, '模型判定', e.message); fails++;
    }
  }
  console.log('');

  // 5) 端到端（需要模型）
  if (!live.liveAvailable()) {
    line(SKIP, '端到端实时核验', '实时模式未就绪（缺模型配置）');
  } else {
    try {
      const t = Date.now();
      const f = await live.verifyClaimLive(
        { text: 'Obsidian 商用必须购买商业授权，每用户每年 50 美元', conditions: {} }, 'Obsidian');
      line(PASS, '端到端实时核验', `${Date.now() - t}ms, status=${f.status}`);
      console.log('        结论:', String(f.conclusion || '').slice(0, 100));
      (f.evidence || []).forEach((e) => console.log(`        证据[${e.tier}]: ${e.url}`));
      if (f.missing) console.log('        缺证据:', String(f.missing).slice(0, 110));
    } catch (e) {
      line(FAIL, '端到端实时核验', e.message); fails++;
    }
  }

  console.log('\n===== 自检结束：' + (fails === 0 ? '全部通过' : `${fails} 项未通过`) + ' =====');
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => { console.error('自检异常:', e); process.exit(1); });
