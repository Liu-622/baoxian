// 开机静默启动保鲜服务。
// 由 start-hidden.vbs 调用，不弹窗口、不占任务栏。
// 若服务已在运行（端口已监听），直接退出，不会启动第二个实例。
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LOG = path.join(ROOT, 'server-autostart.log');

function log(msg) {
  try { fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`); } catch (_) {}
}

// 先读 .env.local，再决定端口——顺序错了会落到随机端口
function loadEnv() {
  const file = path.join(ROOT, '.env.local');
  if (!fs.existsSync(file)) { log('no .env.local'); return; }
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^(?:#\s*)?([A-Z_][A-Z0-9_]*)=(.+)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { try { s.destroy(); } catch (_) {} resolve(v); };
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
    s.setTimeout(1500, () => done(false));
  });
}

log('autostart begin');
loadEnv();
const PORT = Number(process.env.PORT || 8731);
process.env.PORT = String(PORT);
log(`port=${PORT}`);

if (await portInUse(PORT)) {
  log('already running, exit');
  process.exit(0);
}

// 控制台输出改写到日志，出问题能追
const out = fs.createWriteStream(LOG, { flags: 'a' });
console.log = (...a) => out.write(`[${new Date().toISOString()}] ${a.join(' ')}\n`);
console.error = (...a) => out.write(`[${new Date().toISOString()}] ERROR ${a.join(' ')}\n`);
process.on('uncaughtException', (e) => { log('uncaught ' + (e && e.stack || e)); process.exit(1); });
process.on('unhandledRejection', (e) => { log('unhandled ' + (e && e.stack || e)); process.exit(1); });

try {
  // Windows 上 import() 只认 file:// URL，直接给盘符路径会报 ERR_UNSUPPORTED_ESM_URL_SCHEME
  await import(pathToFileURL(path.join(ROOT, 'server', 'index.js')).href);
  log('service imported');
} catch (e) {
  log('import failed ' + (e && e.stack || e));
  process.exit(1);
}
