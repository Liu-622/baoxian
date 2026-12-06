'use strict';

const samples = require('../scripts/samples.json');
const reading = require('./reading-review');
const { ASSERTION_TYPES } = require('./time-reading');
const { extractClaimsGeneric } = require('./verify');

const checkedOn = '2026-12-04';
const checkedAt = new Date(checkedOn + 'T00:00:00+08:00');
const notionHelp = 'https://www.notion.com/help/';
const figmaStarter = 'https://help.figma.com/hc/en-us/articles/13838684089751-Starter-plan-overview';
const figmaExport = 'https://help.figma.com/hc/en-us/articles/13402894554519-Export-formats-and-settings-for-static-designs';
const microsoftExcel = 'https://support.microsoft.com/en-us/excel/functions/';

const previews = {
  'notion-vs-yinxiangbi': {
    title: 'Notion 与印象笔记',
    examples: [
      {
        text: 'Notion 免费版每个文件最多上传 5MB',
        status: 'still_supported',
        conclusion: 'Notion 免费版的单个文件上传上限仍是 5 MB。',
        sources: [[notionHelp + 'file-storage-limits-in-notion', 'Notion · 文件存储限制',
          'The 5 MB limit on each single file is separate, and it applies on the Free plan.']],
      },
      {
        text: '个人空间里的页面数量不限制，但表文件和图片都会吃空间。',
        conclusion: '官方存储说明能确认文件与图片计入工作区容量，尚缺足够依据确认页面数量这一半的说法。',
      },
      {
        text: '印象笔记免费版每月只有 60MB 上传额度。',
        status: 'still_supported',
        conclusion: '印象笔记官方帮助中心列出的免费账户每月上传额度为 60 MB。',
        sources: [['https://help.yinxiang.com/hc/articles/63016', '印象笔记 · 账户类型',
          '60 MB']],
      },
      {
        text: 'Notion 的数据库本质上是页面加属性表，同一批数据可以用表格、看板、日历、画廊四种视图切换。',
        status: 'still_supported',
        conclusion: '同一 Notion 数据库仍可以使用表格、看板、日历和画廊等视图。',
        sources: [[notionHelp + 'views-filters-and-sorts', 'Notion · 数据库视图',
          'Table, Board, List & Timeline layouts will open pages in side peek by default. Gallery & Calendar layouts will open pages in center peek']],
      },
      {
        text: '另外，Notion 的免费版现在支持无限块了。',
        status: 'confirmed_change',
        conclusion: 'Notion 免费版的区块有上限。单人工作区最多 5,000 块，两人及以上的工作区最多 1,000 块。',
        sources: [[notionHelp + 'understanding-block-usage', 'Notion · 区块用量',
          'A workspace with just one person can add up to 5,000 blocks. A workspace with two or more people can add up to 1,000 blocks.']],
      },
      {
        text: '它的导出格式是 Markdown 或 HTML',
        status: 'conditional_change',
        conclusion: 'Notion 的导出格式随对象而异。',
        condition: '导出对象是普通页面还是完整数据库。',
        branches: [
          ['普通页面', '支持 Markdown，也可以导出 HTML。', 0],
          ['完整数据库', 'Markdown/CSV 导出选项会将数据库导出为 CSV，也可单独选择 HTML。', 1],
        ],
        sources: [
          [notionHelp + 'export-your-content', 'Notion · 普通页面导出', 'exported as a Markdown file'],
          [notionHelp + 'export-your-content', 'Notion · 数据库导出', 'databases will be exported as a CSV file'],
          [notionHelp + 'export-your-content', 'Notion · HTML 导出', 'Any Notion page or database can be exported as an HTML file.'],
        ],
      },
      {
        text: '导出以后数据库的视图关系会丢。',
        conclusion: '这是数据库导出与恢复行为的事实主张。示例尚未核对导回后如何保留视图与关系。',
      }
    ],
  },
  'figma-free-plan': {
    title: 'Figma 免费版',
    examples: [
      {
        text: 'Figma 免费版对一个草稿文件里的最多 3 个协作文件有限制，也就是说你只能在同一个团队里建 3 个文件，第 4 个会提示升级。',
        status: 'conditional_change',
        conclusion: 'Starter 的草稿不限量；团队文件夹内的 Figma Design 与 Figma Sites 文件合计最多 3 个。',
        condition: '文件处于草稿，还是已移入 Starter 团队文件夹。',
        branches: [
          ['Starter 草稿', '草稿数量没有这个 3 个文件的上限。', 0],
          ['Starter 团队文件夹', 'Figma Design 与 Figma Sites 文件合计最多 3 个。', 1],
        ],
        sources: [
          [figmaStarter, 'Figma · Starter 套餐', 'On the Starter plan, you can have an unlimited number of drafts.'],
          [figmaStarter, 'Figma · Starter 套餐', '3 total Figma Design and Figma Sites files'],
        ],
      },
      {
        text: '版本历史只保留 30 天。',
        status: 'still_supported',
        conclusion: 'Figma Starter 套餐可访问最近 30 天的版本历史。',
        sources: [[figmaStarter, 'Figma · Starter 套餐', 'Only 30 days version history']],
      },
      {
        text: 'Figma 的组件库在免费版里是可以用的，但你没法把共享组件库发布给整个团队用。',
        status: 'conditional_change',
        conclusion: 'Starter 支持创建本地组件；把组件发布为供其他文件使用的共享库，需要支持发布的套餐。',
        condition: '操作是创建本地组件，还是发布跨文件共享的库。',
        branches: [
          ['Starter 中创建组件', '可以在设计文件中创建组件和样式。', 0],
          ['Starter 中发布共享库', '无法发布供其他文件使用的团队共享库。', 1],
        ],
        sources: [
          ['https://help.figma.com/hc/en-us/articles/360025508373-Publish-a-library', 'Figma · 发布组件库', 'create components and styles on the free Starter plan'],
          ['https://help.figma.com/hc/en-us/articles/360025508373-Publish-a-library', 'Figma · 发布组件库', "you can't publish them in a library to access them in other files"],
        ],
      },
      {
        text: '它现在支持在浏览器里直接打开，不用装客户端；Windows 和 Mac 都有桌面版，Linux 只能用网页版。',
        status: 'conditional_change',
        conclusion: '浏览器可直接使用。Windows、macOS 有官方桌面版，Linux 可用网页版。',
        condition: '取决于操作系统及使用浏览器还是桌面应用。',
        branches: [
          ['Windows 或 macOS', '可使用网页版，也可安装官方桌面版。', 0],
          ['Linux', '使用受支持的浏览器。官方桌面版仅列出 Windows 和 macOS。', 1],
        ],
        sources: [
          ['https://help.figma.com/hc/en-us/articles/5601429983767-Guide-to-the-Figma-desktop-app', 'Figma · 桌面应用',
            'Figma has desktop apps available for macOS and Windows.'],
          ['https://help.figma.com/hc/en-us/articles/360039827194-What-are-the-system-requirements-for-Figma', 'Figma · 系统要求',
            'Any Linux OS that supports the browsers mentioned above'],
        ],
      },
      {
        text: '导出的话，Figma 可以导出 PNG、JPG、SVG、PDF，还能导出 1x、2x、3x 的多倍图',
        status: 'conditional_change',
        conclusion: '这四种格式都可以导出，放大倍率要看所选格式。',
        condition: '取决于导出格式。',
        branches: [
          ['PNG 或 JPG', '可使用倍率导出，例如 2× 或 3×。', 0],
          ['SVG 或 PDF', 'Figma 只支持按 1× 直接导出。', 1],
        ],
        sources: [
          [figmaExport, 'Figma · 导出比例', 'use it as a multiplier'],
          [figmaExport, 'Figma · SVG 导出限制', 'Figma only supports exports for SVGs at 1x.'],
          [figmaExport, 'Figma · PDF 导出限制', 'Figma only supports PDF exports at 1x.'],
        ],
      },
      {
        text: 'Figma 被 Adobe 收购了',
        status: 'confirmed_change',
        conclusion: '拟议收购未完成。Adobe 与 Figma 在 2023 年 12 月宣布终止合并协议。',
        sources: [['https://news.adobe.com/news/news-details/2023/adobe-and-figma-mutually-agree-to-terminate-merger-agreement',
          'Adobe · 终止合并公告', 'entered into a mutual agreement to terminate their previously announced merger agreement']],
      }
    ],
  },
  'excel-vlookup': {
    title: 'Excel VLOOKUP',
    examples: [
      {
        text: '第一个参数是要找的值，第二个参数是查找区域，第三个参数是返回第几列，第四个参数是精确匹配还是近似匹配。',
        kind: 'hard_fact',
        status: 'still_supported',
        conclusion: 'VLOOKUP 仍使用查找值、表区域、返回列号和可选的匹配模式四个参数。',
        sources: [[microsoftExcel + 'vlookup-function', 'Microsoft · VLOOKUP 函数', 'lookup_value, table_array, col_index_num, [range_lookup]']],
      },
      {
        text: '第四个参数填 0 或 FALSE 才是精确匹配，不填的话默认是 TRUE，也就是近似匹配',
        status: 'still_supported',
        conclusion: 'VLOOKUP 第四个参数填 0 或 FALSE 表示精确匹配，省略时默认近似匹配。',
        sources: [
          [microsoftExcel + 'vlookup-function', 'Microsoft · VLOOKUP 函数', '0/FALSE searches for the exact value'],
          [microsoftExcel + 'vlookup-function', 'Microsoft · VLOOKUP 函数', 'default value will always be TRUE or approximate match'],
        ],
      },
      {
        text: 'VLOOKUP 只能从左往右查，被查找的值必须在区域的第一列',
        status: 'still_supported',
        conclusion: 'VLOOKUP 在所选区域的第一列查找，返回同一行中所指定的列。',
        sources: [[microsoftExcel + 'vlookup-function', 'Microsoft · 查找区域', 'must be in the first column']],
      },
      {
        text: '否则会返回 #N/A。',
        status: 'conditional_change',
        conclusion: '没有找到完全匹配时，错误码取决于 VLOOKUP 的匹配模式。',
        condition: '使用精确匹配还是近似匹配。',
        branches: [
          ['精确匹配（FALSE），找不到查找值', '返回 #N/A。', 0],
          ['近似匹配（TRUE），没有完全匹配', '可能返回近似结果，也可能返回 #N/A。', 1],
        ],
        sources: [
          ['https://support.microsoft.com/en-us/excel/how-to-correct-a-n-a-error', 'Microsoft · 精确匹配找不到值', 'so the formula returns a #N/A error.'],
          ['https://support.microsoft.com/en-us/excel/how-to-correct-a-n-a-error', 'Microsoft · 近似匹配', 'can not only result in an #N/A error, it can also return erroneous results'],
        ],
      },
      {
        text: '如果你的 Excel 是 2019 版本或者 Microsoft 365 订阅版，可以直接用 XLOOKUP',
        status: 'conditional_change',
        conclusion: 'Microsoft 365 的 Excel 支持 XLOOKUP，Excel 2019 不支持。',
        condition: '使用 Microsoft 365 的 Excel，还是 Excel 2019。',
        branches: [
          ['Microsoft 365 的 Excel', '可以使用 XLOOKUP。', 0],
          ['Excel 2019', '不支持 XLOOKUP。', 1],
        ],
        sources: [
          [microsoftExcel + 'xlookup-function', 'Microsoft · XLOOKUP 函数', 'Excel for Microsoft 365'],
          [microsoftExcel + 'xlookup-function', 'Microsoft · XLOOKUP 函数', 'not available in Excel 2016 and Excel 2019'],
        ],
      },
      {
        text: '它不需要指定列号，也不用管左右顺序。',
        status: 'still_supported',
        conclusion: 'XLOOKUP 分别指定查找区域和返回区域，无须给出列号，返回列在查找列的左侧或右侧都可以。',
        sources: [
          [microsoftExcel + 'xlookup-function', 'Microsoft · XLOOKUP 参数', 'a lookup array and a return array'],
          [microsoftExcel + 'xlookup-function', 'Microsoft · XLOOKUP 查找方向', 'regardless of which side'],
        ],
      }
    ],
  },
};

const licenseUrl = 'https://obsidian.md/blog/free-for-work/';
const licenseChange = {
  date: '2025-02-20',
  before: '至少有两名员工的公司需要为工作使用购买商业许可。',
  after: '工作使用免费，商业许可可选。',
  url: licenseUrl,
};
const licenseExample = {
  name: 'obsidian-commercial-license',
  title: 'Obsidian 商业许可 · 示例',
  text: '有两名或更多员工的公司，使用 Obsidian 工作必须购买商业许可。',
  publishedAt: '',
  preview: {
    claims: [{ id: 'sample-license', text: '有两名或更多员工的公司，使用 Obsidian 工作必须购买商业许可。', start: 0 }],
    findings: {},
    evidence: {}, verify_date: '2026-12-06', engine: 'preview', state: 'done',
  },
};
licenseExample.preview.claims[0].end = licenseExample.text.length;
licenseExample.preview.findings['sample-license'] = reading.attachTimeReading({
  conclusion: licenseChange.after, change_event: licenseChange, externally_verified: true,
  evidence: [
    'February 20, 2025',
    'companies with two or more employees were required to purchase a Commercial license',
    'the Obsidian Commercial license is optional',
  ].map((quote) => ({ url: licenseUrl, title: 'Obsidian 商用规则更新公告', quote, tier: 'official', fetched_at: licenseExample.preview.verify_date })),
}, { claimText: licenseExample.text, assertion: { type: 'hard_fact', ...ASSERTION_TYPES.hard_fact } }, 'confirmed_change', true);

const webSamples = [licenseExample, ...samples.map((sample) => {
  const { title, examples } = previews[sample.name];
  const claims = [];
  const findings = {};
  const saved = examples.map((example) => {
    const start = sample.text.indexOf(example.text);
    return { ...example, start, end: start + example.text.length };
  }).filter((example) => example.start >= 0);
  const selected = extractClaimsGeneric(sample.text).filter((claim) =>
    !saved.some((example) => claim.start < example.end && example.start < claim.end));
  const annotated = [...saved, ...selected].sort((left, right) => left.start - right.start);
  for (const example of annotated) {
    const { start, end } = example;
    const id = 'sample-' + claims.length;
    const evidence = (example.sources || []).map(([url, title, quote]) => (
      { url, title, quote, tier: 'official', fetched_at: checkedOn }
    ));
    const kind = example.kind || 'hard_fact';
    const input = { claimText: example.text, publishedAt: sample.publishedAt, now: checkedAt,
      assertion: { type: kind, ...ASSERTION_TYPES[kind] } };
    const { condition } = example;
    const conclusion = example.conclusion || '已识别这条事实。示例尚未附上足够的官方引文，可以点击「核验整篇」继续查证。';
    const conditions = (example.branches || []).map(([scenario, result, citation]) => ({
      if: scenario, then: result, url: evidence[citation].url, quote: evidence[citation].quote,
    }));
    findings[id] = evidence.length
      ? reading.attachTimeReading({ conclusion, condition, conditions, evidence, externally_verified: true }, input, example.status, true)
      : { ...reading.contextualResult(input), conclusion, evidence };
    claims.push({ id, text: example.text, start, end });
  }
  return { ...sample, title,
    preview: { claims, findings, evidence: {}, verify_date: checkedOn, engine: 'preview', state: 'done' } };
})];

module.exports = { webSamples };
