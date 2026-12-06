import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import live from '../server/live.js';

const evidence = '官方文档确认此功能可用于桌面客户端和浏览器。';
const page = Buffer.from(`<!doctype html><main><p>${evidence}</p></main>`);
const encodings = new Map([
  ['/gzip', ['gzip', gzipSync(page)]],
  ['/deflate', ['deflate', deflateSync(page)]],
  ['/br', ['br', brotliCompressSync(page)]],
  ['/missing-encoding', ['', gzipSync(page)]],
]);
const server = createServer((req, res) => {
  const [encoding, bytes] = encodings.get(req.url);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (encoding) res.setHeader('Content-Encoding', encoding);
  res.end(bytes);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const originalFetch = globalThis.fetch;
try {
  for (const path of encodings.keys()) assert.equal(await live.fetchText(base + path), evidence);
  globalThis.fetch = async () => { throw new Error('exercise the legacy HTTP transport'); };
  for (const path of encodings.keys()) assert.equal(await live.fetchText(base + path), evidence);
  console.log('8 compression checks passed');
} finally {
  globalThis.fetch = originalFetch;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
