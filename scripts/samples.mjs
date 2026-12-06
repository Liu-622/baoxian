// scripts/samples.mjs —— 生成 scripts/samples.json（真实帖子语料，留作回归基线）
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(process.cwd());
const samples = [
  {
    name: 'notion-vs-yinxiangbi',
    publishedAt: '2023-06-18',
    text: [
      '我用 Notion 替代印象笔记已经两年了，说几个最直接的差别。',
      '先说免费额度。Notion 免费版每个文件最多上传 5MB，个人空间里的页面数量不限制，但表文件和图片都会吃空间。印象笔记免费版每月只有 60MB 上传额度。',
      '第二个是数据库。Notion 的数据库本质上是页面加属性表，同一批数据可以用表格、看板、日历、画廊四种视图切换。印象笔记没有这个概念，只有笔记本和标签。',
      '第三是同步速度。Notion 在国内直连经常卡，需要靠加速器才能顺畅使用；印象笔记国内版本同步很稳，这也是我一直留着它的原因。',
      '另外，Notion 的免费版现在支持无限块了。以前免费个人版有 1000 块的限制，超过就不能再加内容，后来官方直接取消了这个限制，现在个人版可以随便写。',
      '不过有两点要注意。一是 Notion 的页面分享给访客时，访客能看到子页面，所以要小心别把没写完的内容放进去，现在分享链接可以单独设置子页面权限。二是它的导出格式是 Markdown 或 HTML，导出以后数据库的视图关系会丢。',
      '价格上，Notion Plus 版是每人每月 10 美元，年付的话是 8 美元。',
      '总的来说，如果你需要把知识库、任务、笔记放在一起管，Notion 更合适；如果你只是想要一个能快速记东西的地方，印象笔记的体验更轻。',
    ].join('\n\n'),
  },
  {
    name: 'figma-free-plan',
    publishedAt: '2022-11-05',
    text: [
      '很多新手问 Figma 免费版够不够用，我用自己的账号试了一下。',
      'Figma 免费版对一个草稿文件里的最多 3 个协作文件有限制，也就是说你只能在同一个团队里建 3 个文件，第 4 个会提示升级。版本历史只保留 30 天。',
      'Figma 的组件库在免费版里是可以用的，但你没法把共享组件库发布给整个团队用。',
      '它现在支持在浏览器里直接打开，不用装客户端；Windows 和 Mac 都有桌面版，Linux 只能用网页版。',
      '导出的话，Figma 可以导出 PNG、JPG、SVG、PDF，还能导出 1x、2x、3x 的多倍图，切图比以前用 Sketch 加插件快很多。',
      'Figma 被 Adobe 收购了，据说以后会跟 Adobe 的软件打通，买 Adobe 全家桶的用户可能能用上 Figma。',
    ].join('\n\n'),
  },
  {
    name: 'excel-vlookup',
    publishedAt: '2021-03-12',
    text: [
      'VLOOKUP 是 Excel 里最常用的查找函数，很多人第一次学它都觉得难，其实就四个参数。',
      '第一个参数是要找的值，第二个参数是查找区域，第三个参数是返回第几列，第四个参数是精确匹配还是近似匹配。',
      '这里必须注意：第四个参数填 0 或 FALSE 才是精确匹配，不填的话默认是 TRUE，也就是近似匹配，结果经常是错的。',
      'VLOOKUP 只能从左往右查，被查找的值必须在区域的第一列，否则会返回 #N/A。这一点是它和 INDEX+MATCH 最大的区别。',
      '如果你的 Excel 是 2019 版本或者 Microsoft 365 订阅版，可以直接用 XLOOKUP，它不需要指定列号，也不用管左右顺序。',
      '还有一种情况：数据量超过几万行的时候 VLOOKUP 会明显变慢，建议把查找区域改成整列引用会更慢，应该用绝对引用锁定具体范围。',
    ].join('\n\n'),
  },
];
fs.writeFileSync(path.join(ROOT, 'scripts/samples.json'), JSON.stringify(samples, null, 1));
console.log('wrote scripts/samples.json', samples.length);
