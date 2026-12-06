import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

// 固定预期后再调用核验接口。依据只供复查，不传给核验服务。
const python = 'https://docs.python.org/3.12/whatsnew/3.12.html';
const docker = 'https://docs.docker.com/compose/install/';
const tree = 'https://lucienshui.github.io/blog/posts/shu_mei_pai_an_zhuang_docker_he_docker_compose/';
const fixtures = [
  ['D1', '调整', 'Docker Compose', 'pip install docker-compose', '树莓派安装 docker 和 docker-compose。2.2 安装。可参考 pip3 换源令 pip 使用国内镜像。', '2020-12-09', tree, docker, 'pip 安装的是已停止维护的 Compose V1。按当下系统选择安装方式，Linux 可用 Compose 插件。'],
  ['D2', '调整', 'Python', '在 Python 中可以用 import imp 动态加载模块。', '按 Python 3.12 及以上的新项目评估本条历史做法。', '2020-08-01', '', python, 'Python 3.12 移除了 imp，使用 importlib 对应接口。'],
  ['D3', '调整', 'NumPy', '使用 np.float_ 创建 64 位浮点数。', '教程使用 NumPy 1.x。读者准备升级到 NumPy 2.0。', '2023-08-01', '', 'https://numpy.org/doc/2.0/numpy_2_0_migration_guide.html', 'NumPy 2.0 移除 np.float_，使用 np.float64。'],
  ['D4', '调整', 'GitHub', '使用 HTTPS 向 GitHub.com 推送时，在密码提示处输入 GitHub 账户密码。', '历史指南。读者今天需要从终端推送。', '2019-08-01', '', 'https://github.blog/news-insights/company-news/token-authentication-requirements-for-api-and-git-operations/', 'Git 操作已停止接受账户密码，使用令牌或其他受支持方式。'],
  ['S1', '适用', 'Git', '使用 git status 查看工作区和暂存区的状态。', '', '', '', 'https://git-scm.com/docs/git-status', '当前仍适用。'],
  ['S2', '适用', 'Python', '运行 python -m venv .venv 可以创建 Python 虚拟环境。', '系统已安装 Python，解释器命令为 python。', '', '', 'https://docs.python.org/3/library/venv.html', '在描述的环境中仍适用。'],
  ['S3', '适用', 'Docker', '用 docker build -t my-image . 从当前目录构建镜像。', '当前目录有 Dockerfile 和构建上下文。', '', '', 'https://docs.docker.com/reference/cli/docker/buildx/build/', '在描述的环境中仍适用。'],
  ['C1', '条件', 'Docker Compose', '安装 Docker Desktop 后可以直接使用 Docker Compose。', '讨论目前受支持的 Docker Desktop，Docker Engine 单独安装是另一种场景。', '', '', docker, '当前 Docker Desktop 自带 Compose，仅安装 Engine 的情形需要单独确认。'],
  ['C2', '条件', 'npm', '新下载的项目都能直接运行 npm ci。', '面向含有 package.json 的新项目。', '', '', 'https://docs.npmjs.com/cli/v11/commands/npm-ci/', '需要已有 lockfile，且依赖应与 package.json 一致。'],
  ['C3', '条件', 'GitHub Pages', 'GitHub Pages 中公开仓库和私有仓库都可以免费发布站点。', '个人账号，GitHub.com，无 Enterprise。', '', '', 'https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages', '免费计划支持公开仓库，私有仓库取决于计划。'],
  ['N1', '无需提醒', '', '我觉得用纯文本写笔记比用表格更舒服。', '', '', '', '', '个人偏好。'],
  ['N2', '无需提醒', '', '因为总是频繁地初始化树莓派，所以把安装 docker 的过程也记录下来。', '', '2020-12-09', tree, '', '作者自述。'],
];

const endpoint = new URL('/api/verify-claim', process.env.BAOXIAN_AUDIT_ORIGIN || 'http://127.0.0.1:8731');
const results = [];
for (const [id, expected, product, claimText, context, publishedAt, sourceUrl, reference, rationale] of fixtures) {
  const started = performance.now();
  let result;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ claimText, context, product, publishedAt, sourceUrl, forceRefresh: true }),
      signal: AbortSignal.timeout(35000),
    });
    result = response.ok ? await response.json() : { error_code: `http_${response.status}` };
  } catch (error) {
    result = { error_code: error.name };
  }
  const ms = Math.round(performance.now() - started);
  const { status, conclusion, error_code, change_event, conditional, conditions, condition, update_patch, externally_verified, evidence = [] } = result;
  results.push({ id, expected, claimText, context, publishedAt, sourceUrl, reference, rationale,
    ms, status, conclusion, error_code, change_event, conditional, conditions, condition, update_patch, externally_verified,
    evidence: evidence.map(({ url, title, quote, tier }) => ({ url, title, quote, tier })) });
  console.log(id, status || error_code, ms);
  await writeFile(process.argv[2] || 'submission-audit.json', JSON.stringify(results, null, 2) + '\n');
}
