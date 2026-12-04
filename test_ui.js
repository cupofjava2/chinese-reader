// 前端邏輯測試：用最小 DOM shim 實跑「按清除」路徑。
// 背景：瀏覽器 debugger 在此環境不可用，而 render() 早退 bug 就是靠手動試才發現的。
//
// 優先讀「伺服器真正渲染出來的頁面」，而不是模板檔 —— 曾經因為拿模板檔做字串取代
// 去測，漏掉 Jinja 實際輸出錯誤（`const DEFAULT_VOICE = Tingting;` 漏引號），
// 整個 script 掛掉、所有按鈕失效。server 沒起時才退回模板檔。
// 跑法：node test_ui.js

const fs = require('fs');
const path = require('path');

const BASE = 'http://127.0.0.1:5050';

function extractScript(html) {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('頁面內找不到 <script>');
  return m[1];
}

/* ---------- 最小 DOM shim ----------
 * 重點：querySelector 搵唔到必須回傳 null（真實瀏覽器行為）。
 * 之前這裡亂回一個空 El，令 paint() 對「空狀態提示列」取 .tag 時不會拋錯，
 * 掩蓋了「按清除後共x句沒重置」這個 bug。
 * 內建子元素是否存在，取決於該元素的 innerHTML 有沒有該 class —— 貼近真實行為。
 */
class El {
  constructor(sel = '') {
    this.sel = sel; this._text = ''; this._html = '';
    this.children = []; this.dataset = {}; this.disabled = false; this.value = '';
    this.checked = false; this.parentElement = dummyParent;
    this.style = { width: '', setProperty() {} };
    this._sub = {};
    this.classList = {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, on) { on ? this._s.add(c) : this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    };
    this._h = {};
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  // 真實 DOM 會把 .value 轉成字串（input.value = 7 → "7"），shim 要一致
  get value() { return this._value; }
  set value(v) { this._value = String(v); }
  // 設定 innerHTML 會清空子元素，並建立代表其內容的子元素
  set innerHTML(v) {
    this._html = v;
    if (!v || !v.trim()) { this.children = []; return; }
    const child = new El('el');
    child._html = v;
    this.children = [child];
  }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); return c; }
  querySelector(s) {
    if (s.startsWith('.')) {
      const cls = s.slice(1);
      if (this._html && this._html.includes(`class="${cls}"`)) {
        return this._sub[cls] || (this._sub[cls] = new El(s));
      }
      return null;                                   // 真實行為：搵唔到 = null
    }
    return registry[s] || null;
  }
  scrollIntoView() {}
  closest() { return this; }
  // 真實瀏覽器一定會傳 event 俾 listener；shim 補返同樣行為（之前淨係記低 fn）
  addEventListener(ev, fn) {
    this._h[ev] = (e) => fn(e || { type: ev, isComposing: false, key: '', keyCode: 0 });
  }
}
const registry = {};
// 避免 El 建構子遞迴建立 parentElement
const dummyParent = { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
// 重用既有元素，讓「模擬重新載入頁面」時能預先安裝 <select> 的 options
const make = s => (registry[s] || (registry[s] = new El(s)));

// localStorage 撐過多次載入，才能驗證偏好有被還原
const store = new Map();
global.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
};

global.document = {
  querySelector: make,
  createElement: t => new El(t),
  addEventListener() {},
  documentElement: new El('html'),
  body: new El('body'),
};
// Node 21+ 有內建唯讀的 navigator 全域，直接賦值會被忽略，必須 defineProperty
Object.defineProperty(global, 'navigator', {
  configurable: true,
  value: { clipboard: { writeText: async t => { global.__copied = t; } } },
});
global.innerWidth = 1200; global.innerHeight = 800;

/* ---------- 斷言 ---------- */
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? '  — ' + detail : ''}`);
};

async function loadScript() {
  try {
    const r = await fetch(BASE + '/', { signal: AbortSignal.timeout(2000) });
    if (r.ok) {
      const js = extractScript(await r.text());
      if (js.includes('{{') || js.includes('{%')) throw new Error('頁面殘留模板變數');
      console.log('來源：伺服器實際渲染的頁面');
      return js;
    }
  } catch { /* 落到 fallback */ }
  // fallback：模板檔 + 佔位符取代（僅限 server 未啟動時）
  const html = fs.readFileSync(path.join(__dirname, 'templates/index.html'), 'utf8');
  console.log('來源：模板檔（server 未啟動，非最佳驗證路徑）');
  return extractScript(html)
    .replace("{{ voice_options | map(attribute='value') | list | tojson }}", '["Tingting","Sinji","Meijia"]')
    .replace('{{ default_voice | tojson }}', '"Tingting"')
    .replace('{{ opencc_available | tojson }}', 'true');
}

(async () => {
  const js = await loadScript();

  // 各引擎的語音清單（模擬 /api/voices 回應）
  const VOICE_LISTS = {
    say: [{ value: 'Tingting', label: '普通話・中國大陸 · Tingting' },
          { value: 'Sinji', label: '粵語・香港 · Sinji' }],
    edge: [{ value: 'zh-CN-XiaoxiaoNeural', label: '曉曉 · 女聲 · 普通話' },
           { value: 'zh-CN-YunxiNeural', label: '雲希 · 男聲 · 普通話' }],
  };
  // shim 不解析 HTML，<select> 的 options 要手動預先安裝
  const engineEl = new El('#engine');
  engineEl.options = [{ value: 'say', disabled: false }, { value: 'edge', disabled: false }];
  engineEl.value = 'say';
  registry['#engine'] = engineEl;

  // 基礎 mock（含 /api/voices）。其他測試段落會覆寫 global.fetch，
  // 所以每段需要語音清單的測試都要重新呼叫 installFetch()。
  const installFetch = () => {
    global.fetch = async p => {
      if (p.startsWith('/api/voices')) {
        const e = new URL(p, 'http://x').searchParams.get('engine');
        return { json: async () => ({ voices: VOICE_LISTS[e] || [] }) };
      }
      if (p === '/api/split') {
        return { json: async () => ({ sentences: Array.from({ length: 12 }, (_, i) => `第${i + 1}句。`) }) };
      }
      return { json: async () => ({ ok: true }) };
    };
  };
  installFetch();

  new Function(js)();
  await new Promise(r => setTimeout(r, 50));   // 等 loadVoices() 完成

  registry['#src'].value = '文字。'.repeat(12);
  await registry['#start']._h.click({ target: registry['#src'] });
  check('分句後顯示「共 12 句」', registry['#count'].textContent.includes('共 12 句'),
    JSON.stringify(registry['#count'].textContent));

  // 朗讀中：讓 /api/speak 一直 pending，模擬真實情況下「仲喺度讀」
  global.fetch = async p => p === '/api/speak'
    ? { json: async () => new Promise(() => {}) }          // 永不完成 = 仍在朗讀
    : { json: async () => ({ ok: true }) };

  // 模擬點擊第 3 句（用 render() 產生的真 row，dataset.i 已由程式設好）
  registry['#list']._h.click({ target: registry['#list'].children[2] });
  await new Promise(r => setTimeout(r, 50));
  check('朗讀中顯示進度', registry['#count'].textContent.includes('正在讀第 3 句'),
    JSON.stringify(registry['#count'].textContent));
  check('朗讀中進度條有寬度', registry['#bar'].style.width === (3 / 12 * 100) + '%',
    JSON.stringify(registry['#bar'].style.width));

  // 按「清除」
  await registry['#clear']._h.click({ target: registry['#clear'] });
  check('清除後狀態變回「尚未分句」', registry['#count'].textContent === '尚未分句',
    JSON.stringify(registry['#count'].textContent));
  check('清除後進度條歸零', registry['#bar'].style.width === '0%',
    JSON.stringify(registry['#bar'].style.width));
  check('清除後輸入框清空', registry['#src'].value === '');

  // 清除期間 paint() 會遍歷「空狀態提示列」，該列沒有 .tag → 真實瀏覽器會回傳
  // null，曾令這裡拋 TypeError，導致狀態標籤永遠不會被重置。
  global.fetch = async p => p === '/api/split'
    ? { json: async () => ({ sentences: Array.from({ length: 12 }, (_, i) => `第${i + 1}句。`) }) }
    : { json: async () => ({ ok: true }) };
  registry['#src'].value = '文字。'.repeat(12);
  await registry['#start']._h.click({ target: registry['#src'] });
  check('重新分句成功', registry['#count'].textContent.includes('共 12 句'));
  await registry['#clear']._h.click({ target: registry['#clear'] });
  check('再次清除仍能重置（paint 不會對提示列拋錯）',
    registry['#count'].textContent === '尚未分句', JSON.stringify(registry['#count'].textContent));

  // 在途的 /api/split 回應不可覆蓋「清除」後的狀態
  let releaseSplit;
  global.fetch = async p => p === '/api/split'
    ? { json: async () => new Promise(r => { releaseSplit = () => r({ sentences: ['甲。', '乙。'] }); }) }
    : { json: async () => ({ ok: true }) };
  registry['#src'].value = '文字。'.repeat(12);
  const pending = registry['#start']._h.click({ target: registry['#src'] });   // 未等回應
  await registry['#clear']._h.click({ target: registry['#clear'] });           // 立即清除
  releaseSplit();                                                             // 回應此刻才到
  await pending;
  check('在途的分句回應不會覆蓋清除後的狀態',
    registry['#count'].textContent === '尚未分句', JSON.stringify(registry['#count'].textContent));

  // 複製全文：應把全部句子（每句一行）放進剪貼簿，並顯示提示
  global.fetch = async p => p === '/api/split'
    ? { json: async () => ({ sentences: ['第一句。', '第二句。', '第三句。'] }) }
    : { json: async () => ({ ok: true }) };
  global.__copied = null;
  registry['#src'].value = '第一句。第二句。第三句。';
  await registry['#start']._h.click({ target: registry['#src'] });
  await registry['#copyAll']._h.click({ target: registry['#copyAll'] });
  await new Promise(r => setTimeout(r, 20));
  check('「複製全文」把全部句子每句一行放進剪貼簿',
    global.__copied === '第一句。\n第二句。\n第三句。', JSON.stringify(global.__copied));
  check('複製後有顯示提示', registry['#toast']._text === '已複製',
    JSON.stringify(registry['#toast']._text));

  // 右鍵單句：複製此句
  global.__copied = null;
  registry['#list']._h.contextmenu({ clientX: 10, clientY: 20, preventDefault() {},
    target: registry['#list'].children[1] });
  const menuBtn = { dataset: { act: 'copy' }, closest: () => menuBtn };
  await registry['#menu']._h.click({ target: menuBtn });
  await new Promise(r => setTimeout(r, 20));
  check('右鍵「複製此句」只複製該句', global.__copied === '第二句。',
    JSON.stringify(global.__copied));

  // 跟讀模式：每句之間應停頓指定秒數，並在該句顯示倒數
  const spoke = [];
  const countdown = new Set();
  global.fetch = async p => {
    if (p === '/api/split') {
      return { json: async () => ({ sentences: ['甲。', '乙。', '丙。'] }) };
    }
    if (p === '/api/speak') {
      spoke.push(Date.now());
      return { json: async () => ({ ok: true }) };
    }
    return { json: async () => ({ ok: true }) };
  };
  registry['#src'].value = '甲。乙。丙。';
  await registry['#start']._h.click({ target: registry['#src'] });
  check('跟讀測試：分句成功', registry['#count'].textContent.includes('共 3 句'));

  registry['#shadow'].checked = false;
  registry['#playAll']._h.click({ target: registry['#playAll'] });
  await new Promise(r => setTimeout(r, 400));
  // 沒有停頓 → 三句的開始時間應該擠在同一個短區間內
  const spanOff = spoke.length === 3 ? spoke[2] - spoke[0] : Infinity;
  check('關閉跟讀時連續播放、不停頓', spoke.length === 3 && spanOff < 300,
    `讀了 ${spoke.length} 句，跨度 ${spanOff === Infinity ? '?' : Math.round(spanOff) + 'ms'}`);

  // 開啟跟讀，1 秒停頓
  spoke.length = 0;
  registry['#shadow'].checked = true;
  registry['#shadowSecs'].value = '1';
  registry['#playAll']._h.click({ target: registry['#playAll'] });
  const sampler = setInterval(() => {
    for (let i = 0; i < 3; i++) {
      const row = registry['#list'].children[i];
      if (!row) continue;
      const tag = row.querySelector('.tag');
      if (tag && tag.textContent.startsWith('⏸')) countdown.add(tag.textContent);
    }
  }, 80);
  await new Promise(r => setTimeout(r, 3600));
  clearInterval(sampler);

  check('開啟跟讀時確實讀了 3 句', spoke.length === 3, `讀了 ${spoke.length} 句`);
  const gaps = spoke.slice(1).map((t, i) => t - spoke[i]);
  check('句與句之間有停頓（≥900ms）', gaps.length === 2 && gaps.every(g => g >= 900),
    `間隔 ${gaps.map(g => Math.round(g) + 'ms').join(', ')}`);
  check('停頓期間有顯示倒數', countdown.size > 0, [...countdown].join(' '));

  /* ---------- 偏好設定：重新載入頁面後要自動還原 ---------- */
  // 模擬使用者操作：切到 edge 引擎、選雲希、字級調大、跟讀 7 秒
  installFetch();          // 換回含 /api/voices 的 mock
  registry['#engine'].value = 'edge';
  registry['#engine']._h.change();
  await new Promise(r => setTimeout(r, 50));
  registry['#voice'].value = 'zh-CN-YunxiNeural';
  registry['#voice']._h.change();
  registry['#fsUp']._h.click();                       // 18 → 19
  const fsChosen = registry['#fsVal'].textContent;
  registry['#shadowSecs'].value = '7';
  registry['#shadowSecs']._h.change();
  registry['#shadow'].checked = true;
  registry['#shadow']._h.change();

  const saved = JSON.parse(global.localStorage.getItem('chinese-reader:prefs'));
  check('偏好有寫入 localStorage', saved && saved.engine === 'edge' && saved.fs === 19
    && saved.shadowSecs === 7 && saved.shadow === true, JSON.stringify(saved));
  check('語音按引擎分開記錄', saved.voices.edge === 'zh-CN-YunxiNeural', JSON.stringify(saved.voices));

  // 模擬重新載入頁面：重設成 HTML 預設值，再跑一次初始化
  registry['#engine'].value = 'say';
  registry['#fsVal'].textContent = '18';
  registry['#shadowSecs'].value = '3';
  registry['#shadow'].checked = false;
  new Function(js)();
  await new Promise(r => setTimeout(r, 60));

  check('重新載入後還原引擎', registry['#engine'].value === 'edge', registry['#engine'].value);
  check('重新載入後還原該引擎的語音', registry['#voice'].value === 'zh-CN-YunxiNeural',
    registry['#voice'].value);
  check('重新載入後還原字級', registry['#fsVal'].textContent === fsChosen,
    registry['#fsVal'].textContent);
  check('重新載入後還原跟讀秒數', registry['#shadowSecs'].value === '7',
    registry['#shadowSecs'].value);
  check('重新載入後還原跟讀開關', registry['#shadow'].checked === true);

  // 切回 say 引擎時，應該用 say 自己上次選的語音，而不是 edge 的
  registry['#engine'].value = 'say';
  registry['#engine']._h.change();
  await new Promise(r => setTimeout(r, 50));
  registry['#voice'].value = 'Sinji';
  registry['#voice']._h.change();
  registry['#engine'].value = 'edge';
  registry['#engine']._h.change();
  await new Promise(r => setTimeout(r, 50));
  check('切回 edge 引擎時還原 edge 自己的語音（不是 say 的）',
    registry['#voice'].value === 'zh-CN-YunxiNeural', registry['#voice'].value);
  registry['#engine'].value = 'say';
  registry['#engine']._h.change();
  await new Promise(r => setTimeout(r, 50));
  check('切回 say 引擎時還原 say 自己的語音', registry['#voice'].value === 'Sinji',
    registry['#voice'].value);

  /* ---------- 自動閱讀：貼上即由第一句開始朗讀 ---------- */
  const autoSpoke = [];
  let autoSplits = 0;
  global.fetch = async (p, opt) => {
    if (p === '/api/voices') {
      const e = new URL(p, 'http://x').searchParams.get('engine');
      return { json: async () => ({ voices: VOICE_LISTS[e] || [] }) };
    }
    if (p === '/api/split') {
      autoSplits++;
      return { json: async () => ({ sentences: ['甲。', '乙。'] }) };
    }
    if (p === '/api/speak') {
      autoSpoke.push(JSON.parse(opt.body).text);
      return { json: async () => ({ ok: true }) };
    }
    return { json: async () => ({ ok: true }) };
  };
  registry['#shadow'].checked = false;              // 避免跟讀停頓拖慢測試

  // 關閉時：貼上不應自動分句或朗讀
  registry['#autoRead'].checked = false;
  registry['#src'].value = '甲。乙。';
  registry['#src']._h.paste({});
  await new Promise(r => setTimeout(r, 100));
  check('自動閱讀關閉時，貼上不會朗讀', autoSpoke.length === 0, `讀了 ${autoSpoke.length} 句`);
  check('自動閱讀關閉時，貼上不會重新分句', autoSplits === 0, `分句 ${autoSplits} 次`);

  // 開啟時：貼上 → 由第一句開始連續朗讀
  registry['#autoRead'].checked = true;
  registry['#autoRead']._h.change();
  registry['#src'].value = '甲。乙。';
  registry['#src']._h.paste({});
  await new Promise(r => setTimeout(r, 150));
  check('開啟自動閱讀後，貼上即由第一句開始讀', autoSpoke[0] === '甲。',
    JSON.stringify(autoSpoke));
  check('開啟自動閱讀後，貼上會重新分句並讀完全部', autoSpoke.length === 2
    && registry['#count'].textContent.includes('共 2 句'), JSON.stringify(autoSpoke));

  // 空白貼上：既不朗讀，也不打斷
  autoSpoke.length = 0;
  registry['#src'].value = '   ';
  registry['#src']._h.paste({});
  await new Promise(r => setTimeout(r, 100));
  check('貼上空白不會觸發朗讀', autoSpoke.length === 0, `讀了 ${autoSpoke.length} 句`);

  const savedAuto = JSON.parse(global.localStorage.getItem('chinese-reader:prefs'));
  check('自動閱讀開關有寫入 localStorage', savedAuto.autoRead === true,
    JSON.stringify(savedAuto));

  // 重新載入頁面後要還原開關
  registry['#autoRead'].checked = false;
  new Function(js)();
  await new Promise(r => setTimeout(r, 60));
  check('重新載入後還原自動閱讀開關', registry['#autoRead'].checked === true);

  /* ---------- 輸入即讀：停手後只讀新完成句 ---------- */
  const typedSpoke = [];
  const typedWait = ms => new Promise(r => setTimeout(r, ms));
  const mockSplit = text => {
    const parts = text.split('。');
    const sentences = parts.slice(0, -1).map(s => s.trim()).filter(Boolean).map(s => s + '。');
    if (parts[parts.length - 1].trim()) sentences.push(parts[parts.length - 1].trim());
    return { sentences, complete: text.trim().endsWith('。') };
  };
  global.fetch = async (p, opt) => {
    if (p === '/api/voices') {
      const e = new URL(p, 'http://x').searchParams.get('engine');
      return { json: async () => ({ voices: VOICE_LISTS[e] || [] }) };
    }
    if (p === '/api/split') {
      return { json: async () => mockSplit(JSON.parse(opt.body).text) };
    }
    if (p === '/api/speak') {
      typedSpoke.push(JSON.parse(opt.body).text);
      return { json: async () => ({ ok: true }) };
    }
    return { json: async () => ({ ok: true }) };
  };
  const typeInto = async (value, ms = 900) => {
    registry['#src'].value = value;
    registry['#src']._h.input();
    await typedWait(ms);
  };

  // 關閉時：打字完全唔會分句或朗讀（維持原本行為）
  registry['#shadow'].checked = false;        // 免跟讀停頓拖慢朗讀測試
  registry['#autoRead'].checked = false;
  registry['#autoRead']._h.change();
  registry['#typeRead'].checked = false;
  registry['#typeRead']._h.change();
  await typeInto('甲。');
  check('輸入即讀關閉時，打字不會朗讀', typedSpoke.length === 0, `讀了 ${typedSpoke.length} 句`);

  // 開啟時：只建立基線，唔會讀輸入框舊有內容
  registry['#typeRead'].checked = true;
  registry['#typeRead']._h.change();
  await typedWait(100);
  check('開啟輸入即讀只建立基線、不會朗讀舊內容',
    typedSpoke.length === 0 && registry['#count'].textContent.includes('共 1 句'),
    `${JSON.stringify(typedSpoke)} / ${registry['#count'].textContent}`);

  // 未打完嘅尾段唔讀；打完句號只讀新句
  await typeInto('甲。乙');
  check('未打完嘅尾段不會朗讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));
  await typeInto('甲。乙。');
  check('打完句號只讀新完成嘅句', typedSpoke.join('|') === '乙。', JSON.stringify(typedSpoke));

  typedSpoke.length = 0;
  await typeInto('甲。乙。丙。');
  check('再打一句只讀該句、不重讀舊句', typedSpoke.join('|') === '丙。',
    JSON.stringify(typedSpoke));

  // 輸入法組字：composition 期間唔可以送去 TTS
  typedSpoke.length = 0;
  registry['#src'].value = '甲。乙。丙。丁';       // 模擬組字中嘅 buffer
  registry['#src']._h.compositionstart();
  registry['#src']._h.input();
  await typedWait(900);
  check('輸入法組字期間不會朗讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));
  registry['#src'].value = '甲。乙。丙。丁。';
  registry['#src']._h.compositionend();
  registry['#src']._h.input();
  await typedWait(900);
  check('組字完成後只讀新完成嘅句', typedSpoke.join('|') === '丁。', JSON.stringify(typedSpoke));

  // Safari 漏送 compositionend（切換輸入法／離開欄位）→ 組字 flag 卡住 true，
  // 輸入即讀會完全冇聲；blur 或普通按鍵都要令佢自己復原
  typedSpoke.length = 0;
  registry['#src']._h.compositionstart();          // 開始組字，之後唔送 compositionend
  registry['#src'].value = '甲。乙。丙。丁。戊';
  registry['#src']._h.input();
  await typedWait(900);
  check('組字卡住時不會朗讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));
  registry['#src']._h.blur();                      // 離開欄位 → flag 复位
  registry['#src'].value = '甲。乙。丙。丁。戊。';
  registry['#src']._h.input();
  await typedWait(900);
  check('compositionend 漏送時，blur 後仍然讀到新句', typedSpoke.join('|') === '戊。',
    JSON.stringify(typedSpoke));

  typedSpoke.length = 0;
  registry['#src']._h.compositionstart();          // 又一次漏送 compositionend
  registry['#src'].value = '甲。乙。丙。丁。戊。己';
  registry['#src']._h.input();
  await typedWait(900);
  check('組字又卡住時不會朗讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));
  await typedWait(3200);                           // 組字活動閒置超過 COMPOSE_IDLE_MS
  registry['#src']._h.keydown({ key: '己', isComposing: false, keyCode: 61 });
  registry['#src'].value = '甲。乙。丙。丁。戊。己。';
  registry['#src']._h.input();
  await typedWait(900);
  check('compositionend 漏送時，閒置後普通按鍵令組字狀態復原', typedSpoke.join('|') === '己。',
    JSON.stringify(typedSpoke));

  // Enter＝明確確認：未加句號都要即刻讀尾句
  typedSpoke.length = 0;
  await typeInto('未完成嘅句');
  check('未加句號嘅尾句唔會自動讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));
  registry['#src'].value = '未完成嘅句\n';        // 模擬 Enter 插入換行
  registry['#src']._h.keydown({ key: 'Enter', isComposing: false, keyCode: 13 });
  registry['#src']._h.input();
  await typedWait(250);
  check('Enter 確認會讀未收尾嘅尾句', typedSpoke.join('|') === '未完成嘅句',
    JSON.stringify(typedSpoke));

  // 組字中嘅 Enter 係揀字，唔應該當確認
  typedSpoke.length = 0;
  registry['#src'].value = '甲。乙。丙。丁。戊';
  registry['#src']._h.keydown({ key: 'Enter', isComposing: true, keyCode: 229 });
  await typedWait(200);
  check('輸入法揀字嘅 Enter 不會觸發朗讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));

  // 只開輸入即讀：貼上只做基線，唔出聲
  typedSpoke.length = 0;
  registry['#src'].value = '戊。己。';
  registry['#src']._h.paste({});
  registry['#src']._h.input();                    // 模擬瀏覽器貼上後補發 input
  await typedWait(1100);
  check('只開輸入即讀時，貼上不會朗讀', typedSpoke.length === 0, JSON.stringify(typedSpoke));
  check('只開輸入即讀時，貼上仍會分句做基線',
    registry['#count'].textContent.includes('共 2 句'), registry['#count'].textContent);

  // 兩個都開：貼上只行「自動閱讀」一次，唔會雙讀
  typedSpoke.length = 0;
  registry['#autoRead'].checked = true;
  registry['#autoRead']._h.change();
  registry['#src'].value = '庚。辛。';
  registry['#src']._h.paste({});
  registry['#src']._h.input();
  await typedWait(1200);
  check('自動閱讀＋輸入即讀同時開啟時，貼上只讀一次',
    typedSpoke.join('|') === '庚。|辛。', JSON.stringify(typedSpoke));

  const savedType = JSON.parse(global.localStorage.getItem('chinese-reader:prefs'));
  check('輸入即讀開關有寫入 localStorage', savedType.typeRead === true, JSON.stringify(savedType));

  registry['#typeRead'].checked = false;
  new Function(js)();
  await typedWait(80);
  check('重新載入後還原輸入即讀開關', registry['#typeRead'].checked === true);

  console.log(`\n${pass}/${pass + fail} 通過`);
  process.exit(fail ? 1 : 0);
})();
