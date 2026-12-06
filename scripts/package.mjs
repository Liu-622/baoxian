#!/usr/bin/env node
/**
 * 保鲜 · 打包交付
 *
 * 生成一个可直接交给别人的压缩包：只含运行必需文件，自动排除密钥和日志。
 * 零依赖，只需 Node 18+。
 *
 * 用法：
 *   node scripts/package.mjs                输出到 dist/baoxian-handoff.zip
 *   node scripts/package.mjs --out handoff   自定义输出名
 */

import { readdirSync, statSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = resolve(__dirname, '..');

const argv = process.argv.slice(2);
const outName = (() => {
  const i = argv.indexOf('--out');
  return i >= 0 && argv[i + 1] ? argv[i + 1] : 'baoxian-handoff';
})();

// ---------- 排除规则 ----------
const EXCLUDE_DIRS = new Set([
  'node_modules', '.git', 'dist', '.playwright-mcp',
  '.box-agent-scratch', 'output', '.generated',
  '_qa',            // 验收夹具与基准脚本，不是交付物
]);
// 本机覆盖扩展前的旧版备份，只用于本地回退，不属于交付内容
const EXCLUDE_PREFIX = /^_ext_backup_/i;

const EXCLUDE_FILES = [
  /^\.env(?:\..+)?$/i,
  /\.zip$/i,
  /^AI_PROMPTS\.md$/i,
  /^CHANGELOG-v1\.2\.0\.md$/i,
  /^第二轮验收修复报告\.md$/i,
  /^\.env\.local$/i,          // 含密钥
  /^\.env$/i,
  /\.log$/i,                  // 日志
  /\.pem$/i,                  // 私钥
  /\.crx$/i,
  /^\.kanshan-/i,             // 内部临时文件
  /\.(bak|backup|old|orig|original|tmp|swp)([-.].*)?$/i,
  /~$/,
  /^server\.log$/i,
  /^_shot\.png$/i,
];

function isExcluded(name, isDir) {
  if (isDir && EXCLUDE_DIRS.has(name)) return true;
  if (EXCLUDE_PREFIX.test(name)) return true;
  if (name === '.env.example') return false;
  return EXCLUDE_FILES.some((re) => re.test(name));
}

// ---------- 收集文件 ----------
const entries = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    const isDir = st.isDirectory();
    if (isExcluded(name, isDir)) continue;
    if (isDir) {
      walk(full);
    } else {
      entries.push({ full, rel: relative(PROJECT_DIR, full), size: st.size });
    }
  }
}
walk(PROJECT_DIR);

// ---------- 安全检查：确认没漏掉密钥 ----------
const dangerous = entries.filter((e) =>
  /^\.env\.local$/i.test(e.rel) || /\.pem$/i.test(e.rel)
);
if (dangerous.length) {
  console.error('打包中止：检测到敏感文件');
  for (const d of dangerous) console.error('  ' + d.rel);
  console.error('请把它们移出项目目录后再试。');
  process.exit(1);
}

// ---------- 写 ZIP（store，无压缩，零依赖）----------
function crc32(buf) {
  if (!crc32.table) {
    const t = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c;
    }
    crc32.table = t;
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crc32.table[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

const localParts = [];
const centralParts = [];
let offset = 0;

for (const e of entries) {
  const data = readFileSync(e.full);
  const nameBuf = Buffer.from(e.rel.split('\\').join('/'), 'utf8');
  const crc = crc32(data);
  const size = data.length;

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);   // UTF-8 文件名
  local.writeUInt16LE(0, 8);        // store
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(size, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  localParts.push(local, nameBuf, data);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(size, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(offset, 42);
  centralParts.push(central, nameBuf);

  offset += 30 + nameBuf.length + size;
}

const cdBuf = Buffer.concat(centralParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(entries.length, 8);
eocd.writeUInt16LE(entries.length, 10);
eocd.writeUInt32LE(cdBuf.length, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20);

const zip = Buffer.concat([...localParts, cdBuf, eocd]);

const distDir = join(PROJECT_DIR, 'dist');
mkdirSync(distDir, { recursive: true });
const outPath = join(distDir, `${outName}.zip`);
writeFileSync(outPath, zip);

// ---------- 报告 ----------
const totalKB = (zip.length / 1024).toFixed(1);
console.log('');
console.log('保鲜 · 打包交付');
console.log('='.repeat(52));
console.log(`  输出      ${relative(PROJECT_DIR, outPath)}`);
console.log(`  大小      ${totalKB} KB`);
console.log(`  文件数    ${entries.length}`);
console.log('');
console.log('  已排除    .env.local / *.pem / *.log / node_modules');
console.log('');
console.log('包内结构：');
const roots = new Map();
for (const e of entries) {
  const top = e.rel.split('\\')[0];
  roots.set(top, (roots.get(top) || 0) + 1);
}
for (const [name, count] of [...roots].sort()) {
  console.log(`  ${name}${count > 1 ? '/' : ''}  (${count})`);
}
console.log('');
console.log('交给别人后，对方照 QUICKSTART.md 走即可。');
