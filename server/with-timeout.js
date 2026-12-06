// server/with-timeout.js —— 给任意 Promise 加硬超时
// 为什么必须要有：核验链路里每一层都设了超时，但只要有一处漏掉
// （例如某个内置函数内部再发的请求没有 timeout），整个 await 就会永久挂住。
// 一次挂住 = 前端一直转圈、用户的核验请求永远没有响应。
// 这里在最外层兜一道，保证"无论发生什么，这句都会在限定时间内返回结果"。
'use strict';

class TimeoutError extends Error {
  constructor(ms) {
    super('timeout after ' + ms + 'ms');
    this.name = 'TimeoutError';
    this.code = 'TIMEOUT';
  }
}

/**
 * @param {Promise} p        要等待的任务
 * @param {number}  ms       超时毫秒数
 * @param {string}  label    用于日志的标识
 */
function withTimeout(p, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new TimeoutError(ms);
      e.label = label;
      reject(e);
    }, ms);
    if (timer.unref) timer.unref(); // 不阻止进程退出
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

module.exports = { withTimeout, TimeoutError };
