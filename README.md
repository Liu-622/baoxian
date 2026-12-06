# 保鲜

面向知乎旧教程的时效核验插件。点一下收费规则、版本要求或操作步骤，查看今天该怎么做、有哪些适用条件，以及依据在哪。查到有明确日期的变更时，可以为原作者复制一条带日期和出处的补注。

![保鲜封面](assets/cover.png)

[免安装体验](https://baoxian-tutorial-check.remoteblade32.chatgpt.site/) · [实测记录](https://baoxian-tutorial-check.remoteblade32.chatgpt.site/audit) · [参赛介绍](参赛提交.md)

## 运行 v1.5.1

需要 Node.js 18 或更新版本。服务无第三方运行依赖。

### 先体验历史案例

双击打开 `public/demo/index.html`，点查 Obsidian 和 Docker Compose 的历史案例。页面标明来源和核对日期。也可运行 `node start.mjs --no-env --open`，从本地首页进入示例。

### 安装扩展并联网核验

1. 将根目录的 `.env.example` 复制为 `.env.local`，填入自己的 `MODEL_API_KEY`。扩展通过本地服务使用 DeepSeek。
2. 在项目根目录运行 `node start.mjs --open`。默认本地服务地址为 `http://127.0.0.1:8731`。
3. 打开 `edge://extensions` 或 `chrome://extensions`，开启开发者模式，加载解压的 `extension` 文件夹。
4. 刷新知乎教程页，点击「点查原句」。也可以使用「核验整篇」查看会影响操作的变化。

密钥保存在本地 `.env.local`。启动和调试选项见 [快速开始](QUICKSTART.md)。

## 源码结构

| 目录 | 内容 |
| --- | --- |
| `extension/` | Edge / Chrome 扩展、原句高亮和核验卡 |
| `server/` | 选句、检索、引文核对、变更判断、作者补注 |
| `public/` | 本地核验网页及免安装历史体验 |
| `data/` | 本地证据库与示例数据 |
| `scripts/` | 验收、回放和打包 |
| `assets/` | 项目封面与图标 |

## 验收

```sh
npm test
npm run check:reading
npm run check:claim
npm run check:extension
```

联网实测脚本为 `node scripts/submission-audit.mjs`，需要预先启动已配置密钥的服务。实测页列出了所测样本、结论与耗时。

## 公开工作台源码

`web-workbench/` 提供公网工作台的资料核对与 HTTP 路由。无账号、无密钥即可核验已覆盖主题，后端每次读取公开资料并核对引文。扩展仍可连接本地 DeepSeek 服务，在知乎网页上使用通用检索。

构建托管版时，先生成插件包，再准备静态资源并打包 Worker。

```sh
node scripts/package.mjs --out baoxian-v1.5.1-submission
node web-workbench/prepare.mjs
npx --yes esbuild@0.25.12 web-workbench/worker.mjs --bundle --format=esm --platform=browser --outfile=dist/server/index.js --minify
```
