// server/keycombo.js —— 快捷键组合的定位
// 官方文档里同一个快捷键有多种写法：
//   Ctrl+Shift+P
//   kbstyle(Ctrl+Shift+P)
//   ⇧⌘P (Windows, Linux Ctrl+Shift+P )
//   Ctrl+`（反引号在正则里是特殊字符）
// claimKeywords 只能抽出 ctrl / shift 两个泛词，摘录窗口会跑到无关段落，
// 模型看不到"这组键绑定了哪个命令"，只能回答"未提及"。
'use strict';

const SPECIAL = '\\+*?^$|{}()[]\\.';

function esc(x) {
  let out = '';
  for (const ch of String(x)) out += SPECIAL.includes(ch) ? '\\' + ch : ch;
  return out;
}

/**
 * 找原句里的快捷键组合
 * @returns {string} 例如 "Ctrl+Shift+P"，没有则返回 ''
 */
function keyComboOf(text) {
  const re = /(?:Ctrl|Cmd|Alt|Shift|⌘|⇧)(?:\s*\+\s*(?:Ctrl|Cmd|Alt|Shift|[A-Za-z0-9`~[\]\\/.,=-]))+/i;
  const m = String(text || '').match(re);
  return m ? m[0].trim() : '';
}

/**
 * 在正文里定位这个快捷键第一次出现的位置
 * @returns {number} 下标，找不到返回 -1
 */
function findCombo(haystack, combo) {
  const body = String(haystack || '');
  const parts = String(combo || '').split(/\s*\+\s*/).filter(Boolean);
  if (!parts.length) return -1;
  const last = parts[parts.length - 1];
  let pat = parts.map(esc).join('\\s*\\+\\s*');
  // 单字符键（P、`）要防止误配到更长的词（Ctrl+Shift+PageUp）
  if (last.length === 1 && /[A-Za-z]/.test(last)) pat += '(?![A-Za-z])';
  const re = new RegExp(pat, 'i');
  const m = body.match(re);
  return m ? m.index : -1;
}

// 键位 → 官方文档里的"命令标识"。文档常用 `kb(workbench.action.terminal.toggleTerminal)`
// 这种写法渲染键位，源码里根本查不到 "Ctrl+`" 字样，只按字面找永远落空。
const COMBO_COMMAND = [
  { re: /^Ctrl\+`$|^Ctrl\+Shift\+`$/i, id: ['workbench.action.terminal.toggleTerminal'] },
  { re: /^Ctrl\+Shift\+P$/i, id: ['workbench.action.showCommands', 'Show All Commands'] },
  { re: /^Ctrl\+B$/i, id: ['workbench.action.toggleSidebarVisibility', 'Toggle Side Bar'] },
  { re: /^Ctrl\+Shift\+F$/i, id: ['workbench.action.findInFiles', 'Search across files'] },
];

/**
 * 该快捷键在官方文档里可能出现的命令标识
 * @returns {string[]}
 */
function commandIdsFor(combo) {
  const out = [];
  for (const r of COMBO_COMMAND) {
    if (r.re.test(String(combo || '').replace(/\s+/g, ''))) out.push(...r.id);
  }
  return out;
}

/**
 * 同时按"字面键位"和"命令标识"定位
 * @returns {number}
 */
function findComboOrCommand(haystack, combo) {
  const body = String(haystack || '');
  const at = findCombo(body, combo);
  if (at >= 0) return at;
  for (const id of commandIdsFor(combo)) {
    const i = body.indexOf(id);
    if (i >= 0) return i;
  }
  return -1;
}

module.exports = { keyComboOf, findCombo, commandIdsFor, findComboOrCommand };
