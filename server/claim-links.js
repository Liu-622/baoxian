'use strict';

// 文章自带链接的采集与匹配。
//
// 为什么要这么做：知乎回答里贴的仓库、文档、论文、发布说明，往往就是这个句子最权威的来源。
// 先去全网搜，反而会绕开作者自己给的线索、甚至搜到同名但不是同一个项目的仓库。
// 这里的职责只有三件：清洗链接、算出每条链接离选句多近、把它作为优先查询入口交出去。
// 没有任何链接时不要编造——返回空数组，让调用方走普通检索。

// 明显不是"证据链接"的站内跳转与社交分享，收进来只会污染查询。
// 只排除站内导航与分享跳转，不排除作者贴到别处的作品链接
const NOISE = /(?:zhida\.zhihu\.com\/search\b|zhihu\.com\/(?:people|topic|org|search|hot|collection)\/|zhihu\.com\/question\/\d+\/answer\/|\/share\b|login|signin|signup|javascript:|mailto:)/i;

function cleanUrl(href, base) {
  try {
    let u = new URL(href, base || undefined);
    if (u.hostname === 'link.zhihu.com' && u.searchParams.has('target')) {
      u = new URL(u.searchParams.get('target'));
    }
    if (!/^https?:$/.test(u.protocol)) return '';
    // 引文只使用公网网页，正文里演示的本机地址不是外部资料。
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (u.username || u.password || !host.includes('.') || /^(?:\d+\.){3}\d+$|^[\[]|\.(?:local|internal|localhost)$/.test(host)) return '';
    u.hash = '';
    // 去掉常见跟踪参数，保留业务参数（文档站常用 ?v=2 之类定位内容）
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'spm', 'share_code', 'utm_psn']
      .forEach((k) => u.searchParams.delete(k));
    return u.href;
  } catch (e) { return ''; }
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

/**
 * 归一化扩展端采集到的原始链接。
 * @param {Array<{href:string,text:string,offset?:number,paragraphText?:string}>} raw
 * @param {string} base 当前页面地址，用于补全相对路径
 */
function normalizeLinks(raw, base) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const url = cleanUrl(item && item.href, base);
    if (!url || NOISE.test(url)) continue;
    const key = url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      url,
      text: String(item.text || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      host: hostOf(url),
      offset: Number.isInteger(item.offset) && item.offset >= 0 ? item.offset : null,
      paragraphText: String(item.paragraphText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    });
  }
  return out;
}

// 2-gram 重叠率，用来粗略判断"这条链接所在段落是不是在讲这句话"
function overlap(a, b) {
  const grams = (s) => {
    const t = String(s || '').replace(/[\s，。；、！？,.!?;:："'「」（）()]/g, '');
    const set = new Set();
    for (let i = 0; i + 2 <= t.length; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const ga = grams(a);
  const gb = grams(b);
  if (!ga.size || !gb.size) return 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return hit / ga.size;
}

/**
 * 取与某句最相关的链接。优先同段落、其次内容重叠高、再次段落距离近。
 * @returns 按相关度排序的链接（截断，避免把整篇链接都塞给模型）
 */
function linksNear(links, claim) {
  if (!Array.isArray(links) || !links.length) return [];
  const target = Number.isInteger(claim.index) ? claim.index : null;
  const text = claim.text || '';
  const scored = links.map((link) => {
    let score = 0;
    if (target !== null && Number.isInteger(link.offset)) {
      const distance = Math.abs(link.offset - target);
      score += distance <= 120 ? 10 : distance <= 350 ? 5 : distance <= 650 ? 2 : 0;
    }
    score += overlap(link.paragraphText, text) * 6;
    score += overlap(link.text, text) * 3;
    // 仓库/文档/论文/发布说明类站点的权重更高，这是提示词里点名优先的类别
    if (/github\.com|gitee\.com|gitlab\.com|arxiv\.org|readthedocs|docs\.|\/docs\/|releases|changelog|blog\./i.test(link.url)) score += 2;
    return { link, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  return scored.slice(0, 3).map((x) => x.link);
}

module.exports = { normalizeLinks, linksNear, cleanUrl, hostOf, overlap, NOISE };
