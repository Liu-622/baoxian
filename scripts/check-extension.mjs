#!/usr/bin/env node
/**
 * 保鲜 · 插件安装体检
 *
 * 用途：用户反馈「插件装了但重启后不见了」「装了没反应」时，一条命令定位原因。
 * 只读，不改任何东西。零依赖，Node 内置模块。
 *
 * 用法：
 *   node scripts/check-extension.mjs
 *   node scripts/check-extension.mjs --ext-dir "D:\tools\baoxian-ext"
 */

import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir, platform } from 'node:os';

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function argOf(name, fallback = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

const EXT_DIR = resolve(
  argOf('--ext-dir', join(import.meta.dirname, '..', 'extension'))
);

const results = [];
function ok(title, detail) { results.push({ level: 'ok', title, detail }); }
function warn(title, detail, fix) { results.push({ level: 'warn', title, detail, fix }); }
function fail(title, detail, fix) { results.push({ level: 'fail', title, detail, fix }); }
function info(title, detail) { results.push({ level: 'info', title, detail }); }

// ---------- 1. 目录与清单 ----------
function checkManifest() {
  if (!existsSync(EXT_DIR)) {
    fail('插件目录不存在', EXT_DIR,
      '确认路径拼写；若目录被移动或改名，浏览器会立即丢弃插件。');
    return null;
  }
  if (!statSync(EXT_DIR).isDirectory()) {
    fail('给出的路径不是文件夹', EXT_DIR, '要选到包含 manifest.json 的那一层文件夹。');
    return null;
  }

  const mfPath = join(EXT_DIR, 'manifest.json');
  if (!existsSync(mfPath)) {
    fail('缺少 manifest.json', `${EXT_DIR} 下没有 manifest.json`,
      '加载时要选「包含 manifest.json 的文件夹本身」，不要选它的上一层。');
    return null;
  }

  let mf;
  try {
    mf = JSON.parse(readFileSync(mfPath, 'utf8'));
  } catch (e) {
    fail('manifest.json 不是合法 JSON', e.message,
      '多一层嵌套或残留的备份文件都会被判非法，检查目录里是否有 manifest.json.bak 之类。');
    return null;
  }

  ok('manifest.json 可解析', `名称：${mf.name}　版本：${mf.version}`);

  if (mf.manifest_version !== 3) {
    warn('清单版本不是 MV3', `当前为 ${mf.manifest_version}`,
      'Chrome/Edge 已停止接受 MV2 新装，改为 3。');
  }

  // 计算固定 ID（基于 key 字段）
  if (mf.key) {
    const der = Buffer.from(mf.key, 'base64');
    const id = createHash('sha256').update(der).digest('hex')
      .slice(0, 32)
      .split('')
      .map((c) => String.fromCharCode(97 + parseInt(c, 16)))
      .join('');
    ok('已声明固定 key', `扩展 ID 恒为 ${id}，不随路径变化`);
  } else {
    warn('未声明 key 字段',
      '扩展 ID 由目录路径推导，换个文件夹安装就变成另一个插件，配置会丢',
      '在 manifest.json 里加 "key": "<公钥 Base64>" 可固定 ID。');
  }
  return mf;
}

// ---------- 2. 路径风险 ----------
function checkPathRisk() {
  const p = EXT_DIR;
  const issues = [];

  if (/[^\x00-\x7F]/.test(p)) {
    issues.push('路径含非 ASCII 字符（中文、空格以外的全角符号等）');
  }
  if (/\s/.test(p)) {
    issues.push('路径含空格');
  }
  const volatile = [
    ['Temp', '临时目录'],
    ['AppData\\Local\\Temp', '临时目录'],
    ['Downloads', '下载目录（容易被清理）'],
    ['OneDrive', '云同步目录（可能被移到别处或按需释放）'],
    ['.zip', '压缩包内的虚拟路径'],
  ];
  for (const [needle, why] of volatile) {
    if (p.toLowerCase().includes(needle.toLowerCase())) {
      issues.push(`位于${why}：${needle}`);
    }
  }

  if (issues.length === 0) {
    ok('安装路径稳定', p);
  } else {
    warn('安装路径存在风险', issues.join('；'),
      '把插件文件夹复制到一个纯英文、无空格、不会被自动清理的位置（如 C:\\baoxian-ext），再重新加载。');
  }
}

// ---------- 3. 目录整洁度 ----------
function checkDirHygiene() {
  const offenders = [];
  const walkTop = (dir) => {
    try {
      for (const name of readFileLikeDir(dir)) {
        if (name === 'manifest.json' || name === '..' || name === '.') continue;
        if (/\.(bak|backup|old|orig|original|tmp|swp)([-.].*)?$/i.test(name) || name.endsWith('~')) {
          offenders.push(name);
        }
      }
    } catch { /* 忽略 */ }
  };
  walkTop(EXT_DIR);

  if (offenders.length) {
    warn('目录里有备份/临时文件',
      offenders.join('、'),
      'manifest.json 的副本会让浏览器误判清单，删掉这些文件（只保留 manifest.json 本体）。');
  } else {
    ok('目录干净', '没有 manifest.json 的副本或临时文件');
  }
}

function readFileLikeDir(dir) {
  // 只读目录项名称，不递归
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

// ---------- 4. 必备文件 ----------
function checkFiles(mf) {
  const need = new Set(['manifest.json']);
  if (mf) {
    for (const cs of mf.content_scripts || []) {
      for (const f of cs.js || []) need.add(f);
      for (const f of cs.css || []) need.add(f);
    }
    if (mf.action?.default_popup) need.add(mf.action.default_popup);
    for (const f of Object.values(mf.icons || {})) need.add(f);
  }
  const missing = [...need].filter((f) => !existsSync(join(EXT_DIR, f)));
  if (missing.length) {
    fail('清单引用的文件缺失', missing.join('、'), '重新解压完整的插件目录，不要只复制部分文件。');
  } else {
    ok('清单引用的文件齐全', `${need.size} 个`);
  }
}

// ---------- 5. 浏览器数据目录（可选诊断） ----------
function checkBrowserProfiles() {
  if (platform() !== 'win32') return;
  const home = homedir();
  const profiles = [
    ['Edge', join(home, 'AppData', 'Local', 'Microsoft', 'Edge', 'User Data', 'Default', 'Secure Preferences')],
    ['Chrome', join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Secure Preferences')],
  ];

  for (const [name, file] of profiles) {
    if (!existsSync(file)) continue;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      const settings = data?.extensions?.settings || {};
      const unpacked = Object.entries(settings)
        .filter(([, v]) => v?.location === 8)
        .map(([id, v]) => ({ id, path: v?.path, disabled: v?.disable_reasons || [] }));

      const mine = unpacked.find(
        (e) => e.path && resolve(e.path).toLowerCase() === EXT_DIR.toLowerCase()
      );

      if (mine) {
        if (mine.disabled.length) {
          warn(`${name} 已登记但被禁用`, `原因码 ${mine.disabled.join(',')}`,
            `打开 ${name === 'Edge' ? 'edge' : 'chrome'}://extensions 启用它。`);
        } else {
          ok(`${name} 已登记此插件`, `ID ${mine.id}`);
        }
      } else if (unpacked.length) {
        info(`${name} 中有其他未打包插件`, unpacked.map((e) => e.path).join('；'));
      }
    } catch { /* 浏览器在运行时会锁文件，读不到就跳过 */ }
  }
}

// ---------- 主流程 ----------
console.log('\n保鲜 · 插件安装体检');
console.log('='.repeat(56));
console.log(`检查目录：${EXT_DIR}\n`);

const mf = checkManifest();
if (mf) {
  checkPathRisk();
  checkDirHygiene();
  checkFiles(mf);
}
checkBrowserProfiles();

const icon = { ok: '✓', warn: '!', fail: '×', info: '·' };
for (const r of results) {
  console.log(`${icon[r.level]} ${r.title}`);
  if (r.detail) console.log(`    ${r.detail}`);
  if (r.fix) console.log(`    → ${r.fix}`);
}

const fails = results.filter((r) => r.level === 'fail').length;
const warns = results.filter((r) => r.level === 'warn').length;

console.log('\n' + '-'.repeat(56));
if (fails) {
  console.log(`结论：${fails} 项阻断性问题，插件无法正常加载。按上面的 → 提示逐条修。`);
  process.exit(1);
} else if (warns) {
  console.log(`结论：${warns} 项风险提示。能装上，但可能在重启、移动目录后失效。`);
  process.exit(0);
} else {
  console.log('结论：全部通过。');
  console.log('\n加载方法：');
  console.log('  1. 打开 edge://extensions 或 chrome://extensions');
  console.log('  2. 开启「开发人员模式」');
  console.log('  3. 点「加载解压缩的扩展」，选择：');
  console.log(`     ${EXT_DIR}`);
  process.exit(0);
}
