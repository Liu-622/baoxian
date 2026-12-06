import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import samples from '../server/web-samples.js';
import { coverage, limits } from './settings.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFile(resolve(root, path), 'utf8');
const archive = process.argv[2] || 'dist/baoxian-v1.5.1-submission.zip';
const styles = '<link rel="stylesheet" href="/workbench.css?v=2">';
const shortcut = '<a class="nav-btn" href="/audit">实测记录</a><a class="nav-btn download-link" href="/install">下载插件</a>';
const scope = `<details class="scope"><summary>查看网页版核验范围</summary><p>${coverage.join('、')}。可粘贴自己的正文，单次最多 ${limits.article.toLocaleString('zh-CN')} 字。<a href="/install">获取完整插件</a></p></details>`;
const index = (await read('public/index.html'))
  .replace('</head>', `${styles}\n</head>`)
  .replace('<title>保鲜 · 旧教程时效核验</title>', '<title>保鲜 · 旧教程核验工作台</title>')
  .replace('<a class="nav-btn" href="/demo/index.html">免安装体验</a>', '')
  .replace('<a class="nav-btn" href="/half-life.html">知识半衰期 ↗</a>', shortcut)
  .replace('这篇旧教程，<br>今天还能用吗？', '旧教程，<br>今天还能照着做吗？')
  .replace('用官方资料逐句核验，看看哪些说法仍适用、哪些条件已经变了。', '把教程放进工作台，查看哪些步骤今天需要调整、适用于什么环境，以及依据在哪。')
  .replace('<label class="field-label" for="articleInput">教程正文</label>', '<h2 class="input-title">核验你的教程</h2><label class="field-label" for="articleInput">教程正文</label>')
  .replace('id="articleInput" rows="6"', `id="articleInput" rows="5" maxlength="${limits.article}"`)
  .replace('id="pcArticle" placeholder', `id="pcArticle" maxlength="${limits.article}" placeholder`)
  .replace('<p class="coverage" id="coverageLine" role="status"></p>', `<p class="coverage" id="coverageLine" role="status"></p>${scope}`);
const install = (await read('public/demo/install.html'))
  .replace('href="./index.html" class="brand"', 'href="/" class="brand"')
  .replace('href="./index.html">返回体验', 'href="/workbench">返回工作台')
  .replace('<!-- ZIP_DOWNLOAD -->', '<p><a class="primary" href="/baoxian-v1.5.1-submission.zip" download>下载 v1.5.1 插件与服务</a></p>');
const audit = (await read('public/demo/audit.html'))
  .replace('href="./index.html" class="brand"', 'href="/" class="brand"')
  .replace('href="./index.html">返回体验', 'href="/workbench">返回工作台')
  .replace('<h1>12 条单句联网验收</h1>', '<h1>12 条单句联网验收</h1>\n<p>本页记录 v1.5.0 与 v1.5.1 本地 DeepSeek 核验的测试。公开工作台采用已覆盖主题的联网资料核对。</p>');
const quickSamples = [
  { ...samples.webSamples[0], title: 'Obsidian 商用许可', url: 'https://v2ex.com/t/904698', publishedAt: '2022-12-26' },
  {
    name: 'development-tools',
    title: '开发环境安装',
    text: '在 Linux 上，可以用 pip install docker-compose 安装 Compose。\n\n安装 Docker Desktop 后可以直接使用 Docker Compose。\n\n所有新下载的项目都能直接运行 npm ci 安装依赖。\n\n用 git status 可以查看工作区和暂存区的状态。',
    publishedAt: '',
  },
  {
    name: 'python-migration',
    title: 'Python 与 NumPy 迁移',
    text: 'Python 可以通过 import imp 导入模块。\n\nNumPy 使用 np.float_ 创建 64 位浮点数。',
    publishedAt: '',
  },
];

const assets = {
  '/': { type: 'text/html; charset=utf-8', text: await read('web-workbench/home.html') },
  '/workbench': { type: 'text/html; charset=utf-8', text: index },
  '/install.html': { type: 'text/html; charset=utf-8', text: install },
  '/audit.html': { type: 'text/html; charset=utf-8', text: audit },
};
const mime = { css: 'text/css', js: 'application/javascript', html: 'text/html' };
for (const [url, file] of Object.entries({
  '/home.css': 'web-workbench/home.css', '/home.js': 'web-workbench/home.js',
  '/style.css': 'public/style.css', '/point.css': 'public/point.css', '/app.js': 'public/app.js',
  '/point.js': 'public/point.js', '/half-life.html': 'public/half-life.html', '/half-life.js': 'public/half-life.js',
  '/workbench.css': 'web-workbench/workbench.css', '/demo/index.html': 'public/demo/index.html',
  '/demo.css': 'public/demo/demo.css', '/demo.js': 'public/demo/demo.js',
  '/demo/demo.css': 'public/demo/demo.css', '/demo/demo.js': 'public/demo/demo.js',
})) {
  assets[url] = { type: mime[url.split('.').at(-1)] + '; charset=utf-8', text: await read(file) };
}
assets['/demo/audit.html'] = assets['/audit.html'];
assets['/demo/install.html'] = assets['/install.html'];
const base64 = (await readFile(resolve(root, archive))).toString('base64');
const output = fileURLToPath(new URL('./.generated/inputs.mjs', import.meta.url));
await mkdir(dirname(output), { recursive: true });
await writeFile(output, `export const assets = ${JSON.stringify(assets)};\nexport const samples = ${JSON.stringify(quickSamples)};\nexport const downloadBase64 = ${JSON.stringify(base64)};\n`);
