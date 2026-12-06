#!/usr/bin/env node
/**
 * 保鲜 · 插件安装（跨平台）
 *
 * Windows / macOS / Linux 通用。把插件复制到一个稳定路径，然后打印加载步骤。
 * 零依赖，只需 Node 18+。
 *
 * 用法：
 *   node scripts/install-extension.mjs
 *   node scripts/install-extension.mjs --target "D:\exts\baoxian"
 *   node scripts/install-extension.mjs --browser chrome
 */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, platform } from 'node:os';
import { spawnSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = resolve(__dirname, '..');
const SOURCE_DIR = join(PROJECT_DIR, 'extension');

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function argOf(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

const defaultTarget = (() => {
  if (platform() === 'win32') return 'C:\\baoxian-ext';
  return join(homedir(), 'baoxian-ext');
})();

const target = resolve(argOf('--target', defaultTarget));
const browser = argOf('--browser', platform() === 'win32' ? 'edge' : 'chrome');

// ---------- 前置检查 ----------
if (!existsSync(join(SOURCE_DIR, 'manifest.json'))) {
  console.error(`找不到 ${join(SOURCE_DIR, 'manifest.json')}`);
  console.error('请在完整的项目目录下运行本脚本。');
  process.exit(1);
}

if (/[^\x00-\x7F]/.test(target)) {
  console.error(`目标路径含非 ASCII 字符：${target}`);
  console.error('请换一个纯英文字符的路径，例如 --target "D:\\baoxian-ext"');
  process.exit(1);
}

// ---------- 复制 ----------
console.log('');
console.log('保鲜 · 插件安装');
console.log('='.repeat(52));

if (existsSync(target)) {
  for (const name of readdirSync(target)) {
    rmSync(join(target, name), { recursive: true, force: true });
  }
  console.log('[1/3] 已清空旧目录');
} else {
  mkdirSync(target, { recursive: true });
  console.log('[1/3] 已创建目录');
}

cpSync(SOURCE_DIR, target, { recursive: true });

// 删除备份文件：manifest.json 的副本会让浏览器误判清单
const backupRe = /\.(bak|backup|old|orig|original|tmp|swp)([-.].*)?$|~$/i;
let removed = 0;
for (const name of readdirSync(target)) {
  if (backupRe.test(name)) {
    rmSync(join(target, name), { recursive: true, force: true });
    removed++;
  }
}

const files = readdirSync(target).filter((n) => statSync(join(target, n)).isFile());
console.log(`[2/3] 复制完成，共 ${files.length} 个文件${removed ? `（清理了 ${removed} 个备份文件）` : ''}`);

// ---------- 体检 ----------
console.log('[3/3] 运行体检');
console.log('-'.repeat(52));
const check = spawnSync(process.execPath, [join(__dirname, 'check-extension.mjs'), '--ext-dir', target], {
  stdio: 'inherit',
});

// ---------- 下一步 ----------
const url = browser === 'edge' ? 'edge://extensions/' : 'chrome://extensions/';

console.log('');
console.log('='.repeat(52));
console.log('接下来在浏览器里操作（只需一次）：');
console.log('  1. 打开 ' + url);
console.log('  2. 开启「开发人员模式」' + (browser === 'edge' ? '（左侧边栏）' : '（右上角）'));
console.log('  3. 点「加载解压缩的扩展程序」');
console.log('  4. 选择目录：');
console.log('     ' + target);
console.log('');
console.log('弹出「关闭开发人员模式下的扩展」时，点「以后再说」。');
console.log('');
console.log('插件 ID 固定，换机器换目录都不变。');

process.exit(check.status ?? 0);
