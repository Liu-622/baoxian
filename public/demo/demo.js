const cases = {
  license: {
    scenario: '三人团队准备选笔记软件',
    title: '还需要买商业许可吗？',
    byline: 'MicroSharpAnt · 2022 年 12 月 26 日 · V2EX',
    claim: '对于那些拥有两名及以上员工的公司或组织，以商业目的使用 Obsidian 的话，则需要购买商用许可证。',
    original: 'https://v2ex.com/t/904698',
    badge: '规则已更新 · 2025 年 2 月 20 日',
    verdict: '现在可以免费用于工作',
    beforeLabel: '当时',
    before: '两名及以上员工的公司用于工作时需要购买商用许可。',
    after: '工作使用免费，商业许可可选。',
    evidenceLabel: '查看变更公告',
    evidence: 'https://obsidian.md/blog/free-for-work/',
    patch: '更新：自 2025 年 2 月 20 日起，Obsidian 可免费用于工作，商业许可改为自愿购买。依据：https://obsidian.md/blog/free-for-work/',
  },
  compose: {
    scenario: '今天重新配置一台树莓派',
    title: 'Compose 还要通过 pip 安装吗？',
    byline: 'Lucien · 2020 年 12 月 9 日 · Lucien’s Blog · CC BY 4.0',
    claim: 'pip install docker-compose',
    original: 'https://lucienshui.github.io/blog/posts/shu_mei_pai_an_zhuang_docker_he_docker_compose/',
    badge: '按当前资料需调整',
    verdict: '新环境用当前的 Compose 安装方式',
    beforeLabel: '旧教程',
    before: '这条 pip 命令安装的是 Compose V1。V1 已停止维护。',
    after: '在受支持的 Linux 系统上，按 Docker 文档安装 Compose 插件，再运行 docker compose version 检查版本。Docker Desktop 已集成 Compose。',
    evidenceLabel: '查看当前安装说明',
    evidence: 'https://docs.docker.com/compose/install/',
    patch: '更新：若在受支持的 Linux 系统上重新部署，请按文档安装 Compose 插件，并用 docker compose version 检查版本。原 pip 步骤供旧环境参考。依据：https://docs.docker.com/compose/install/',
  },
};

const get = (id) => document.getElementById(id);
const claim = get('claim');
const finding = get('finding');
const patch = get('patch');
const patchButton = get('patchButton');
const patchText = get('patchText');
const feedback = get('feedback');
const caseButtons = document.querySelectorAll('[data-case]');

function selectCase(name) {
  const entry = cases[name];
  for (const [id, key] of [['scenario', 'scenario'], ['caseTitle', 'title'], ['byline', 'byline'], ['claim', 'claim'],
    ['badge', 'badge'], ['verdict', 'verdict'], ['beforeLabel', 'beforeLabel'], ['before', 'before'], ['after', 'after'],
    ['evidence', 'evidenceLabel']]) {
    get(id).textContent = entry[key];
  }
  get('original').href = entry.original;
  get('evidence').href = entry.evidence;
  patchText.value = entry.patch;
  finding.hidden = patch.hidden = true;
  get('placeholder').hidden = false;
  claim.setAttribute('aria-expanded', 'false');
  patchButton.setAttribute('aria-expanded', 'false');
  feedback.textContent = '';
  for (const button of caseButtons) button.setAttribute('aria-pressed', String(button.dataset.case === name));
}

for (const button of caseButtons) button.addEventListener('click', () => selectCase(button.dataset.case));
claim.addEventListener('click', () => {
  get('placeholder').hidden = true;
  finding.hidden = false;
  claim.setAttribute('aria-expanded', 'true');
  finding.focus();
});
patchButton.addEventListener('click', async () => {
  patch.hidden = false;
  patchButton.setAttribute('aria-expanded', 'true');
  const text = patchText.value;
  try {
    await navigator.clipboard.writeText(text);
    if (!patch.hidden && patchText.value === text) feedback.textContent = '已复制';
  } catch {
    if (patch.hidden || patchText.value !== text) return;
    patchText.focus();
    patchText.select();
    feedback.textContent = '已选中补注，可手动复制';
  }
});
selectCase('license');
