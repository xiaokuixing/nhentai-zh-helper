// ==UserScript==
// @name         nhentai 中文版快查
// @namespace    wb.tools.nhzh
// @version      5.2.3
// @description  先用 nhentai v2 接口在站内找中文版（页数比对），找不到再去中文站；日文标题优先、无日文标题自动翻译；桌面原生右键菜单 / 安卓长按菜单
// @match        https://nhentai.net/*
// @match        https://qy0.ru/*
// @updateURL    https://raw.githubusercontent.com/xiaokuixing/nhentai-zh-helper/main/nhentai-zh-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/xiaokuixing/nhentai-zh-helper/main/nhentai-zh-helper.user.js
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @connect      translate.googleapis.com
// @connect      api.mymemory.translated.net
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  if (window.__nhzhLoaded) return;
  window.__nhzhLoaded = true;

  /* ================================================================== *
   * 0. 配置
   * ================================================================== */
  const CFG_KEY = 'nhzh.cfg.v1';

  const store = {
    get() {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(CFG_KEY, null);
          if (typeof v === 'string') return JSON.parse(v) || {};
          if (v && typeof v === 'object') return v;
          return {};
        }
        const raw = localStorage.getItem(CFG_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (e) { return {}; }
    },
    set(v) {
      try {
        if (typeof GM_setValue === 'function') GM_setValue(CFG_KEY, v);
        else localStorage.setItem(CFG_KEY, JSON.stringify(v));
      } catch (e) { /* ignore */ }
    }
  };

  const DEF = {
    tpl: 'https://qy0.ru/search/index.php?q={q}&m=&syn=yes&f=_all&s=create_time_DESC',
    showOnCards: true,      // 列表页封面上的「中」按钮
    autoTrans: true,        // 没有日文标题时自动翻译成日文
    autoPickText: '今年',   // 中文站搜索页上要自动点的排序项，留空则关闭
    autoPickHosts: ['qy0.ru'],
    longPress: true,        // 触屏长按图片/封面唤出搜索菜单（桌面右键不受影响）
    keepAuthor: true        // 洗标题时保留开头的 [社团 (作者)] 前缀，只删漫展号/汉化组
  };

  const cfg = Object.assign({}, DEF, store.get());

  // 老用户的模板还指着 wn001 → 换成新的默认模板（中文站已经换成 qy0）
  if (cfg.tpl && cfg.tpl.indexOf('wn001.cfd') >= 0) cfg.tpl = DEF.tpl;

  const saveCfg = () => store.set(cfg);

  const IS_NHENTAI = /(^|\.)nhentai\.net$/.test(location.hostname);
  const DEF_TPL = DEF.tpl;

  /* ================================================================== *
   * 1. 基础工具
   * ================================================================== */
  const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  function searchUrl(q) {
    if (!cfg.tpl || !q) return '';
    q = clean(q);
    const now = new Date();
    const tpl = String(cfg.tpl)
      .replace(/\{year\}/g, String(now.getFullYear()))
      .replace(/\{month\}/g, String(now.getMonth() + 1))
      .replace(/\{day\}/g, String(now.getDate()));
    return tpl.includes('{q}')
      ? tpl.replace(/\{q\}/g, encodeURIComponent(q))
      : tpl + encodeURIComponent(q);
  }

  function openTab(url) {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  let jumpTimer = null;
  function showJump(url) {
    let el = document.getElementById('nhzh-jump');
    if (el) el.remove();
    el = document.createElement('a');
    el.id = 'nhzh-jump';
    el.href = url;
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    el.textContent = '点这里打开搜索结果';
    document.body.appendChild(el);
    clearTimeout(jumpTimer);
    jumpTimer = setTimeout(() => { if (el.parentNode) el.remove(); }, 12000);
  }

  function search(q) {
    const url = searchUrl(q);
    if (!url) { toast('先去 ⚙ 里填搜索地址模板'); return ''; }
    openTab(url);
    return url;
  }

  function copyText(t) {
    try {
      if (typeof GM_setClipboard === 'function') { GM_setClipboard(t); return true; }
    } catch (e) { /* fallthrough */ }
    try { navigator.clipboard.writeText(t); return true; } catch (e) { return false; }
  }

  let toastTimer = null;
  function toast(msg) {
    let el = document.getElementById('nhzh-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'nhzh-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.opacity = '0'; }, 2200);
  }

  /**
   * 取文本。
   *   首选 GM_xmlhttpRequest（不受 CORS 限制）
   *   但它失败时必须回退 fetch —— 手机版 Tampermonkey / Userscripts 之类的
   *   环境里，GM 函数存在却不一定真的放行跨域，直接 reject 会让翻译永远失败。
   */
  function getText(url, ms) {
    const timeout = ms || 9000;

    const viaFetch = () => new Promise((resolve, reject) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeout);
      fetch(url, { signal: ctrl.signal })
        .then(r => (r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))))
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });

    if (typeof GM_xmlhttpRequest !== 'function') return viaFetch();

    const viaGM = () => new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout,
        onload: (r) => (r.status >= 200 && r.status < 300
          ? resolve(r.responseText)
          : reject(new Error('HTTP ' + r.status))),
        onerror: () => reject(new Error('network')),
        ontimeout: () => reject(new Error('timeout'))
      });
    });

    try {
      return viaGM().catch(viaFetch);
    } catch (e) {
      return viaFetch();
    }
  }

  /* ================================================================== *
   * 2. 取数据：接口优先，DOM 强兜底
   * ================================================================== */
  const metaCache = new Map();
  let rateLimited = false;

  async function fetchJson(url, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms || 6000);
    try {
      const r = await fetch(url, {
        credentials: 'same-origin',
        signal: ctrl.signal,
        headers: { Accept: 'application/json' }
      });
      if (r.status === 429) {
        if (!rateLimited) { rateLimited = true; toast('站点限流了，稍等一会儿再点'); }
        return null;
      }
      if (!r.ok) return null;
      return await r.json();
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 统一两种响应形状：
   *   详情 /api/v2/galleries/{id}  →  { id, title:{english,japanese,pretty}, tags:[...], num_pages }
   *   列表项 GalleryListItem       →  { id, english_title, japanese_title, num_pages, tag_ids }
   * 列表项没有 tags 实体，只有 tag_ids，用 /api/v2/tags/ids 批量换。
   */
  function normalizeGallery(g) {
    if (!g || typeof g !== 'object') return null;
    const t = g.title || {};
    const title = {
      japanese: clean(t.japanese || g.japanese_title || ''),
      english: clean(t.english || g.english_title || ''),
      pretty: clean(t.pretty || '')
    };
    if (!title.pretty) title.pretty = title.english;

    return {
      id: g.id,
      media_id: g.media_id || '',
      title,
      tags: Array.isArray(g.tags) ? g.tags : [],
      tag_ids: Array.isArray(g.tag_ids) ? g.tag_ids : [],
      num_pages: Number(g.num_pages) || 0,
      scanlator: clean(g.scanlator || ''),
      upload_date: Number(g.upload_date) || 0
    };
  }

  async function fetchMeta(id) {
    if (!id) return Promise.resolve(null);
    if (metaCache.has(id)) return metaCache.get(id);

    const job = (async () => {
      // v2 优先（字段更全、有 num_pages/scanlator），挂了再退回 v1
      let raw = await fetchJson('/api/v2/galleries/' + id, 6500);
      if (!raw) raw = await fetchJson('/api/gallery/' + id, 6500);
      return normalizeGallery(raw);
    })().catch(() => null);

    metaCache.set(id, job);
    return job;
  }

  /* ---- 2.2 站内搜索（v2 /search，支持 language: 过滤器） ---- */
  async function searchNhentai(query, page) {
    const url = '/api/v2/search?query=' + encodeURIComponent(query) + '&sort=date&page=' + (page || 1);
    const j = await fetchJson(url, 7000);
    if (!j || !Array.isArray(j.result)) return [];
    return j.result.map(normalizeGallery).filter(Boolean);
  }

  /* ---- 2.3 站内查中文版：标题相似度 + 页数比对 ---- */
  const PUNCT_RE = /[\s\-_~!@#$%^&*()+=|\\/:;"'<>,.?\[\]{}·・、，。：；！？（）【】《》「」『』…—–]/g;
  const normForMatch = (s) => clean(s).toLowerCase().replace(PUNCT_RE, '');

  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    if (a.indexOf(b) >= 0 || b.indexOf(a) >= 0) return 0.8;
    const g = new Map();
    for (let i = 0; i < a.length - 1; i++) {
      const k = a.slice(i, i + 2);
      g.set(k, (g.get(k) || 0) + 1);
    }
    let hit = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const k = b.slice(i, i + 2);
      const c = g.get(k) || 0;
      if (c > 0) { hit++; g.set(k, c - 1); }
    }
    return (2 * hit) / ((a.length - 1) + (b.length - 1));
  }

  const titlePair = (g) => {
    const src = (g && g.title) || {};
    return {
      japanese: clean(src.japanese || (g && g.japanese_title) || ''),
      english: clean(src.english || (g && g.english_title) || '')
    };
  };

  function titleSim(x, y) {
    const a = titlePair(x), b = titlePair(y);
    return Math.max(
      dice(normForMatch(a.japanese), normForMatch(b.japanese)),
      dice(normForMatch(a.english), normForMatch(b.english))
    );
  }

  // 同一本子换个语言，标题会翻译，但页数几乎一定相同 → 页数是强特征
  function scoreHit(item, meta) {
    if (String(item.id) === String(meta.id)) return 999;
    const sim = titleSim(item, meta);
    const samePages = !!meta.num_pages && item.num_pages === meta.num_pages;
    const nearPages = !!meta.num_pages && Math.abs(item.num_pages - meta.num_pages) <= 1;

    // 标题很像 → 直接信；标题不太像 → 必须页数完全一致才算候选
    if (sim < 0.5 && !(samePages && sim >= 0.2)) return 0;

    return Math.round(sim * 50) + (samePages ? 45 : nearPages ? 8 : 0);
  }

  function zhQueries(meta) {
    const ja = cleanTitle(meta.title.japanese);
    const en = cleanTitle(meta.title.english);
    const artist = artistFromTags(meta.tags, meta.title)[0] || '';
    const out = [];
    const push = (q) => { if (q && out.indexOf(q) < 0) out.push(q); };

    if (ja && CJK.test(ja)) {
      push('language:chinese "' + ja + '"');
      push('language:chinese ' + ja);      // 引号短语没命中时，退回分词匹配
    }
    if (artist) push('language:chinese artist:"' + artist + '"');
    if (!out.length && en) push('language:chinese "' + en + '"');
    return out;
  }

  const zhCache = new Map();

  async function findLocalChinese(meta) {
    if (!meta || !meta.id) return { status: 'none', hits: [], queries: [] };
    const key = String(meta.id);
    if (zhCache.has(key)) return zhCache.get(key);

    const job = (async () => {
      const queries = zhQueries(meta);
      const hits = [];
      const seen = new Set();

      for (const q of queries) {
        const list = await searchNhentai(q);
        for (const it of list) {
          if (seen.has(it.id) || String(it.id) === String(meta.id)) continue;
          seen.add(it.id);
          const sc = scoreHit(it, meta);
          if (sc > 0) hits.push({ item: it, score: sc });
        }
        if (hits.length) break;      // 第一批就命中了，省一次请求
      }

      hits.sort((a, b) => b.score - a.score);
      return { status: hits.length ? 'found' : 'none', hits: hits.slice(0, 5), queries };
    })().catch(() => ({ status: 'none', hits: [], queries: [] }));

    zhCache.set(key, job);
    return job;
  }

  // 从页面上抠标题：接口挂了、或者浏览器已把页面翻译过，都靠它
  function domTitles() {
    const cands = [];
    const push = (s) => {
      s = clean(s);
      if (s && cands.indexOf(s) < 0) cands.push(s);
    };

    document.querySelectorAll('#info h1, #info h2, #info .title, .gallery_right h1, .gallery_right h2').forEach((n) => {
      const p = n.querySelector('.pretty');
      push(p ? p.textContent : n.textContent);
    });

    if (!cands.length) push(clean(document.title).replace(/\s*[|\-–/]\s*nhentai.*$/i, ''));

    const jp = cands.find(t => CJK.test(t)) || '';
    const other = cands.find(t => t !== jp) || '';
    return { japanese: jp, pretty: other, english: other };
  }

  // 列表页封面上只有一段标题（通常是英文/罗马音）
  function cardTitles(card) {
    if (!card) return { japanese: '', pretty: '', english: '' };
    const cap = card.querySelector('.caption');
    const t = clean(cap ? cap.textContent : '');
    return { japanese: CJK.test(t) ? t : '', pretty: t, english: t };
  }

  function domTags() {
    const out = [];
    document.querySelectorAll('#tags a[href]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      const nameEl = a.querySelector('.name');
      const name = clean(nameEl ? nameEl.textContent : a.textContent);
      if (!name) return;
      let type = 'tag';
      if (href.indexOf('/artist/') >= 0) type = 'artist';
      else if (href.indexOf('/group/') >= 0) type = 'group';
      else if (href.indexOf('/language/') >= 0) type = 'language';
      else if (href.indexOf('/parody/') >= 0) type = 'parody';
      else if (href.indexOf('/character/') >= 0) type = 'character';
      else if (href.indexOf('/category/') >= 0) type = 'category';
      out.push({ type, name, url: href });
    });
    return out;
  }

  function titlesOf(meta, card) {
    const t = (meta && meta.title) || {};
    const out = {
      japanese: clean(t.japanese),
      pretty: clean(t.pretty),
      english: clean(t.english)
    };

    if (!out.japanese || !out.pretty) {
      const dom = card ? cardTitles(card) : domTitles();
      if (!out.japanese) out.japanese = dom.japanese;
      if (!out.pretty) out.pretty = dom.pretty;
      if (!out.english) out.english = dom.english;
    }
    return out;
  }

  function tagsOf(meta) {
    const api = (meta && meta.tags) || [];
    return api.length ? api : domTags();
  }

  function isChinese(meta) {
    const langs = tagsOf(meta).filter(t => t.type === 'language').map(t => t.name);
    if (langs.indexOf('chinese') >= 0) return true;
    return !!document.querySelector('#tags a[href*="/language/chinese"]');
  }

  /* ================================================================== *
   * 3. 标题清洗 + 搜索词选择
   * ================================================================== */
  const NOISE = [
    'english', 'chinese', 'japanese', 'translated', 'translation', 'rewrite',
    'uncensored', 'decensored', 'censored', 'digital', 'colorized', 'full color', 'color',
    'sample', 'preview',
    '中国翻訳', '中国翻译', '中国汉化', '漢化', '汉化', '中文版', '中文', '繁體版', '繁体版', '繁體', '繁体', '简体',
    '翻譯', '翻译', '翻訳', '機翻', '机翻',
    '無修正', '无修正', '修正版', '無修', '无修', 'モザイク修正',
    'カラー', 'モノクロ', '白抜き', '修正あり',
    'DL版', '同人誌', '同人志', '単行本', '单行本', '雑誌', '杂志', '再録', '再录'
  ].sort((a, b) => b.length - a.length);

  const NOISE_LOWER = NOISE.map(s => s.toLowerCase());
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 组里只要出现这些词，整组就是元信息（翻译组 / 修正 / 版本 / 语言），整组删掉。
  // 这样「[カラー化]」「[不咕鸟汉化组]」「[非秋鱼个人机翻汉化]」这种列不全的也能清掉。
  const GROUP_NOISE = [
    '翻訳', '翻译', '翻譯', '漢化', '汉化', '機翻', '机翻',
    'english', 'chinese', 'japanese', 'translated', 'translation', 'rewrite',
    'uncensored', 'decensored', 'censored', 'digital', 'color', 'カラー', 'モノクロ',
    '無修正', '无修正', '修正', 'モザイク', '白抜き',
    '中文', '簡體', '简体', '繁體', '繁体', '简中', '繁中',
    'dl版', '同人誌', '同人志', '単行本', '单行本', '雑誌', '杂志', '再録', '再录', '総集編',
    'sample', 'preview', '試し読み', '試閱', '试阅', 'scan', 'scanlation'
  ];
  const GROUP_NOISE_LOWER = GROUP_NOISE.map(s => s.toLowerCase());

  function groupNoise(inner) {
    const s = String(inner).toLowerCase();
    return GROUP_NOISE_LOWER.some(w => s.indexOf(w) >= 0);
  }

  // 这些不算元信息，别删：前編 / 第3話 / (1) / Vol.2
  const KEEP_TRAIL_RE = /^(前編|後編|前编|后编|上|中|下|上巻|下巻|上卷|下卷|完|完結|完结|第\s*\d+\s*[話话巻卷集]?|\d+|[vV]ol\.?\s*\d+|[pP]art\s*\d+)$/;

  function onlyNoise(inner) {
    let s = String(inner).toLowerCase()
      .replace(/[\s\-_·・|/、,，.。:：()（）[\]【】]+/g, ' ')
      .trim();
    if (!s) return true;
    for (const w of NOISE_LOWER) s = s.split(w).join(' ');
    return s.replace(/\s+/g, '').length === 0;
  }

  // 漫展号：带着它去中文站搜经常搜不出来（对方按作品名建索引），删掉就能搜到。
  //   C99 / C104 / c104（Comic Market）、COMITIA150、コミティア、例大祭
  const EVENT_ANY_RE = /(?:^|[^A-Za-z])(?:[Cc]\d{2,3}(?!\d)|[Cc][Oo][Mm][Ii][Tt][Ii][Aa]\s*\d{0,3}|コミティア\s*\d{0,3}|例大祭\s*\d{0,2})/;

  const TAIL_RE = new RegExp('\\s*[-–—·|]?\\s*(?:' + NOISE.map(escRe).join('|') + ')\\s*$', 'i');

  /**
   * 前缀括号组要不要留：只有纯噪音 / 汉化组 / 漫展号才丢，其余原样保留。
   *   [サークル (作者)] → 原样保留（作者和社团都不动）
   *   (作者名)          → 原样保留
   *   [DL版]/[中国翻訳]/[カラー化]/[C104] → 丢掉
   */
  function dropPrefixGroup(inner) {
    const t = clean(inner);
    if (!t) return true;
    if (onlyNoise(t) || groupNoise(t) || EVENT_ANY_RE.test(t)) return true;
    if (cfg.keepAuthor === false) return !KEEP_TRAIL_RE.test(t);
    return false;
  }

  function cleanTitle(raw) {
    const original = clean(raw);
    if (!original) return '';
    let s = original;

    // ① 开头的前缀组：[社团] 【社团 (作者)】 (CXX) （汉化组）……
    //    前缀里只删漫展号 / 汉化组 / 版本标注，作者和社团名原样保留（连括号都不动）
    let head = '';
    const addHead = (t) => { t = clean(t); if (t) head = head ? head + ' ' + t : t; };

    for (let i = 0; i < 8; i++) {
      // 方括号前缀内部允许再带圆括号，所以只排除 [ 【
      const sq = s.match(/^\s*[\[【]\s*([^\[【]{0,80}?)\s*[\]】]/);
      if (sq) {
        if (!dropPrefixGroup(sq[1])) addHead(sq[0]);
        s = s.slice(sq[0].length);
        continue;
      }

      // 裸的漫展号前缀：C104 作品名 / 例大祭 作品名
      const bare = s.match(/^\s*(?:[Cc]\d{2,3}(?!\d)|[Cc][Oo][Mm][Ii][Tt][Ii][Aa]\s*\d{0,3}|コミティア\s*\d{0,3}|例大祭\s*\d{0,2})(?=[\s\-–—·_|:：])/);
      if (bare) {
        s = s.slice(bare[0].length).replace(/^[\s\-–—·_|:：]+/, '');
        continue;
      }

      const rd = s.match(/^\s*[(（]\s*([^()（）]{0,80}?)\s*[)）]/);
      if (!rd) break;
      if (!dropPrefixGroup(rd[1])) addHead(rd[0]);
      s = s.slice(rd[0].length);
    }

    // ② 括号组：纯噪音 / 含元信息关键词 / 漫展号 → 整组删掉（不限位置）
    for (let i = 0; i < 8; i++) {
      const next = s.replace(
        /([\[【(（])([^\]】)）]*)([\]】)）])/g,
        (m, open, inner) => ((onlyNoise(inner) || groupNoise(inner) || EVENT_ANY_RE.test(inner)) ? ' ' : m)
      );
      if (next === s) break;
      s = next;
    }

    // ③ 结尾残留的 [xxx] / 【xxx】：基本都是翻译组/版本标注，除非是「前編」「第3話」这类
    for (let i = 0; i < 3; i++) {
      const m = s.match(/\s*[\[【]([^\]】]{0,50})[\]】]\s*$/);
      if (!m) break;
      if (KEEP_TRAIL_RE.test(clean(m[1]))) break;
      const next = s.slice(0, m.index);
      if (clean(next).length < 2) break;      // 别把标题删光
      s = next;
    }

    // ④ 结尾裸露的噪音词（不在括号里）
    for (let i = 0; i < 4; i++) {
      const next = s.replace(TAIL_RE, '');
      if (next === s) break;
      s = next;
    }

    // ⑤ 结尾裸露的漫展号：作品名 C104 / 作品名C104
    s = s.replace(/\s*[-–—·_|]?\s*[Cc]\d{2,3}(?!\d)\s*$/, '');

    // 保留的前缀拼回去（前缀不参与上面的噪音清洗）
    if (head) s = s ? head + ' ' + s : head;

    s = clean(s)
      .replace(/\(\s*\)|（\s*）|\[\s*\]|【\s*】/g, ' ')
      .replace(/^[\s\-–—·|:：,，、]+/, '')
      .replace(/[\s\-–—·|:：,，、]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();

    return s.length >= 2 ? s : original;
  }

  const PREFIX_RE = /^\s*[[【(（]\s*([^\]】]{1,60})\s*[\]】)）]/;

  function artistFromJapaneseTitle(jp) {
    const m = clean(jp).match(PREFIX_RE);
    if (!m) return '';
    const inner = clean(m[1]);
    const p = inner.match(/[(（]\s*([^)）]{1,40})\s*[)）]/);
    if (p && CJK.test(p[1])) return clean(p[1]);
    const withoutParen = clean(inner.replace(/[(（][^)）]*[)）]/g, ''));
    return CJK.test(withoutParen) ? withoutParen : '';
  }

  function artistFromTags(tags, titles) {
    const list = tags || [];
    const artists = list.filter(t => t.type === 'artist').map(t => clean(t.name)).filter(Boolean);
    if (artists.length) return artists;
    const groups = list.filter(t => t.type === 'group').map(t => clean(t.name)).filter(Boolean);
    if (groups.length) return groups;

    for (const src of [titles.japanese, titles.pretty, titles.english]) {
      const m = clean(src).match(PREFIX_RE);
      if (m) {
        const inner = clean(m[1]).replace(/[(（][^)）]*[)）]/g, '');
        if (inner && !CJK.test(inner)) return [inner];
      }
    }
    return [];
  }

  function pickQuery(meta, titles) {
    const rawJp = titles.japanese;
    const rawPretty = titles.pretty;
    const rawEn = titles.english;

    const jp = cleanTitle(rawJp);
    const pretty = cleanTitle(rawPretty);
    const en = cleanTitle(rawEn);
    const artist = artistFromJapaneseTitle(rawJp) || (artistFromTags(tagsOf(meta), titles)[0] || '');

    const jpIsJapanese = !!jp && CJK.test(jp);

    let q = '', raw = '', kind = 'title', why = '';
    if (jpIsJapanese) {
      q = jp; raw = rawJp;
    } else if (jp) {
      // 标题是英文/罗马音 → 保留它作为待翻译原文，作者名退到备用按钮
      q = jp; raw = rawJp;
      why = '本页没有日文原文标题，会先翻成日文再搜';
    } else if (pretty) {
      q = pretty; raw = rawPretty;
      why = '本页没有日文原文标题，会先翻成日文再搜';
    } else if (en) {
      q = en; raw = rawEn;
      why = '本页没有日文原文标题，会先翻成日文再搜';
    } else if (artist) {
      q = artist; raw = ''; kind = 'artist';
      why = '没取到标题，只能用作者名';
    }

    const alts = [];
    const addAlt = (label, v, vRaw) => {
      if (!v || v === q) return;
      if (alts.some(a => a.q.toLowerCase() === v.toLowerCase())) return;
      alts.push({ label, q: v, raw: vRaw });
    };
    addAlt('搜罗马音', pretty, rawPretty);
    addAlt('搜英文名', en, rawEn);
    addAlt('搜作者', artist, '');

    return {
      kind, q, raw, alts, artist, why,
      isJp: kind === 'title' && jpIsJapanese,
      label: kind === 'artist' ? '搜作者：' + truncate(q, 16) : '搜标题：' + truncate(q, 16)
    };
  }

  /* ================================================================== *
   * 4. 翻译成日文（英文 / 罗马音标题 → 日文）
   * ================================================================== */
  const transCache = new Map();
  let transState = { id: null, ja: '', loading: false };
  const transTried = new Set();

  async function translateToJa(text) {
    text = clean(text);
    if (!text) return '';
    if (transCache.has(text)) return transCache.get(text);
    if (CJK.test(text)) return text;      // 本来就是日文（或页面已被浏览器翻译过）

    const q = encodeURIComponent(text);
    const engines = [
      [
        'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ja&dt=t&q=' + q,
        (t) => {
          const d = JSON.parse(t);
          if (!Array.isArray(d) || !Array.isArray(d[0])) return '';
          return d[0].map(x => (x && x[0]) || '').join('');
        }
      ],
      [
        'https://api.mymemory.translated.net/get?q=' + q + '&langpair=en|ja',
        (t) => {
          const d = JSON.parse(t);
          return (d && d.responseData && d.responseData.translatedText) || '';
        }
      ]
    ];

    for (const [url, parse] of engines) {
      try {
        const raw = await getText(url, 9000);
        const out = clean(parse(raw));
        if (out && CJK.test(out)) {
          transCache.set(text, out);
          return out;
        }
      } catch (e) { /* 换下一个引擎 */ }
    }
    return '';
  }

  async function doTranslate(src) {
    if (!src || transState.loading) return '';
    transState = { id: GALLERY_ID, ja: '', loading: true };
    const bar0 = document.getElementById('nhzh-bar');
    if (bar0) { bar0.dataset.filled = ''; renderBar(bar0); }
    toast('正在把标题翻成日文…');

    const ja = await translateToJa(src);

    if (!ja) {
      transState = { id: GALLERY_ID, ja: '', loading: false };
      const bar = document.getElementById('nhzh-bar');
      if (bar) { bar.dataset.filled = ''; renderBar(bar); }
      toast('翻译失败（网络或接口限制），先用原标题搜');
      return '';
    }

    transState = { id: GALLERY_ID, ja, loading: false };
    const bar = document.getElementById('nhzh-bar');
    if (bar) { bar.dataset.filled = ''; renderBar(bar); }
    toast('已译成日文：' + truncate(ja, 34));
    return ja;
  }

  /* ================================================================== *
   * 5. 样式
   * ================================================================== */
  const CSS = `
  #nhzh-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483647;
    max-width:86vw;background:rgba(30,30,30,.92);color:#fff;font:13px/1.5 system-ui,sans-serif;
    padding:8px 14px;border-radius:6px;pointer-events:none;transition:opacity .2s;opacity:0;
    text-align:center;word-break:break-all}
  #nhzh-jump{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483646;
    background:#e07b00;color:#fff!important;font:600 14px/1 system-ui,sans-serif;padding:13px 20px;
    border-radius:26px;text-decoration:none;box-shadow:0 4px 18px rgba(0,0,0,.28)}

  .nhzh-bar{display:block;width:100%;box-sizing:border-box;margin:0 0 12px;padding:8px 10px;
    border:1px solid #e3e3e3;border-radius:6px;background:#fafafa;
    font:13px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#333;position:relative;z-index:5}
  .nhzh-head{display:flex;align-items:center;gap:8px;margin-bottom:7px}
  .nhzh-logo{font-weight:600;font-size:13px;color:#333}
  .nhzh-status{font-size:11px;padding:1px 7px;border-radius:10px;background:#eee;color:#777;white-space:nowrap}
  .nhzh-status.zh{background:#e6f6ea;color:#1a7f37}
  .nhzh-status.no{background:#fdecec;color:#b42318}
  .nhzh-gear{margin-left:auto;border:none;background:none;cursor:pointer;font-size:14px;
    line-height:1;opacity:.45;padding:2px 3px;color:#333}
  .nhzh-gear:hover{opacity:1}
  .nhzh-body{display:flex;flex-wrap:wrap;gap:6px;min-height:22px}
  .nhzh-btn{border:1px solid #d5d5d5;background:#fff;border-radius:4px;padding:3px 8px;font-size:12px;
    line-height:1.5;cursor:pointer;color:#333;max-width:100%;overflow:hidden;text-overflow:ellipsis;
    white-space:nowrap;font-family:inherit;transition:background .12s,border-color .12s;
    -webkit-tap-highlight-color:transparent;touch-action:manipulation}
  .nhzh-btn:hover{border-color:#9a9a9a;background:#f0f0f0}
  .nhzh-btn.primary{border-color:#e6a25c;background:#fff8f0;color:#a4560a;font-weight:600}
  .nhzh-btn.primary:hover{background:#ffeed9}
  .nhzh-settings{margin-top:9px;padding-top:9px;border-top:1px dashed #e3e3e3;
    display:flex;flex-direction:column;gap:6px}
  .nhzh-settings[hidden]{display:none}
  .nhzh-settings label{font-size:12px;color:#555;display:flex;flex-direction:column;gap:4px}
  .nhzh-settings input{width:100%;box-sizing:border-box;padding:5px 7px;border:1px solid #ccc;
    border-radius:4px;font:12px/1.4 ui-monospace,Consolas,monospace;color:#222;background:#fff}
  .nhzh-hint{font-size:11px;line-height:1.6;color:#8a8a8a}
  .nhzh-settings label.nhzh-check{flex-direction:row;align-items:center;gap:8px;
    font-size:12px;color:#444;padding:4px 0;line-height:1.4}
  .nhzh-settings label.nhzh-check input{flex:0 0 auto;width:18px;height:18px;margin:0;padding:0;
    accent-color:#e07b00}
  .nhzh-hint code{background:#eee;border-radius:3px;padding:0 3px;font-size:11px}
  .nhzh-note{flex:1 0 100%;font-size:11px;line-height:1.5;color:#9a9a9a;margin:-2px 0 2px}
  .nhzh-row{display:flex;gap:6px;align-items:center}

  .gallery{position:relative!important}
  .nhzh-mini{position:absolute!important;top:5px;right:5px;z-index:20;
    display:inline-flex!important;align-items:center;justify-content:center;
    min-width:22px;height:20px;padding:0 5px;margin:0;border:1px solid rgba(255,255,255,.4);
    border-radius:4px;background:rgba(0,0,0,.62);color:#fff!important;
    font:600 11px/1 system-ui,sans-serif;text-decoration:none;cursor:pointer;
    opacity:1;visibility:visible;pointer-events:auto;transition:background .12s,transform .12s;
    -webkit-tap-highlight-color:transparent;touch-action:manipulation}
  .nhzh-mini:hover{background:rgba(200,55,0,.95);transform:scale(1.08)}
  .nhzh-mini.busy{background:rgba(0,0,0,.35);pointer-events:none}

  /* ---- 长按菜单 ---- */
  #nhzh-mask{position:fixed;inset:0;z-index:2147483640;background:transparent;
    -webkit-tap-highlight-color:transparent}
  #nhzh-menu{position:fixed;z-index:2147483641;min-width:190px;max-width:82vw;
    box-sizing:border-box;padding:6px;border-radius:12px;background:#1f1f1f;color:#fff;
    box-shadow:0 10px 36px rgba(0,0,0,.5);font:14px/1.4 system-ui,-apple-system,sans-serif;
    -webkit-touch-callout:none;user-select:none;animation:nhzh-pop .13s ease-out}
  @keyframes nhzh-pop{from{opacity:0;transform:scale(.93)}to{opacity:1;transform:scale(1)}}
  .nhzh-menu-tip{padding:5px 12px 8px;font-size:12px;line-height:1.4;color:#9d9d9d;
    max-width:66vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .nhzh-mi{display:block;width:100%;box-sizing:border-box;min-height:44px;padding:11px 12px;
    border:none;border-radius:8px;background:none;color:#fff;font:inherit;text-align:left;
    cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
    -webkit-tap-highlight-color:transparent;touch-action:manipulation}
  .nhzh-mi:active{background:#383838}
  .nhzh-mi.dim{color:#8f8f8f}
  .nhzh-mi.busy{color:#c9a227;pointer-events:none}
  .nhzh-sep{height:1px;margin:4px 8px;background:#3a3a3a}

  @media (pointer: coarse) {
    .nhzh-btn{min-height:40px;padding:8px 12px;font-size:14px;border-radius:6px}
    .nhzh-body{gap:8px}
    .nhzh-mini{min-width:34px;height:30px;font-size:13px;top:6px;right:6px}
    .nhzh-bar{padding:10px}
    .nhzh-settings input{font-size:16px;padding:8px}
  }
  @media (max-width: 620px) {
    .nhzh-btn{font-size:14px;min-height:40px;padding:8px 11px}
    .nhzh-mini{min-width:34px;height:30px;font-size:13px}
  }
  `;

  function injectCss() {
    if (document.getElementById('nhzh-style')) return;
    const s = document.createElement('style');
    s.id = 'nhzh-style';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  /* ================================================================== *
   * 5.5 中文站：自动点「今年」这类排序
   *     搜索页默认按创建时间排，想按今年的排名看得手动点一下，
   *     这段代码就是替你把这一下点了（只点还在搜索结果页里的控件）
   * ================================================================== */
  function markPicked() {
    try { sessionStorage.setItem('nhzh.sort.ts', String(Date.now())); } catch (e) { /* ignore */ }
  }

  function recentlyPicked() {
    let last = 0;
    try { last = Number(sessionStorage.getItem('nhzh.sort.ts')) || 0; } catch (e) { last = 0; }
    return Date.now() - last < 8000;
  }

  function pickSortOnce(text) {
    if (recentlyPicked()) return true;

    const all = (sel) => Array.prototype.slice.call(document.querySelectorAll(sel));
    const has = (s) => clean(s).indexOf(text) >= 0;

    // ① 下拉框：直接选中并触发 change
    for (const sel of all('select')) {
      const opts = Array.prototype.slice.call(sel.options);
      const opt = opts.find(o => has(o.textContent));
      if (!opt) continue;
      if (sel.selectedIndex === opt.index) return true;      // 已经是这个排序
      opt.selected = true;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      markPicked();
      return true;
    }

    // ② 链接 / 按钮：优先 <a>，且必须还在搜索结果页
    const okHref = (h) => /[?&]q=/.test(h) || /^javascript:/i.test(h) || h === '#' || h === '';
    const short = (el) => {
      const t = clean(el.textContent);
      return t && t.length <= 20 && has(t);
    };

    const link = all('a').find(a => short(a) && okHref(a.getAttribute('href') || ''));
    if (link) {
      markPicked();
      // 就按用户手动的方式点一下：站点自己绑的事件也能正常触发
      link.click();
      return true;
    }

    const btn = all('button').find(short);
    if (btn) { markPicked(); btn.click(); return true; }

    return false;
  }

  function setupAutoPick() {
    const text = clean(cfg.autoPickText || '');
    if (!text) return;

    const hosts = [].concat(cfg.autoPickHosts || [], ['qy0.ru']);
    const host = location.hostname;
    if (!hosts.some(h => h && (host === h || host.endsWith('.' + h)))) return;

    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      let done = false;
      try { done = pickSortOnce(text); } catch (e) { done = false; }
      if (done || tries >= 8) clearInterval(timer);
    }, 700);
  }

  /* ================================================================== *
   * 6. 详情页工具条
   * ================================================================== */
  const GALLERY_ID = (location.pathname.match(/^\/g\/(\d+)/) || [])[1];
  let barState = null;
  let barInFlight = false;

  function buildBar() {
    const bar = document.createElement('div');
    bar.id = 'nhzh-bar';
    bar.className = 'nhzh-bar';

    const head = document.createElement('div');
    head.className = 'nhzh-head';
    const logo = document.createElement('span');
    logo.className = 'nhzh-logo';
    logo.textContent = '中文版快查';
    const status = document.createElement('span');
    status.className = 'nhzh-status';
    status.textContent = '识别中…';
    const gear = document.createElement('button');
    gear.className = 'nhzh-gear';
    gear.type = 'button';
    gear.title = '设置中文站搜索地址模板';
    gear.textContent = '⚙';
    head.append(logo, status, gear);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'nhzh-body';

    const settings = document.createElement('div');
    settings.className = 'nhzh-settings';
    settings.hidden = true;

    const lab = document.createElement('label');
    lab.textContent = '中文站搜索地址模板（{q} 代表关键词）';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = cfg.tpl;
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocomplete', 'off');
    lab.appendChild(input);

    const hint = document.createElement('div');
    hint.className = 'nhzh-hint';
    hint.innerHTML = '在中文站随便搜一次，把地址栏里的关键词换成 <code>{q}</code> 粘进来。' +
      '还支持 <code>{year}</code> / <code>{month}</code>（自动填今年/本月）。' +
      '例：<code>https://qy0.ru/search/index.php?q={q}&syn=yes&f=_all&s=create_time_DESC</code>';

    // 第二项：中文站上自动点的排序项
    const lab2 = document.createElement('label');
    lab2.textContent = '中文站自动点的排序项（留空 = 不自动点）';
    const input2 = document.createElement('input');
    input2.type = 'text';
    input2.value = cfg.autoPickText || '';
    input2.placeholder = '今年';
    input2.spellcheck = false;
    input2.setAttribute('autocapitalize', 'off');
    input2.setAttribute('autocomplete', 'off');
    lab2.appendChild(input2);

    const hint2 = document.createElement('div');
    hint2.className = 'nhzh-hint';
    hint2.innerHTML = '搜索结果页打开后，脚本会自动找文字含「' + (cfg.autoPickText || '今年') +
      '」的排序链接/下拉项并点上，省得你手动点。只对 <code>qy0.ru</code> 生效。';

    const row = document.createElement('div');
    row.className = 'nhzh-row';
    const saveBtn = document.createElement('button');
    saveBtn.className = 'nhzh-btn primary';
    saveBtn.type = 'button';
    saveBtn.textContent = '保存';
    row.appendChild(saveBtn);

    // 第三项：触屏长按菜单开关
    const lab3 = document.createElement('label');
    lab3.className = 'nhzh-check';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = cfg.longPress !== false;
    const span3 = document.createElement('span');
    span3.textContent = '长按图片唤出搜索菜单（手机 / 平板）';
    lab3.append(chk, span3);

    // 第四项：标题里是否保留作者名
    const lab4 = document.createElement('label');
    lab4.className = 'nhzh-check';
    const chk4 = document.createElement('input');
    chk4.type = 'checkbox';
    chk4.checked = cfg.keepAuthor !== false;
    const span4 = document.createElement('span');
    span4.textContent = '标题里保留 [社团 (作者)] 前缀（只删漫展号、汉化组）';
    lab4.append(chk4, span4);

    settings.append(lab, hint, lab2, hint2, lab3, lab4, row);
    bar.append(head, bodyEl, settings);

    gear.addEventListener('click', () => { settings.hidden = !settings.hidden; });
    saveBtn.addEventListener('click', () => {
      const v = clean(input.value);
      if (!v.includes('{q}')) { toast('模板里要带 {q} 占位符'); return; }
      cfg.tpl = v;
      cfg.autoPickText = clean(input2.value);
      cfg.longPress = !!chk.checked;
      cfg.keepAuthor = !!chk4.checked;
      saveCfg();
      settings.hidden = true;
      toast('已保存');
    });

    return bar;
  }

  function mkBtn(cls, text, title, onClick) {
    const b = document.createElement('button');
    b.className = 'nhzh-btn' + (cls ? ' ' + cls : '');
    b.type = 'button';
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderBar(bar) {
    if (!bar || !barState || barState.id !== GALLERY_ID) return;
    const bodyEl = bar.querySelector('.nhzh-body');
    const statusEl = bar.querySelector('.nhzh-status');
    if (!bodyEl || !statusEl) return;

    const pick = pickQuery(barState.meta, barState.titles);
    const translated = (transState.id === GALLERY_ID && transState.ja) ? transState.ja : '';
    const zh = barState.zh || null;
    const zhBest = (zh && zh.status === 'found' && zh.hits.length) ? zh.hits[0].item : null;

    if (barState.chinese) {
      statusEl.textContent = '本页已是中文版';
      statusEl.className = 'nhzh-status zh';
    } else if (zhBest) {
      statusEl.textContent = '站内已有中文版';
      statusEl.className = 'nhzh-status zh';
    } else if (zh && zh.status === 'none') {
      statusEl.textContent = '站内无中文版';
      statusEl.className = 'nhzh-status no';
    } else {
      statusEl.textContent = '查站内中文版…';
      statusEl.className = 'nhzh-status';
    }

    bodyEl.textContent = '';

    const tipOf = (raw, q, why) =>
      '搜索词：' + q +
      (raw && raw !== q ? '\n原始标题：' + raw : '') +
      (why ? '\n' + why : '');

    const goGallery = (gid) => openTab(location.origin + '/g/' + gid + '/');
    const zhNameOf = (it) => clean(it.title.japanese || it.title.english || '');

    // ① 站内已经有中文版 → 直接开，这是最省事的一条路
    if (zhBest) {
      const note = document.createElement('div');
      note.className = 'nhzh-note';
      note.textContent = '站内中文版：' + truncate(zhNameOf(zhBest), 24) + ' · ' + zhBest.num_pages + 'P' +
        (zhBest.scanlator ? ' · ' + truncate(zhBest.scanlator, 12) : '');
      bodyEl.appendChild(note);

      bodyEl.appendChild(mkBtn('primary', '站内打开中文版', 'nhentai 站内的中文版本，不用跳出站', () => goGallery(zhBest.id)));

      zh.hits.slice(1, 3).forEach((h) => {
        bodyEl.appendChild(mkBtn('', '备选 ' + h.item.num_pages + 'P',
          '另一个可能是中文版的条目：' + zhNameOf(h.item), () => goGallery(h.item.id)));
      });
    } else if (zh && zh.status === 'none' && !barState.chinese) {
      const note = document.createElement('div');
      note.className = 'nhzh-note';
      note.textContent = '站内没找到中文版，用下面的外站搜索';
      bodyEl.appendChild(note);
    }

    if (translated) {
      const note = document.createElement('div');
      note.className = 'nhzh-note';
      note.textContent = '原标题「' + truncate(pick.q || '', 26) + '」已翻成日文';
      bodyEl.appendChild(note);

      bodyEl.appendChild(mkBtn(translated && !zhBest ? 'primary' : '', '搜译文：' + truncate(translated, 16),
        '日文译文：' + translated, () => search(translated)));
      bodyEl.appendChild(mkBtn('', '重译', '重新翻译一次', () => doTranslate(pick.q)));
    } else {
      if (pick.why || transState.loading) {
        const note = document.createElement('div');
        note.className = 'nhzh-note';
        note.textContent = transState.loading ? '正在把标题翻译成日文…' : pick.why;
        bodyEl.appendChild(note);
      }

      if (pick.q) {
        bodyEl.appendChild(mkBtn(zhBest ? '' : 'primary', pick.label, tipOf(pick.raw, pick.q, pick.why), () => search(pick.q)));
      }

      if (!pick.isJp && pick.q && !transState.loading) {
        bodyEl.appendChild(mkBtn('', '翻译成日文再搜', '把标题翻成日文后再去中文站搜', () => {
          doTranslate(pick.q).then((ja) => { if (ja) search(ja); });
        }));
      }
    }

    pick.alts.forEach((a) => {
      bodyEl.appendChild(mkBtn('', a.label, tipOf(a.raw, a.q, ''), () => search(a.q)));
    });

    // 站内搜索页兜底：日文标题 + 中文语言筛选
    if (!barState.chinese) {
      const jaQ = cleanTitle(barState.titles.japanese);
      if (jaQ && CJK.test(jaQ)) {
        bodyEl.appendChild(mkBtn('', '站内搜中文', '在 nhentai 里搜「' + jaQ + '」并筛中文',
          () => openTab(location.origin + '/search/?q=' + encodeURIComponent(jaQ + ' language:chinese'))));
      }
    }

    if (pick.q) {
      bodyEl.appendChild(mkBtn('', '复制', '复制搜索词：' + pick.q, () => {
        toast(copyText(pick.q) ? '已复制：' + truncate(pick.q, 40) : '复制失败');
      }));
    }

    const tagUrl = ((barState.meta && barState.meta.tags) || []).find(t => t.type === 'artist' && t.url)?.url;
    if (tagUrl) {
      bodyEl.appendChild(mkBtn('', '站内作者页', '', () => { openTab(location.origin + tagUrl); }));
    }

    if (!pick.q) {
      bodyEl.appendChild(mkBtn('', '复制页面标题', '', () => { toast(copyText(document.title)); }));
    }

    bar.dataset.filled = '1';
  }

  function autoTranslate() {
    if (!cfg.autoTrans || !barState || barState.id !== GALLERY_ID) return;
    const pick = pickQuery(barState.meta, barState.titles);
    if (!pick.q || pick.isJp) return;
    if (transState.ja || transState.loading) return;
    if (transTried.has(GALLERY_ID)) return;
    transTried.add(GALLERY_ID);
    doTranslate(pick.q);
  }

  async function refreshBar() {
    if (barInFlight) return;
    barInFlight = true;
    try {
      const meta = await fetchMeta(GALLERY_ID);
      barState = { id: GALLERY_ID, meta, titles: titlesOf(meta), chinese: isChinese(meta), zh: null };
      const bar = document.getElementById('nhzh-bar');
      if (bar) renderBar(bar);
      autoTranslate();

      // 后台查站内中文版：先渲染工具条、结果回来再补，不阻塞
      if (!barState.chinese) {
        findLocalChinese(meta).then((zh) => {
          if (!barState || barState.id !== GALLERY_ID) return;
          barState.zh = zh;
          const b = document.getElementById('nhzh-bar');
          if (b) { b.dataset.filled = ''; renderBar(b); }
        });
      } else {
        barState.zh = { status: 'none', hits: [], queries: [] };
      }
    } finally {
      barInFlight = false;
    }
  }

  function anchorOf() {
    return document.querySelector('#info #tags')
      || document.querySelector('#info .tags')
      || document.querySelector('#info h1.title')
      || document.querySelector('#info .title')
      || document.getElementById('info')
      || document.querySelector('.gallery_right')
      || document.getElementById('content');
  }

  function ensureGallery() {
    if (!GALLERY_ID) return;

    let bar = document.getElementById('nhzh-bar');

    if (!bar || !bar.isConnected) {
      const anchor = anchorOf();
      if (!anchor) return;
      injectCss();
      bar = buildBar();
      if (anchor.matches && anchor.matches('#tags, .tags')) {
        anchor.parentNode.insertBefore(bar, anchor);
      } else if (anchor.matches && (anchor.matches('h1') || anchor.matches('.title'))) {
        anchor.insertAdjacentElement('afterend', bar);
      } else {
        anchor.insertBefore(bar, anchor.firstChild);
      }
    }

    const bodyEl = bar.querySelector('.nhzh-body');
    const isEmpty = !bodyEl || bodyEl.childElementCount === 0;

    if (barState && barState.id === GALLERY_ID) {
      if (isEmpty) renderBar(bar);
    } else if (bar.dataset.filled !== '1') {
      refreshBar();
    } else if (isEmpty) {
      refreshBar();
    }
  }

  /* ================================================================== *
   * 7. 列表页封面按钮
   * ================================================================== */
  async function goFromCard(href, btn) {
    const m = (href || '').match(/\/g\/(\d+)/);
    if (!m) return;

    let tab = null;
    try { tab = window.open('about:blank', '_blank'); } catch (e) { tab = null; }

    btn.classList.add('busy');
    btn.textContent = '…';

    try {
      const card = btn.closest ? btn.closest('.gallery') : null;
      const meta = await fetchMeta(m[1]);

      // ① 站内已经有中文版 → 直接跳站内，不再折腾外站
      if (meta) {
        const openIn = (url, tip) => {
          if (tab && !tab.closed) tab.location.href = url;
          else { openTab(url); showJump(url); }
          btn.textContent = '中';
          btn.title = tip;
        };

        if (isChinese(meta)) {           // 这本本来就是中文版
          openIn(location.origin + '/g/' + m[1] + '/', '这本就是中文版');
          return;
        }

        const zh = await findLocalChinese(meta);
        if (zh && zh.status === 'found' && zh.hits.length) {
          openIn(location.origin + '/g/' + zh.hits[0].item.id + '/',
            '站内中文版：' + clean(zh.hits[0].item.title.japanese));
          return;
        }
      }

      const pick = pickQuery(meta, titlesOf(meta, card));
      if (!pick.q) throw new Error('没取到标题');

      const url = searchUrl(pick.q);
      if (!url) throw new Error('未设置搜索模板');

      if (tab && !tab.closed) tab.location.href = url;
      else { openTab(url); showJump(url); }

      btn.textContent = '中';
      btn.title = pick.q;
    } catch (err) {
      if (tab && !tab.closed) tab.close();
      toast('失败：' + err.message + '，点进详情页用顶部工具条');
      btn.textContent = '×';
      btn.title = String(err.message);
    } finally {
      setTimeout(() => {
        btn.classList.remove('busy');
        if (btn.textContent === '…' || btn.textContent === '×') btn.textContent = '中';
      }, 1800);
    }
  }

  function makeMini(link) {
    const btn = document.createElement('button');
    btn.className = 'nhzh-mini';
    btn.type = 'button';
    btn.textContent = '中';
    btn.title = '去中文站搜索这本';
    ['mousedown', 'auxclick'].forEach((ev) => {
      btn.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); }, true);
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      goFromCard(link.getAttribute('href'), btn);
    }, true);
    return btn;
  }

  function ensureCards() {
    if (!cfg.showOnCards) return;
    document.querySelectorAll('.gallery').forEach((card) => {
      if (card.querySelector('.nhzh-mini')) return;
      const link = card.querySelector('a.cover[href^="/g/"]') || card.querySelector('a[href^="/g/"]');
      if (!link) return;
      card.appendChild(makeMini(link));
    });
  }

  function isMissingSomething() {
    if (GALLERY_ID) {
      const bar = document.getElementById('nhzh-bar');
      if (!bar || !bar.isConnected) return true;
      const body = bar.querySelector('.nhzh-body');
      return !body || body.childElementCount === 0;
    }
    if (!cfg.showOnCards) return false;
    const cards = document.querySelectorAll('.gallery').length;
    if (!cards) return false;
    return document.querySelectorAll('.nhzh-mini').length < cards;
  }

  /* ================================================================== *
   * 7.5 触屏长按菜单
   *   安卓没有原生右键菜单，长按图片是唯一自然手势。
   *   只在触屏（pointer: coarse）接管；桌面上完全不动，右键仍走原生菜单。
   * ================================================================== */
  const IS_TOUCH = (() => {
    try {
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
      return !window.matchMedia && 'ontouchstart' in window;
    } catch (e) { return false; }
  })();

  let menuEl = null;
  let maskEl = null;
  let menuOpenedAt = 0;
  let lpTimer = null;
  let lpPoint = null;
  let suppressCtxUntil = 0;
  let suppressClickUntil = 0;

  function closeMenu() {
    if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
    lpPoint = null;
    if (menuEl && menuEl.parentNode) menuEl.remove();
    if (maskEl && maskEl.parentNode) maskEl.remove();
    menuEl = null;
    maskEl = null;
  }

  // 从长按目标往上找「这本作品」的 id / 卡片 / 图片直链
  function lpContext(target) {
    let img = null, anchor = null;
    let el = target;
    for (let i = 0; i < 6 && el && el.nodeType === 1; i++, el = el.parentElement) {
      if (!img && el.tagName === 'IMG') img = el;
      if (!anchor && el.tagName === 'A') {
        const h = el.getAttribute('href') || '';
        if (/\/g\/\d+/.test(h)) anchor = el;
      }
    }

    const inCard = !!(target && target.closest && target.closest('.gallery'));
    if (!anchor && inCard) {
      const card = target.closest('.gallery');
      anchor = card.querySelector('a.cover[href^="/g/"]') || card.querySelector('a[href^="/g/"]');
    }

    const id = (anchor && (anchor.getAttribute('href').match(/\/g\/(\d+)/) || [])[1]) || GALLERY_ID || '';
    if (!id) return null;

    const inDetail = !!(target && target.closest && target.closest('#image-container'));
    // 只接管图片 / 封面 / 卡片 / 详情页大图，长按正文选字不打扰
    if (!img && !anchor && !inCard && !inDetail) return null;

    let card = null;
    if (anchor && anchor.closest) card = anchor.closest('.gallery');
    if (!card && inCard) card = target.closest('.gallery');

    return {
      id,
      card,
      imgUrl: img ? (img.currentSrc || img.src || '') : ''
    };
  }

  function mkMenuItem(text, cls, onClick) {
    const b = document.createElement('button');
    b.className = 'nhzh-mi' + (cls ? ' ' + cls : '');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick(e);
    });
    return b;
  }

  function openMenu(ctx, x, y) {
    // 自定义定时器和原生 contextmenu 可能同时到达，只开一次
    if (menuEl && Date.now() - menuOpenedAt < 400) return;
    closeMenu();
    menuOpenedAt = Date.now();

    maskEl = document.createElement('div');
    maskEl.id = 'nhzh-mask';
    maskEl.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); });
    maskEl.addEventListener('touchstart', (e) => {
      if (e.target === maskEl) { e.preventDefault(); closeMenu(); }
    }, { passive: false });

    menuEl = document.createElement('div');
    menuEl.id = 'nhzh-menu';
    menuEl.style.visibility = 'hidden';

    const tip = document.createElement('div');
    tip.className = 'nhzh-menu-tip';
    tip.textContent = '正在识别…';
    menuEl.appendChild(tip);

    // 先用 DOM 标题秒开菜单，接口回来再校准
    let pick = pickQuery(null, titlesOf(null, ctx.card));

    const btnTitle = mkMenuItem('搜标题', '', () => { const q = pick.q; closeMenu(); search(q); });
    const btnArtist = mkMenuItem('搜作者', '', () => { const q = pick.artist; closeMenu(); search(q); });

    const btnZh = mkMenuItem('站内找中文版', '', () => {
      if (btnZh.classList.contains('busy')) return;
      btnZh.classList.add('busy');
      btnZh.textContent = '查询中…';
      (async () => {
        const meta = await fetchMeta(ctx.id);
        if (meta && isChinese(meta)) {
          closeMenu();
          openTab(location.origin + '/g/' + ctx.id + '/');
          toast('这本本来就是中文版');
          return;
        }
        const zh = meta ? await findLocalChinese(meta) : null;
        if (zh && zh.status === 'found' && zh.hits.length) {
          const hit = zh.hits[0];
          const u = location.origin + '/g/' + hit.item.id + '/';
          const nm = clean(hit.item.title.japanese || hit.item.title.english);
          closeMenu();
          openTab(u);
          toast('站内中文版：' + truncate(nm, 26));
        } else {
          btnZh.classList.remove('busy');
          btnZh.textContent = '站内没找到，用上面的搜索';
          setTimeout(() => { if (menuEl) closeMenu(); }, 1700);
        }
      })().catch(() => {
        btnZh.classList.remove('busy');
        btnZh.textContent = '查询失败，稍后再试';
      });
    });

    const btnImg = mkMenuItem('打开图片', '', () => {
      const u = ctx.imgUrl;
      closeMenu();
      if (u) openTab(u);
    });

    const btnCopy = mkMenuItem('复制标题', '', () => {
      const q = pick.q;
      if (!q) return;
      toast(copyText(q) ? '已复制：' + truncate(q, 30) : '复制失败');
      closeMenu();
    });

    const btnClose = mkMenuItem('关闭', 'dim', () => closeMenu());

    const sep = document.createElement('div');
    sep.className = 'nhzh-sep';

    const applyText = () => {
      tip.textContent = pick.q || '没识别出标题';
      btnTitle.textContent = pick.q ? '搜标题：' + truncate(pick.q, 15) : '搜标题';
      btnTitle.style.display = pick.q ? '' : 'none';
      btnArtist.textContent = pick.artist ? '搜作者：' + truncate(pick.artist, 15) : '搜作者';
      btnArtist.style.display = pick.artist ? '' : 'none';
      btnZh.style.display = pick.q ? '' : 'none';
      btnCopy.style.display = pick.q ? '' : 'none';
      btnImg.style.display = ctx.imgUrl ? '' : 'none';
      sep.style.display = (ctx.imgUrl || pick.q) ? '' : 'none';
    };
    applyText();

    menuEl.append(btnTitle, btnArtist, btnZh, sep, btnImg, btnCopy, btnClose);
    document.body.append(maskEl, menuEl);

    const place = (px, py) => {
      const r = menuEl.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = px;
      let top = py;
      if (left + r.width + 10 > vw) left = vw - r.width - 10;
      if (left < 8) left = 8;
      if (top + r.height + 10 > vh) top = py - r.height - 14;   // 放不下就翻到手指上方
      if (top < 8) top = Math.min(8, Math.max(8, vh - r.height - 8));
      menuEl.style.left = Math.round(left) + 'px';
      menuEl.style.top = Math.round(top) + 'px';
    };

    place(x, y);
    menuEl.style.visibility = '';

    // 接口数据回来后校准标题（DOM 兜底可能只有英文/罗马音）
    fetchMeta(ctx.id).then((meta) => {
      if (!menuEl) return;
      const next = pickQuery(meta, titlesOf(meta, ctx.card));
      if (!next || !next.q) return;
      const changed = next.q !== pick.q || next.artist !== pick.artist;
      pick = next;
      applyText();
      if (changed) place(x, y);
    }).catch(() => { /* 用 DOM 结果就够了 */ });
  }

  function setupLongPress() {
    if (!cfg.longPress) return;

    document.addEventListener('touchstart', (e) => {
      if (!cfg.longPress) return;
      if (e.touches.length !== 1) return;
      if (menuEl) return;
      const t = e.touches[0];
      const ctx = lpContext(e.target);
      if (!ctx) return;

      lpPoint = { x: t.clientX, y: t.clientY, ctx };
      if (lpTimer) clearTimeout(lpTimer);
      lpTimer = setTimeout(() => {
        lpTimer = null;
        if (!lpPoint) return;
        const p = lpPoint;
        lpPoint = null;
        suppressCtxUntil = Date.now() + 1400;
        suppressClickUntil = Date.now() + 700;
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (err) { /* 不支持震动 */ }
        openMenu(p.ctx, p.x, p.y);
      }, 470);
    }, { passive: true, capture: true });

    document.addEventListener('touchmove', (e) => {
      if (!lpPoint) return;
      const t = e.touches[0];
      if (!t) return;
      if (Math.abs(t.clientX - lpPoint.x) > 12 || Math.abs(t.clientY - lpPoint.y) > 12) {
        if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
        lpPoint = null;                       // 手指在滑动 = 想滚动页面
      }
    }, { passive: true, capture: true });

    ['touchend', 'touchcancel'].forEach((ev) => {
      document.addEventListener(ev, () => {
        if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
        lpPoint = null;
      }, { passive: true, capture: true });
    });

    // 系统长按菜单（保存图片）兜底：拦下来换成自己的
    document.addEventListener('contextmenu', (e) => {
      if (!cfg.longPress) return;
      if (menuEl) { e.preventDefault(); return; }
      if (Date.now() < suppressCtxUntil) { e.preventDefault(); return; }
      if (!IS_TOUCH) return;                  // 桌面右键放行
      const ctx = lpContext(e.target);
      if (!ctx) return;
      e.preventDefault();
      if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
      lpPoint = null;
      suppressClickUntil = Date.now() + 700;
      openMenu(ctx, e.clientX || window.innerWidth / 2, e.clientY || window.innerHeight / 2);
    }, true);

    // 长按松手时系统会补一个 click，会点到底下的链接 → 吞掉一次
    document.addEventListener('click', (e) => {
      if (Date.now() >= suppressClickUntil) return;
      if (menuEl && menuEl.contains(e.target)) return;
      if (maskEl && maskEl.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);

    window.addEventListener('scroll', () => { if (menuEl) closeMenu(); }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if ((e.key === 'Escape' || e.key === 'Esc') && menuEl) closeMenu();
    });
  }

  /* ================================================================== *
   * 8. 与浏览器扩展通信（原生右键菜单 → 由本脚本算关键词）
   * ================================================================== */
  function setupBridge() {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.__nhzhReq !== true) return;

      const id = d.galleryId || GALLERY_ID || '';
      (async () => {
        let meta = null;
        try { meta = await fetchMeta(id); } catch (err) { meta = null; }
        const pick = pickQuery(meta, titlesOf(meta));

        let zhId = '', zhTitle = '';
        try {
          if (meta && !isChinese(meta)) {
            const zh = await findLocalChinese(meta);
            if (zh && zh.status === 'found' && zh.hits.length) {
              zhId = zh.hits[0].item.id;
              zhTitle = clean(zh.hits[0].item.title.japanese || zh.hits[0].item.title.english);
            }
          }
        } catch (err) { /* 查不到就算了 */ }

        window.postMessage({
          __nhzhRes: true,
          id: d.id,
          q: pick.q || '',
          artist: pick.artist || '',
          kind: pick.kind,
          title: pick.q || '',
          zhId, zhTitle
        }, '*');
      })();
    });
  }

  /* ================================================================== *
   * 9. 调度：被抹掉就同一帧补回
   * ================================================================== */
  let running = false;

  function run() {
    if (running) return;
    running = true;
    try {
      if (GALLERY_ID) ensureGallery();
      else ensureCards();
    } catch (e) {
      console.warn('[nhzh]', e);
    } finally {
      running = false;
    }
  }

  // 非 nhentai 站点（比如中文站 qy0）：只负责「自动点排序」这一件事，别的都不装
  if (!IS_NHENTAI) {
    setupAutoPick();
    return;
  }

  injectCss();
  setupBridge();
  setupLongPress();

  const mo = new MutationObserver(() => {
    if (isMissingSomething()) run();
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  setInterval(() => { if (isMissingSomething()) run(); }, 900);

  window.addEventListener('popstate', run);
  window.addEventListener('scroll', () => { if (isMissingSomething()) run(); }, { passive: true });

  window.__nhzh = {
    pickQuery, cleanTitle, translateToJa, artistFromJapaneseTitle, artistFromTags,
    titlesOf, tagsOf, domTags, ensureCards, ensureGallery, isMissingSomething,
    fetchMeta, findLocalChinese, searchNhentai, scoreHit, zhQueries, dice,
    openMenu, closeMenu, lpContext, IS_TOUCH
  };

  run();
})();
