// server/rank-extra.js —— 同一站点多语言版本的排序修正
// 官方文档站常把同一份内容放在 /zh/、/en/、/ 三个路径下，正文结构一样，
// sitemap 与站内搜索无法区分"中文正文"和"英文正文"。而原句是中文措辞，
// 中文页才逐字对得上（"密钥信息需要到七牛自己的控制台里找到"），
// 英文页即便讲同一件事，摘录也无法与原句对应，判定会被拉回"证据不足"。
'use strict';

const LANG_SEG = /\/(?:zh|en|zh-cn|zh-tw|ja|ko|de|fr|es)(?=\/|$)/;

function pathOf(url) {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch (e) { return ''; }
}

/**
 * 站点自身对"中文版"的偏好加分
 * @returns {number} 0–12
 */
function zhBoost(url) {
  const p = pathOf(url);
  if (!p) return 0;
  if (/^\/zh(?:-cn)?\//.test(p)) return 12;
  if (/^\/zh/.test(p)) return 4;
  return 0;
}

/**
 * 路径"具体度"：末段是具体条目（config、limits、pricing）比目录页更有正文。
 * @returns {number}
 */
function specificityBoost(url) {
  const p = pathOf(url).replace(LANG_SEG, '');
  const segs = p.split('/').filter(Boolean);
  if (!segs.length) return 0;
  const last = segs[segs.length - 1];
  if (last === 'config' || last === 'settings' || last === 'limits' || last === 'pricing') return 8;
  return Math.min(segs.length, 4);
}

module.exports = { zhBoost, specificityBoost };
