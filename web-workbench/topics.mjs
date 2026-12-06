const source = (url, title, ...quotes) => ({ url, title, quotes });
const obsidian = source('https://obsidian.md/blog/free-for-work/', 'Obsidian 工作许可变更公告',
  'February 20, 2025',
  'companies with two or more employees were required to purchase a Commercial license',
  'the Obsidian Commercial license is optional');
const compose = source('https://docs.docker.com/compose/install/', 'Docker Compose 安装文档',
  'Docker Desktop includes Docker Compose', 'This method is only available on Linux');
compose.mirror = 'https://raw.githubusercontent.com/docker/docs/main/content/manuals/compose/install/_index.md';
const composePackage = source('https://pypi.org/project/docker-compose/', 'docker-compose 的 PyPI 发布页',
  'pip install docker-compose', 'docker-compose 1.29.2');
const composeRetired = source('https://docs.docker.com/retired/', 'Docker 停止维护的产品清单',
  'Compose v1 is no longer maintained');
composeRetired.mirror = 'https://raw.githubusercontent.com/docker/docs/main/content/manuals/retired.md';
const python = 'https://docs.python.org/3.12/whatsnew/3.12.html';
const numpy = source('https://numpy.org/doc/2.0/numpy_2_0_migration_guide.html', 'NumPy 2.0 迁移指南',
  'float_ Use np.float64 instead.');
const npm = source('https://docs.npmjs.com/cli/v11/commands/npm-ci/', 'npm ci 命令手册',
  'The project must have an existing package-lock.json or npm-shrinkwrap.json',
  'If dependencies in the package lock do not match those in package.json');

const supported = (conclusion, sources) => ({ status: 'still_supported', conclusion, sources });
const changed = (conclusion, sources, change_event) => ({ status: 'confirmed_change', conclusion, sources, change_event });
const conditional = (conclusion, sources, condition) => ({ status: 'conditional_change', conclusion, sources, condition });
const obsidianToday = 'Obsidian 可以免费用于工作，商业许可可选。';
const historical = /^(?:以前|曾经|此前|当时|过去|旧规则|旧版原来)|(?:早期|原先)[^。]{0,9}(?:要求|支持|使用)/;
const about = /[？?]$|^(?:听说|据说|我猜|假设|有传言|我觉得|我喜欢|我更喜欢)/;
const earlyPython = /\bPython\s*3\.(?:[0-9]|10|11)\b/i;
const removed = /(?:移除|废除|不再支持|不能再用|不能导入|改用|替换为)/;

export const coverage = ['Obsidian 工作许可', 'Docker Compose 安装', 'Python 模块迁移', 'NumPy 2.0 迁移', 'npm ci 锁文件', 'Git 状态命令'];

// Each route checks the exact scope of a known claim before allowing a verdict.
// The literal fragments below are re-read before publishing a result.
export const topics = [
  {
    id: 'obsidian-license',
    identify(text, context) {
      if (!/\bObsidian\b/i.test(text + ' ' + context) || /Sync|Publish|同步|发布服务|教育优惠/i.test(text)) return;
      if (!/商(?:业|用)许?可|商用授权|商用|工作用途|用于工作|工作使用/.test(text)) return;
      const noPurchase = /(?:无(?:需|须)|不(?:必|用|需要))(?:先)?(?:购买|买|付费)|可选|自愿购买/.test(text);
      if (noPurchase || /(?:商用|工作)(?:也|可|使用|完全){0,5}免费|可免费用于工作/.test(text)) return supported(obsidianToday, [obsidian]);
      if (!/(?:必须|需要|要求|得|须)(?:先|要)?(?:付费|购买|买|有).{0,12}(?:商(?:业|用)|许可|授权)|商用.{0,8}(?:收费|付费)/.test(text)) return;
      const twoEmployees = /(?:两|二|2)\s*(?:名|个|位)?(?:及以上|以上|或更多)?\s*(?:员工|雇员)|(?:员工|雇员).{0,8}(?:两|二|2)/.test(text);
      return changed(obsidianToday, [obsidian], twoEmployees ? {
        date: '2025-02-20',
        before: '两名及以上员工的公司将 Obsidian 用于工作需要购买商业许可。',
        after: obsidianToday,
        url: obsidian.url,
      } : undefined);
    },
  },
  {
    id: 'compose-pip',
    identify(text, context) {
      if (!/\bpip3?\s+install\s+docker-compose\b/i.test(text) || /不要|不用|无需|避免|不建议|别用|停止|淘汰|只(?:能)?安装.{0,6}V1/i.test(text)) return;
      if (/固定在.{0,8}V1|仅复现|保留旧环境/i.test(context + text)) return;
      return changed('pip 安装的是已停止维护的 Compose V1。新部署可使用 Docker Desktop 自带的 Compose，受支持的 Linux 可按文档安装插件。', [composePackage, composeRetired, compose]);
    },
  },
  {
    id: 'compose-desktop',
    identify(text) {
      if (!/\bDocker Desktop\b/i.test(text) || !/\bCompose\b/i.test(text) || !/安装|带|集成|内置|直接使用/.test(text)) return;
      if (/收费|订阅|商业|授权|许可|不用安装 Docker Desktop/i.test(text)) return;
      const current = '当前 Docker Desktop 已集成 Docker Compose。';
      return /不(?:包含|集成|内置|自带)|必须另|需要单独安装/.test(text)
        ? changed(current, [compose])
        : /自带|内置|包含|集成|直接使用/.test(text) ? supported(current, [compose]) : undefined;
    },
  },
  {
    id: 'python-imp',
    identify(text, context) {
      if (!/\bimp\b/.test(text) || !/(?:import\s+imp|\bimp\.(?:load|find)|\bimp\s*模块)/.test(text)) return;
      if (earlyPython.test(text) || /(?:限定|仅在|固定).{0,12}3\.11/.test(context)) return;
      const doc = source(python, 'Python 3.12 变更说明', 'The imp module has been removed.');
      const current = 'Python 3.12 起已移除 imp，升级时改用 importlib 对应接口。';
      if (removed.test(text)) {
        if (!/3\.12/.test(text)) return;
        return supported(current, [doc]);
      }
      return conditional(current, [doc], '请先确认运行环境。Python 3.12 及以后需要迁移。');
    },
  },
  {
    id: 'numpy-float',
    identify(text) {
      if (!/\b(?:np|numpy)\.float_\b/.test(text) || /\bNumPy\s*1\.[\w.]+/i.test(text)) return;
      const current = 'NumPy 2.0 已移除 np.float_，升级时使用 np.float64。';
      if (removed.test(text)) {
        if (!/\b2\.0\b/.test(text)) return;
        return supported(current, [numpy]);
      }
      return conditional(current, [numpy], '请按项目中的 NumPy 版本判断。迁移到 2.0 时需要替换。');
    },
  },
  {
    id: 'npm-ci',
    identify(text) {
      if (!/\bnpm\s+ci\b/.test(text)) return;
      const current = '运行 npm ci 前项目须已有 package-lock.json 或 npm-shrinkwrap.json，并与 package.json 的依赖保持一致。';
      if (/(?:无须|无需|不需要|不用|没有).{0,14}(?:锁文件|lock\.json)|(?:任何|所有|都能|都可以)/.test(text)) {
        return conditional(current, [npm], '有匹配的锁文件，才适合直接运行 npm ci。');
      }
      if (/(?:需要|须有|必须|依赖).{0,14}(?:锁文件|lock\.json)|(?:锁文件|lock\.json).{0,12}(?:必须|需要)/.test(text)) {
        return supported('npm ci 要求项目已有 package-lock.json 或 npm-shrinkwrap.json。', [npm]);
      }
      if (/(?:安装|运行|执行|使用|直接|可以|用)/.test(text)) {
        return conditional(current, [npm], '适用于已有且匹配的锁文件。');
      }
    },
  },
  {
    id: 'git-status',
    identify(text) {
      if (!/\bgit\s+status\b/.test(text) || !/(?:查询|查看|显示|检查).{0,16}(?:工作区|工作树|暂存区)/.test(text)) return;
      if (/不会|不能|不显示|只(?:能)?|仅限|只能/.test(text)) return;
      return supported('git status 可查看工作区和暂存区的状态，也会列出未跟踪文件。', [
        source('https://git-scm.com/docs/git-status', 'Git 状态命令手册', 'differences between the working tree and the index', 'working tree that are not tracked by Git'),
      ]);
    },
  },
];

export function matchTopic(text, context = '') {
  if (historical.test(text) || about.test(text)) return null;
  for (const topic of topics) {
    const plan = topic.identify(text, context);
    if (plan) return { id: topic.id, ...plan };
  }
  return null;
}
