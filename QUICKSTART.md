# 保鲜提交版 · v1.5.1

## 启动

需要 Node.js 18+，零第三方依赖。将ZIP解压到一个新的固定目录，进入直接包含 package.json 的文件夹。

从项目根目录的 `.env.example` 复制出 `.env.local`，在 `MODEL_API_KEY=` 后填写自己的 DeepSeek 密钥。保存配置后重启服务。

运行 node start.mjs --open。默认网页地址 http://127.0.0.1:8731 。需要换端口时运行 node start.mjs --port 9000 --open，并同步扩展弹窗中的服务地址。端口以命令行参数为准。

Edge 打开 edge://extensions，Chrome 打开 chrome://extensions，开启开发者模式，加载本项目的 extension 文件夹。更新代码后重新加载扩展，再刷新知乎页面。

服务可在空配置下启动。联网回放会预检模型接口。密钥只保存在本地 `.env.local`。

## 自检与验证范围

依次运行：

    node scripts/check-reading.mjs
    node scripts/check-claim-v2.mjs
    node scripts/check-extract.js
    node scripts/replay.mjs

最后一条命令回放 Notion、Figma 和 Excel 三篇样本，输出四态分布、未判对错句数、暂未核实率和应核失败率。启用 `V=1` 可查看各句的诊断和取用来源。前三条命令是离线回归。

## 演示顺序

无需配置即可打开 `public/demo/index.html`，点查 Obsidian 旧许可说明或 Docker Compose 旧安装命令。体验页保存了人工复核过的历史结果，真实联网核验由本地服务完成。

1. 在知乎原页点查旧教程中的许可、版本或操作说明。先读卡片里的现行做法，再展开依据核对原文引文。
2. 用本地首页的 Obsidian 示例展示规则更新。2025 年 2 月 20 日起，工作使用免费，商业许可可选。展开公告引文可核对日期、旧规则和新规则。[Obsidian 变更公告](https://obsidian.md/blog/free-for-work/)
3. 用一篇 Docker 长文演示「核验整篇」。有变化或限制时先看提醒，已有操作仍适用时可直接看到已核实内容。通过「定位原句」返回文章。
4. 联网受阻时，可用本地首页已标记采集日期的「历史核验」示例继续演示。启动命令为 `node start.mjs --no-env --open`。
