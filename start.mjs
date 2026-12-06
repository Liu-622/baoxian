#!/usr/bin/env node
/**
 * 保鲜 · 一键启动
 *
 * 一条命令把本地服务跑起来：固定端口、加载 .env.local、打印可点链接、可选自动开浏览器。
 * 零第三方依赖，只需 Node 18+。
 *
 * 用法：
 *   node start.mjs                 启动（默认端口 8731）
 *   node start.mjs --port 9000     换端口
 *   node start.mjs --open          启动后自动打开浏览器
 *   node start.mjs --no-env        忽略 .env.local，纯本地证据库模式
 *
 * 为什么固定端口：插件默认连 http://127.0.0.1:8731。
 * 服务若随机分配端口，插件就连不上，表现为「装好了但没反应」。
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = __dirname;
const DEFAULT_PORT = 8731;

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function flag(name) { return argv.includes(name); }
function argOf(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

const port = parseInt(argOf('--port', String(DEFAULT_PORT)), 10);
const autoOpen = flag('--open');
const useEnv = !flag('--no-env');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`端口不合法：${port}`);
  process.exit(1);
}

// ---------- 读取 .env.local ----------
function loadEnv(file) {
  const out = {};
  if (!existsSync(file)) return out;
  const text = readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k) out[k] = v;
  }
  return out;
}

const envFile = join(PROJECT_DIR, '.env.local');
const fileEnv = useEnv ? loadEnv(envFile) : {};

// ---------- 组装环境变量 ----------
// 优先级：命令行/系统环境 > .env.local > 默认值
const env = { ...process.env };
// 密钥只接受本项目 .env.local；--no-env 启动时保持离线配置。
delete env.MODEL_API_KEY;
delete env.SEARCH_API_KEY;

// PORT 用命令行指定的，不允许被 .env.local 覆盖
env.PORT = String(port);

for (const [k, v] of Object.entries(fileEnv)) {
  if (k === 'PORT') continue;
  if (env[k] === undefined || env[k] === '') env[k] = v;
}

// 没有 key 时给个明确提示，而不是静默降级
const hasKey = !!(env.MODEL_API_KEY && env.MODEL_API_KEY.trim());

// ---------- 启动前检查端口 ----------
const url = `http://127.0.0.1:${port}`;

async function isPortBusy(p) {
  const { createConnection } = await import('node:net');
  return new Promise((resolveBusy) => {
    const sock = createConnection({ host: '127.0.0.1', port: p });
    const done = (busy) => {
      sock.destroy();
      resolveBusy(busy);
    };
    sock.setTimeout(700);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

if (await isPortBusy(port)) {
  console.error('');
  console.error(`端口 ${port} 已被占用，服务没能启动。`);
  console.error('');
  console.error('可能是上一次的服务还在跑。三个办法：');
  console.error(`  1. 换成别的端口：  npm start -- --port ${port + 1}`);
  console.error('     然后点插件图标，把服务地址改成对应端口');
  console.error('  2. 关掉之前那个终端窗口，再重新启动');
  console.error('  3. 直接看是不是已经开着了：浏览器打开 ' + url);
  console.error('');
  process.exit(1);
}

// ---------- 打印启动信息 ----------
console.log('');
console.log('保鲜 · 本地核验服务');
console.log('='.repeat(52));
console.log(`  地址      ${url}`);
console.log(`  模型能力  ${hasKey ? '已启用（' + (env.MODEL_NAME || '默认模型') + '）' : '未配置 — 可打开页面并查看原文'}`);
console.log(`  实时检索  ${hasKey ? '已配置，实际连通性由请求验证' : '需要模型 key'}`);
if (!hasKey) {
  console.log('');
  console.log('  想开启实时联网核验：');
  console.log(`    在 ${envFile} 里填 MODEL_API_KEY=你的key`);
  console.log('    没有这个文件时，复制 .env.example 为 .env.local 再填');
}
console.log('='.repeat(52));
console.log('');

// ---------- 启动服务 ----------
const serverEntry = join(PROJECT_DIR, 'server', 'index.js');
if (!existsSync(serverEntry)) {
  console.error(`找不到服务入口：${serverEntry}`);
  process.exit(1);
}

const child = spawn(process.execPath, [serverEntry], {
  cwd: PROJECT_DIR,
  env,
  stdio: 'inherit',
});

// ---------- 可选：等端口起来后开浏览器 ----------
if (autoOpen) {
  const deadline = Date.now() + 15000;
  const tryOpen = async () => {
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${url}/api/capabilities`, {
          signal: AbortSignal.timeout(1200),
        });
        if (res.ok) {
          openBrowser(url);
          return;
        }
      } catch { /* 还没起来，继续等 */ }
      await new Promise((r) => setTimeout(r, 400));
    }
    console.log('[保鲜] 等待服务超时，请手动打开 ' + url);
  };
  tryOpen();
}

function openBrowser(target) {
  const cmd =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', target]]
    : process.platform === 'darwin' ? ['open', [target]]
    : ['xdg-open', [target]];
  try {
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
    console.log('[保鲜] 已在浏览器打开 ' + target);
  } catch {
    console.log('[保鲜] 无法自动打开浏览器，请手动访问 ' + target);
  }
}

// ---------- 退出处理 ----------
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    child.kill(sig);
    process.exit(0);
  });
}
child.on('exit', (code) => process.exit(code ?? 0));
