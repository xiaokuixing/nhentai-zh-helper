/**
 * 内容脚本：
 *  1) 把用户脚本注入页面（页面主世界），复用它已算好的关键词逻辑
 *  2) 在「扩展后台」和「页面脚本」之间做消息中转
 */

(function () {
  'use strict';

  /* ---- 1) 注入用户脚本 ---- */
  try {
    const s = document.createElement('script');
    s.src = chrome.runtime.getURL('nhzh.user.js');
    s.async = false;
    s.onload = () => s.remove();
    s.onerror = () => s.remove();
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    console.warn('[nhzh] 注入脚本失败', e);
  }

  /* ---- 2) 消息中转 ---- */
  let seq = 0;
  const pending = new Map();

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.__nhzhRes !== true) return;
    const cb = pending.get(d.id);
    if (cb) {
      pending.delete(d.id);
      cb(d);
    }
  });

  function askPage(galleryId) {
    return new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      window.postMessage({ __nhzhReq: true, id, galleryId: galleryId || '' }, '*');
      // 页面侧要顺带查一次「站内有没有中文版」，给足时间
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          resolve(null);
        }
      }, 9000);
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'nhzh-query') return;
    askPage(msg.galleryId).then((r) => sendResponse(r || null));
    return true;     // 异步回复
  });

  /* ---- 3) 页面就绪后，把关键词报给后台，用来动态改菜单文字 ---- */
  let lastSent = '';

  function report() {
    const gid = (location.pathname.match(/^\/g\/(\d+)/) || [])[1];
    if (!gid) return;
    askPage(gid).then((r) => {
      if (!r || !r.q) return;
      const zh = r.zhId ? { id: r.zhId, title: r.zhTitle || '' } : null;
      const key = r.q + '|' + (r.artist || '') + '|' + (zh ? zh.id : '');
      if (key === lastSent) return;
      lastSent = key;
      try {
        chrome.runtime.sendMessage({
          type: 'nhzh-titles',
          title: r.q,
          artist: r.artist || '',
          zh
        });
      } catch (e) { /* 扩展被重载时会抛错，忽略 */ }
    });
  }

  // 查「站内中文版」要发两个请求，第一次报完可能还没结果 → 稍后再报一次
  function scheduleReports() {
    setTimeout(report, 700);
    setTimeout(report, 4200);
  }

  if (document.readyState === 'complete') scheduleReports();
  else window.addEventListener('load', scheduleReports);

  // nhentai 是整页跳转，不用管 SPA 变化
})();
