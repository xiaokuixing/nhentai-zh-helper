/**
 * 后台：维护原生右键菜单项
 *  - 菜单文字会跟着当前本子动态变（"搜标题：催眠アプリ"），这就是 IDM 那种效果
 *  - 点击后向页面要关键词，再打开中文站搜索页
 */

const DEFAULT_TPL = 'https://qy0.ru/search/index.php?q={q}&m=&syn=yes&f=_all&s=create_time_DESC';
let tpl = DEFAULT_TPL;

const CONTEXTS = ['page', 'link', 'image', 'selection'];
const CUT = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : (s || ''));

chrome.storage.local.get({ tpl: DEFAULT_TPL }).then((v) => {
  tpl = v.tpl || DEFAULT_TPL;
  // 老用户存的还是 wn001 的地址 → 换成现在的默认模板
  if (tpl.indexOf('wn001.cfd') >= 0) {
    tpl = DEFAULT_TPL;
    chrome.storage.local.set({ tpl });
  }
});

let lastZhId = '';

function buildMenus(title, artist, zh) {
  const titleLabel = title ? '搜标题：' + CUT(title, 34) : '中文站搜标题（日文优先）';
  const artistLabel = artist ? '搜作者：' + CUT(artist, 34) : '中文站搜作者';
  const zhLabel = zh && zh.title ? '站内打开中文版：' + CUT(zh.title, 26) : '';
  lastZhId = (zh && zh.id) ? String(zh.id) : '';

  chrome.contextMenus.removeAll(() => {
    // 站内已经有中文版时，这条排最前面 —— 不用跳出站
    if (zhLabel) {
      chrome.contextMenus.create({
        id: 'nhzh-zh',
        title: zhLabel,
        contexts: CONTEXTS
      });
      chrome.contextMenus.create({
        id: 'nhzh-sep0',
        type: 'separator',
        contexts: CONTEXTS
      });
    }
    chrome.contextMenus.create({
      id: 'nhzh-title',
      title: titleLabel,
      contexts: CONTEXTS
    });
    chrome.contextMenus.create({
      id: 'nhzh-artist',
      title: artistLabel,
      contexts: CONTEXTS
    });
    chrome.contextMenus.create({
      id: 'nhzh-sep',
      type: 'separator',
      contexts: CONTEXTS
    });
  });
}

// service worker 每次唤醒都要重建菜单
buildMenus('', '');

chrome.runtime.onInstalled.addListener(() => buildMenus('', ''));
chrome.runtime.onStartup.addListener(() => buildMenus('', ''));

// 页面把当前本子的关键词推上来 → 菜单文字跟着变
let lastLabel = '';
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'nhzh-titles') return;
  if (!sender.tab || !sender.tab.active) return;

  const title = msg.title || '';
  const artist = msg.artist || '';
  const zh = msg.zh || null;
  const key = title + '|' + artist + '|' + (zh ? zh.id : '');
  if (key === lastLabel) return;      // 避免无限重建菜单
  lastLabel = key;

  buildMenus(title, artist, zh);
});

function flatten(q) {
  return encodeURIComponent(String(q || '').trim());
}

function buildUrl(q) {
  if (!q) return '';
  return tpl.indexOf('{q}') >= 0 ? tpl.replace(/\{q\}/g, flatten(q)) : tpl + flatten(q);
}

function badge(text) {
  try {
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color: '#b42318' });
    setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2500);
  } catch (e) { /* ignore */ }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const menuId = String(info.menuItemId || '');
  if (menuId.indexOf('nhzh-') !== 0) return;
  if (/^nhzh-sep/.test(menuId)) return;

  // 右键在封面上时，链接里就带着本子 id
  const fromLink = info.linkUrl && String(info.linkUrl).match(/\/g\/(\d+)/);
  const fromTab = tab && tab.url && String(tab.url).match(/\/g\/(\d+)/);
  const galleryId = (fromLink && fromLink[1]) || (fromTab && fromTab[1]) || '';

  let resp = null;
  try {
    resp = await chrome.tabs.sendMessage(tab.id, { type: 'nhzh-query', galleryId });
  } catch (e) {
    resp = null;
  }

  // 站内中文版：直接开 nhentai 站内的那本，不跳外站
  if (menuId === 'nhzh-zh') {
    const zid = (resp && resp.zhId) || lastZhId;
    if (!zid) { badge('×'); return; }
    chrome.tabs.create({ url: 'https://nhentai.net/g/' + zid + '/' });
    return;
  }

  if (!resp || !resp.q) {
    badge('×');
    console.warn('[nhzh] 没有拿到关键词，请在本子详情页使用，或确认用户脚本已启用');
    return;
  }

  const q = menuId === 'nhzh-artist' ? (resp.artist || resp.q) : resp.q;
  const url = buildUrl(q);
  if (!url) return;
  chrome.tabs.create({ url });
});
