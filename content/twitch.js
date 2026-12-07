// SideDeck у рідному чаті Twitch: чергування фону, підсвічування згадок зі звуком,
// закреслені видалені повідомлення (як у 7TV), режим модератора зі свайп-жестами і мод-панеллю.
/* global SD */
(() => {
  const alive = () => { try { return !!chrome.runtime?.id; } catch (_) { return false; } };
  if (window.__sdTwitch && window.__sdTwitchAlive?.()) return;
  window.__sdTwitch = true;
  window.__sdTwitchAlive = alive;
  document.querySelectorAll('.sd-modbtn').forEach(b => b.remove());

  const LINE = '.chat-line__message, [data-a-target="chat-line-message"]';
  const BODY = '[data-a-target="chat-line-message-body"], [data-a-target="chat-message-text"]';
  const FRAGS = '.text-fragment, .mention-fragment, .chat-line__message--emote, .chat-image, .link-fragment, [data-a-target="emote-name"] img';
  const DELETED = '[data-a-target="chat-deleted-message-placeholder"], .chat-line__message--deleted-notice, [data-test-selector="chat-deleted-message-placeholder"]';

  let S = null;              // налаштування
  let me = null;             // { login, userId } з входу SideDeck
  let myLogin = '';
  let modMode = false;
  let parity = 0;
  const bornAt = Date.now();
  const seen = new WeakSet();
  const pinged = new WeakSet();
  const textOf = new WeakMap();
  const lineTime = new WeakMap();   // рядок -> коли з'явився
  const repOf = new WeakMap();      // рядок -> скільки разів автор повторив цей текст
  const repeats = {};               // login -> { текст: кількість }
  const restrictions = {};   // login -> { until|null }
  const actionLog = [];
  const bidCache = {};

  // ───────── зв'язок з фоновим скриптом ─────────
  const send = (type, data = {}) => new Promise((res, rej) => chrome.runtime.sendMessage({ type, ...data }, r => {
    if (chrome.runtime.lastError) return rej(new Error(chrome.runtime.lastError.message));
    if (!r) return res(undefined);
    r.ok ? res(r.data) : rej(new Error(r.error));
  }));
  const helix = (method, path, query = {}, body) => send('helix', { req: { method, path, query, body } });

  function channelLogin() {
    const p = location.pathname.split('/').filter(Boolean);
    if (location.hostname.startsWith('dashboard')) { const i = p.indexOf('u'); return (p[i + 1] || '').toLowerCase(); }
    if (['popout', 'embed', 'moderator'].includes(p[0])) return (p[1] || '').toLowerCase();
    return (p[0] || '').toLowerCase();
  }
  async function userByLogin(login) {
    const j = await helix('GET', 'users', { login });
    const u = j?.data?.[0];
    if (!u) throw new Error(`Користувача ${login} не знайдено`);
    return u;
  }
  async function broadcasterId() {
    const ch = channelLogin();
    if (!ch) throw new Error('Не бачу, який це канал');
    if (!bidCache[ch]) bidCache[ch] = (await userByLogin(ch)).id;
    return bidCache[ch];
  }
  async function ids() { return { broadcaster_id: await broadcasterId(), moderator_id: 'me' }; }

  // ───────── стилі на сторінці ─────────
  const pageStyle = document.createElement('style');
  function applyPageStyle() {
    const t = SD.themeVars(S);
    const pal = SD.ALT_PALETTES[S.twitch.altPalette] || SD.ALT_PALETTES.neutral;
    const pct = Math.max(3, Math.min(40, S.twitch.altStrength || 12));
    const altA = pal.a === 'accent' ? `color-mix(in srgb, ${t.accent} ${pct}%, transparent)`
      : pal.a === 'custom' ? `color-mix(in srgb, ${S.twitch.altCustom || '#9147ff'} ${pct}%, transparent)` : pal.a;
    const altB = pal.b;
    pageStyle.textContent = `
      html.sd-alt-on .sd-alt { background-color: ${altA} !important; }
      html.sd-alt-on ${LINE.split(',').map(x => x.trim() + ':not(.sd-alt):not(.sd-mention)').join(', html.sd-alt-on ')} { background-color: ${altB} !important; }
      html.sd-on .sd-mention { background-color: color-mix(in srgb, ${t.accent} 20%, transparent) !important; box-shadow: inset 3px 0 0 ${t.accent} !important; }
      html.sd-on .sd-ping { animation: sdPing 1.4s ease-out; }
      @keyframes sdPing { 0% { background-color: color-mix(in srgb, ${t.accent} 50%, transparent); } }
      .sd-flags { display: inline-flex; gap: 3px; margin-right: 4px; vertical-align: 1px; cursor: pointer; }
      .sd-flag { font: 700 10px/16px system-ui, sans-serif; padding: 0 4px; border-radius: 4px; background: rgba(127,127,127,.25); color: inherit; white-space: nowrap; }
      .sd-flag.age { background: rgba(255,181,71,.25); color: #ffb547; }
      .sd-flag.age.hot { background: rgba(255,77,106,.28); color: #ff6b81; }
      .sd-flag.link { background: rgba(61,139,255,.25); }
      .sd-flag.caps, .sd-flag.rep { background: rgba(255,159,67,.25); color: #ff9f43; }
      .sd-flag.strike { background: rgba(255,31,75,.25); color: #ff6b81; }
      .sd-flag.filter { background: rgba(255,31,75,.35); }
      html.sd-on .sd-filtered { box-shadow: inset 3px 0 0 #ff9f43 !important; background-color: rgba(255,159,67,.10) !important; }
      .sd-flash { animation: sdFlash .6s ease-out; }
      @keyframes sdFlash { 0% { outline: 2px solid ${t.accent}; outline-offset: -2px; } 100% { outline: 2px solid transparent; outline-offset: -2px; } }
      .sd-deltext { text-decoration: line-through; text-decoration-color: currentColor; opacity: .55; word-break: break-word; }
      .sd-delnote { color: #ff6b81; font-size: .8em; font-style: italic; margin-left: 5px; }
      html.sd-showdel .sd-has-deltext ${DELETED.split(',').join(', html.sd-showdel .sd-has-deltext ')} { display: none !important; }
      html.sd-mod ${LINE.split(',').join(', html.sd-mod ')} { user-select: none; touch-action: pan-y; }
      .sd-swiping { position: relative !important; overflow: hidden !important; }
      .sd-swiping > :not(.sd-swipe-bg) { position: relative; z-index: 1; transform: translateX(var(--sdx, 0)); background: var(--sd-chatbg, #18181b); }
      .sd-settle > :not(.sd-swipe-bg) { transition: transform .24s cubic-bezier(.2,.85,.25,1); }
      .sd-swipe-bg { position: absolute; inset: 0; z-index: 0; display: flex; align-items: center; padding: 0 14px; color: #fff; font: 700 12px/1 system-ui, sans-serif; text-shadow: 0 1px 2px rgba(0,0,0,.35); }
      .sd-swipe-bg.right { justify-content: flex-end; }
      .sd-swipe-bg span { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
      .sd-swipe-bg.bump span { animation: sdBump .22s; }
      @keyframes sdBump { 40% { transform: scale(1.18); } }
      .sd-modbtn { display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 10px; margin-right: 6px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35);
        background: transparent; color: inherit; font: 600 12px system-ui, sans-serif; cursor: pointer; }
      .sd-modbtn:hover { background: rgba(127,127,127,.15); }
      .sd-modbtn.on { background: ${t.accent}; border-color: ${t.accent}; color: #fff; }
      .sd-modbtn-float { position: fixed; z-index: 10001; height: 26px; padding: 0 9px; margin: 0; background: rgba(24,24,27,.85); color: #efeff1; backdrop-filter: blur(4px); }
      html.tw-root--theme-light .sd-modbtn-float:not(.on) { background: rgba(255,255,255,.9); color: #0e0e10; }
      .sd-modbtn svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; }
    `;
    document.documentElement.classList.toggle('sd-on', !!S.twitch.enhanceNative);
    document.documentElement.classList.toggle('sd-alt-on', !!(S.twitch.enhanceNative && S.twitch.altRows));
    document.documentElement.classList.toggle('sd-showdel', !!(S.twitch.enhanceNative && S.twitch.showDeleted));
    document.documentElement.classList.toggle('sd-mod', modMode);
  }

  // ───────── обробка рядків чату ─────────
  function collectText(node) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll(DELETED + ', .sd-deltext, .sd-delnote, button').forEach(n => n.remove());
    clone.querySelectorAll('img').forEach(img => img.replaceWith(document.createTextNode(img.alt || '')));
    return clone.textContent.replace(/\s+/g, ' ').trim();
  }
  function bodyText(el) {
    const body = el.querySelector(BODY);
    if (body) return collectText(body);
    const frags = el.querySelectorAll(FRAGS);
    if (frags.length) return [...frags].map(f => f.tagName === 'IMG' ? f.alt : collectText(f)).join('').replace(/\s+/g, ' ').trim();
    return '';
  }
  function authorOf(el) {
    return (el.dataset.sdLogin || el.querySelector('[data-a-user]')?.getAttribute('data-a-user') || el.getAttribute('data-a-user') || '').toLowerCase();
  }
  function isDeleted(el) {
    return !!el.querySelector(DELETED) || ['deleted', 'banned', 'timeout'].includes(el.dataset.sdState);
  }
  function isMention(el, text) {
    if (!text) return false;
    const low = text.toLowerCase();
    if (myLogin && authorOf(el) === myLogin) return false;
    if (myLogin && new RegExp(`(^|[^\\w])@?${myLogin}([^\\w]|$)`, 'i').test(text)) return true;
    return (S.twitch.highlightWords || []).some(w => { w = String(w).trim().toLowerCase(); return w && low.includes(w); });
  }

  function processLine(el) {
    if (!S || !S.twitch.enhanceNative) return;
    const deleted = isDeleted(el);
    if (!deleted) {
      const t = bodyText(el) || el.dataset.sdText || '';
      if (t) textOf.set(el, t);
    }
    if (!seen.has(el)) {
      seen.add(el);
      lineTime.set(el, Date.now());
      parity ^= 1;
      if (parity) el.classList.add('sd-alt');
      const t = textOf.get(el) || el.dataset.sdText || '';
      onNewLine(el, t);
      if (isMention(el, t)) {
        el.classList.add('sd-mention');
        if (Date.now() - bornAt > 4000 && !pinged.has(el)) {
          pinged.add(el);
          el.classList.add('sd-ping');
          send('mentionDing').catch(() => {});
        }
      }
    }
    if (el.dataset.sdUid) queueAge(el.dataset.sdUid);
    renderFlags(el);
    if (deleted && S.twitch.showDeleted && !el.querySelector('.sd-deltext')) {
      const text = textOf.get(el) || el.dataset.sdText;
      if (!text) return;
      const st = el.dataset.sdState;
      const span = document.createElement('span');
      span.className = 'sd-deltext';
      span.textContent = text;
      const note = document.createElement('span');
      note.className = 'sd-delnote';
      note.textContent = st === 'banned' ? '(бан)' : st === 'timeout' ? '(тайм-аут)' : '(видалено)';
      const ph = el.querySelector(DELETED);
      if (ph) { ph.before(span, note); }
      else {
        const body = el.querySelector(BODY) || el.querySelector('.chat-line__message-container') || el;
        body.append(span, note);
      }
      el.classList.add('sd-has-deltext');
    }
  }

  let queue = new Set();
  let qTimer = null;
  function enqueue(el) { queue.add(el); if (!qTimer) qTimer = setTimeout(flush, 40); }
  function flush() {
    qTimer = null;
    const list = queue; queue = new Set();
    for (const el of list) if (el.isConnected) processLine(el);
  }
  new MutationObserver((muts) => {
    for (const mu of muts) {
      const t = mu.target.nodeType === 1 ? mu.target : mu.target.parentElement;
      const line = t?.closest?.(LINE);
      if (line) enqueue(line);
      for (const n of mu.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(LINE)) enqueue(n);
        else n.querySelectorAll?.(LINE).forEach(enqueue);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-sd-state', 'data-sd-text'] });

  // ───────── кнопка і панель модератора ─────────
  const SHIELD = '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/></svg>';
  let host = null, root = null, drawer = null, toastEl = null, drawerOpen = false;

  function chatRoot() {
    const btns = document.querySelector('.chat-input__buttons-container');
    return btns?.closest('.stream-chat, .chat-shell, .chat-room, [class*="chat-room__content"], section') ||
      document.querySelector('.stream-chat, .chat-shell, .chat-room');
  }

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.dataset.sdShift = '1';
    host.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;left:0;top:0;width:0;height:0;overflow:hidden;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${SHADOW_CSS}</style><div class="drawer"></div><div class="toast"></div>`;
    drawer = root.querySelector('.drawer');
    toastEl = root.querySelector('.toast');
    document.documentElement.append(host);
    themeHost();
  }
  function themeEl(node) {
    if (!node || !S) return;
    const t = SD.themeVars(S);
    for (const [k, v] of Object.entries({ accent: t.accent, bg: t.bg, bg2: t.bg2, bg3: t.bg3, text: t.text, muted: t.muted })) node.style.setProperty('--' + k, v);
  }
  function themeHost() { themeEl(host); themeEl(cardHost); }
  function placeHost() {
    const r = chatRoot()?.getBoundingClientRect();
    if (!r || !host) return;
    // панель займає лише область повідомлень, поле вводу і кнопка «Мод» лишаються доступні
    const input = document.querySelector('.chat-input, [data-a-target="chat-input"]')?.closest('.chat-input') || document.querySelector('[data-a-target="chat-input"]');
    const it = input?.getBoundingClientRect();
    const bottom = it && it.top > r.top + 120 ? it.top : r.bottom;
    // заголовок чату з кнопкою «Мод» лишається відкритим — панель починається під ним
    const head = chatRoot()?.querySelector('.stream-chat-header, [data-a-target="chat-header"], .chat-room__header');
    const hb = head?.getBoundingClientRect();
    const topY = hb && hb.height > 20 && hb.bottom < bottom - 150 && hb.top >= r.top - 2 ? hb.bottom : r.top;
    const left = S?.twitch.modPanelPos === 'left';
    host.classList.toggle('left', left);
    if (left) {
      // панель стоїть зліва від чату (поверх плеєра), чат лишається відкритим
      const w = Math.max(260, Math.min(360, r.left - 10));
      Object.assign(host.style, { left: (r.left - w) + 'px', top: r.top + 'px', width: w + 'px', height: (r.bottom - r.top) + 'px' });
    } else {
      Object.assign(host.style, { left: r.left + 'px', top: topY + 'px', width: r.width + 'px', height: (bottom - topY) + 'px' });
    }
  }

  let toastTimer = null;
  function toast(text, opts = {}) {
    ensureHost(); placeHost();
    toastEl.className = 'toast show ' + (opts.kind || '');
    toastEl.replaceChildren(Object.assign(document.createElement('span'), { textContent: text }));
    if (opts.action) {
      const b = document.createElement('button');
      b.textContent = opts.action;
      b.onclick = () => { toastEl.className = 'toast'; opts.onAction(); };
      toastEl.append(b);
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.className = 'toast'; }, opts.ms || 3500);
  }

  // Кнопка «Мод» лежить поверх заголовка чату (position: fixed) і не вставляється в розмітку Twitch —
  // інакше вона зсуває кнопку балів каналу, і вікно нагород вилазить за край екрана.
  let modBtn = null;
  function ensureModButton() {
    document.querySelectorAll('.chat-input__buttons-container .sd-modbtn').forEach(b => b.remove());
    if (!S?.twitch.enhanceNative) { modBtn?.remove(); modBtn = null; return; }
    if (!modBtn || !modBtn.isConnected) {
      modBtn = document.createElement('button');
      modBtn.type = 'button';
      modBtn.dataset.sdShift = '1';
      modBtn.className = 'sd-modbtn sd-modbtn-float' + (modMode ? ' on' : '');
      modBtn.title = 'SideDeck: режим модератора (свайпи, клавіші) і мод-панель';
      modBtn.innerHTML = SHIELD + '<span>Мод</span>';
      modBtn.onclick = () => {
        if (!modMode) { setModMode(true); openDrawer(); }
        else if (drawerOpen) closeDrawer();
        else openDrawer();
      };
      document.documentElement.append(modBtn);
    }
    placeModButton();
  }
  function placeModButton() {
    if (!modBtn) return;
    const root = chatRoot();
    const r = root?.getBoundingClientRect();
    if (!r || r.width < 120 || r.height < 120 || document.fullscreenElement) { modBtn.style.display = 'none'; return; }
    const head = root.querySelector('.stream-chat-header, [data-a-target="chat-header"], .chat-room__header') || document.querySelector('.stream-chat-header');
    const hr = head?.getBoundingClientRect();
    const top = hr && hr.height > 20 && hr.top >= r.top - 2 && hr.top < r.top + 80 ? hr.top + (hr.height - 26) / 2 : r.top + 8;
    modBtn.style.display = '';
    modBtn.style.left = Math.round(r.left + 40) + 'px';
    modBtn.style.top = Math.round(top) + 'px';
  }
  window.addEventListener('resize', placeModButton);
  document.addEventListener('fullscreenchange', placeModButton);

  function setModMode(v) {
    modMode = v;
    chrome.storage.local.set({ modMode: v });
    document.documentElement.classList.toggle('sd-mod', v);
    document.querySelectorAll('.sd-modbtn').forEach(b => b.classList.toggle('on', v));
    if (!v) closeDrawer();
  }

  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
      else if (k === 'class') n.className = v;
      else if (k in n && typeof v !== 'string') n[k] = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  }
  const time = (ts) => new Date(ts).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  function fmtDuration(sec) {
    sec = Math.round(sec);
    if (sec < 60) return `${sec}с`;
    if (sec < 3600) { const m = Math.floor(sec / 60), s = sec % 60; return s ? `${m}хв ${s}с` : `${m}хв`; }
    const hh = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    if (hh >= 24) return '24год';
    return m ? `${hh}год ${m}хв` : `${hh}год`;
  }
  function addLog(text) { actionLog.unshift({ ts: Date.now(), text }); actionLog.length = Math.min(actionLog.length, 60); if (drawerOpen) renderLists(); }

  function openDrawer() {
    ensureHost(); placeHost();
    drawerOpen = true;
    drawer.classList.add('open');
    host.style.pointerEvents = 'none';
    renderDrawer();
  }
  function closeDrawer() {
    drawerOpen = false;
    drawer?.classList.remove('open');
    document.querySelectorAll('.sd-modbtn').forEach(b => b.classList.toggle('open', false));
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawerOpen) closeDrawer(); });

  let listsBox = null, logBox = null, tplBox = null, tplInp = null;

  function sendToChat(text, onlyInsert) {
    const input = document.querySelector('[data-a-target="chat-input"]');
    if (!input) { toast('Не знайшов поле вводу чату', { kind: 'err' }); return; }
    input.focus();
    document.execCommand('insertText', false, text);
    if (onlyInsert) return;
    setTimeout(() => {
      const btn = document.querySelector('[data-a-target="chat-send-button"]');
      if (btn) btn.click();
      else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    }, 60);
  }
  function renderTpls() {
    if (!tplBox) return;
    const list = S.twitch.templates || [];
    tplBox.replaceChildren(...(list.length ? list.map((t, i) => el('div', { class: 'tpl' },
      el('button', { class: 'tpl-text', title: t, on: { click: (e) => sendToChat(t, e.shiftKey) } }, t),
      el('button', { class: 'mini', title: 'Видалити', on: { click: () => saveTpls(list.filter((_, j) => j !== i)) } }, '✕'))) : [el('p', { class: 'hint' }, 'Шаблонів ще немає.')]));
  }
  async function saveTpls(list) {
    await SD.saveSettings({ twitch: { templates: list } });
    S = await SD.loadSettings();
    renderTpls();
  }
  function addTpl() {
    const v = tplInp.value.trim();
    if (!v) return;
    tplInp.value = '';
    saveTpls([...(S.twitch.templates || []), v]);
  }
  let drawerTab = 'main';
  async function renderDrawer() {
    const act = (fn, ok) => async () => { try { await fn(); if (ok) toast(ok, { kind: 'ok' }); } catch (e) { toast(e.message, { kind: 'err', ms: 6000 }); renderDrawer(); } };
    const sw = (checked, fn) => el('label', { class: 'sw' }, el('input', { type: 'checkbox', checked, on: { change: e => fn(e.target.checked) } }), el('i'));
    const tog = (label, checked, fn, extra) => el('div', { class: 'toggle' }, el('span', { class: 'tl' }, label), extra || null, sw(checked, fn));
    const saveTw = async (patch) => { await SD.saveSettings({ twitch: patch }); S = await SD.loadSettings(); };

    const TABS = [['main', 'Головне'], ['people', 'Люди'], ['mass', 'Масові'], ['filters', 'Фільтри'], ['log', 'Журнал']];
    const head = el('div', { class: 'head' }, el('span', { class: 'ic', innerHTML: SHIELD }), el('b', {}, 'Модерація · #' + channelLogin()), el('span', { class: 'grow' }),
      el('button', { class: 'mini', title: S.twitch.modPanelPos === 'left' ? 'Поставити поверх чату' : 'Поставити зліва від чату', on: { click: async () => {
        await saveTw({ modPanelPos: S.twitch.modPanelPos === 'left' ? 'over' : 'left' });
        placeHost(); renderDrawer();
      } } }, S.twitch.modPanelPos === 'left' ? '⇥' : '⇤'),
      el('button', { class: 'mini', title: 'Сховати (режим залишиться)', on: { click: closeDrawer } }, '✕'));
    const tabs = el('div', { class: 'tabs' }, ...TABS.map(([id, l]) => el('button', { class: 'tab' + (drawerTab === id ? ' sel' : ''), on: { click: () => { drawerTab = id; renderDrawer(); } } }, l)));
    const body = el('div', { class: 'body' });
    const add = (...xs) => body.append(...xs.flat().filter(x => x != null && x !== false));
    drawer.replaceChildren(head, tabs, body);
    listsBox = logBox = tplBox = feedBox = unbanBox = null;

    const { twitchAuth: ta } = await chrome.storage.local.get('twitchAuth');
    const missing = me && ta ? SD.TWITCH_SCOPES.filter(x => !(ta.scopes || []).includes(x)) : [];
    const authNote = !me ? el('div', { class: 'note warn' }, 'Увійди в Twitch: кнопка SideDeck на панелі Vivaldi → Налаштування → Twitch. Без входу дії модератора не працюють.')
      : missing.length ? el('div', { class: 'note warn' }, 'Для нових функцій потрібні додаткові дозволи — вийди і увійди в Twitch заново (SideDeck → Налаштування → Twitch).')
      : null;

    // причина за замовчуванням — спільна для свайпів, клавіш і картки
    const reasonChips = el('div', { class: 'chips' }, ...reasonsList().map(r => el('button', { class: 'chip' + (curReason() === r ? ' sel' : ''), on: { click: async () => { await saveTw({ reason: r }); renderDrawer(); } } }, r || 'без причини')));

    if (drawerTab === 'main') {
      let cs = null, shield = null, err = null;
      if (me) {
        try { const q = await ids(); cs = (await helix('GET', 'chat/settings', q))?.data?.[0] || null; } catch (e) { err = e.message; }
        try { shield = (await helix('GET', 'moderation/shield_mode', await ids()))?.data?.[0]?.is_active; } catch (_) {}
      }
      const slowSel = el('select', {}, ...[3, 5, 10, 20, 30, 60, 120].map(v => el('option', { value: v, selected: cs?.slow_mode_wait_time === v }, v + 'с')));
      const folSel = el('select', {}, ...[[0, 'будь-які'], [10, '10 хв'], [30, '30 хв'], [60, '1 год'], [1440, '1 день'], [10080, '1 тиждень']].map(([v, l]) => el('option', { value: v, selected: cs?.follower_mode_duration === v }, l)));
      const setCS = (patch) => act(async () => helix('PATCH', 'chat/settings', await ids(), patch))();
      let annColor = 'primary';
      const annText = el('textarea', { rows: 2, placeholder: 'Текст оголошення…', maxlength: 500 });
      const annColors = el('div', { class: 'colors' }, ...[['primary', 'var(--accent)'], ['blue', '#3d7eff'], ['green', '#00c878'], ['orange', '#ff9f1a'], ['purple', '#9b5cff']].map(([v, c]) => {
        const b = el('button', { class: v === annColor ? 'sel' : '', style: `background:${c}` });
        b.onclick = () => { annColor = v; [...annColors.children].forEach(x => x.classList.toggle('sel', x === b)); };
        return b;
      }));
      const soInp = el('input', { placeholder: 'нік каналу' });
      const clearBtn = el('button', { class: 'btn danger block' }, 'Очистити весь чат');
      clearBtn.onclick = () => {
        if (!clearBtn.dataset.armed) { clearBtn.dataset.armed = 1; clearBtn.textContent = 'Точно? Натисни ще раз'; setTimeout(() => { delete clearBtn.dataset.armed; clearBtn.textContent = 'Очистити весь чат'; }, 3000); return; }
        act(async () => helix('DELETE', 'moderation/chat', await ids()), 'Чат очищено')();
      };
      // «рейд-захист»: лише фоловери 10 хв + повільний 10с + щит, повторне натискання повертає як було
      const raidOn = !!(cs?.follower_mode && cs?.slow_mode && shield);
      const raidBtn = el('button', { class: 'btn block ' + (raidOn ? 'danger' : 'primary') }, raidOn ? '🛡 Вимкнути рейд-захист' : '🛡 Рейд-захист');
      raidBtn.onclick = act(async () => {
        const q = await ids();
        if (!raidOn) {
          await chrome.storage.local.set({ raidPrev: cs });
          await helix('PATCH', 'chat/settings', q, { follower_mode: true, follower_mode_duration: 10, slow_mode: true, slow_mode_wait_time: 10 });
          await helix('PUT', 'moderation/shield_mode', q, { is_active: true }).catch(() => {});
        } else {
          const { raidPrev: p } = await chrome.storage.local.get('raidPrev');
          await helix('PATCH', 'chat/settings', q, p ? { follower_mode: !!p.follower_mode, ...(p.follower_mode ? { follower_mode_duration: p.follower_mode_duration } : {}), slow_mode: !!p.slow_mode, ...(p.slow_mode ? { slow_mode_wait_time: p.slow_mode_wait_time } : {}) } : { follower_mode: false, slow_mode: false });
          await helix('PUT', 'moderation/shield_mode', q, { is_active: false }).catch(() => {});
        }
        renderDrawer();
      }, raidOn ? 'Рейд-захист вимкнено' : 'Рейд-захист увімкнено');
      listsBox = el('div', { class: 'list' });
      const loadBanned = act(async () => {
        const q = await ids();
        const j = await helix('GET', 'moderation/banned', { broadcaster_id: q.broadcaster_id, first: 100 });
        for (const b of j?.data || []) restrictions[b.user_login] = { until: b.expires_at ? Date.parse(b.expires_at) : null, userId: b.user_id };
        renderLists();
      });
      add(
        authNote || el('div', { class: 'note ok' }, `Ти: ${me.login}`),
        err ? el('div', { class: 'note warn' }, err) : null,
        tog('Режим модератора (свайпи і клавіші)', modMode, v => { setModMode(v); if (!v) closeDrawer(); }),
        el('h3', {}, 'Причина за замовчуванням'), reasonChips,
        el('h3', {}, 'Швидкі повідомлення'),
        tplBox = el('div', { class: 'tpls' }),
        el('div', { class: 'row' }, tplInp = el('input', { placeholder: 'Новий шаблон… (можна /команди)', on: { keydown: (e) => { if (e.key === 'Enter') addTpl(); } } }),
          el('button', { class: 'btn', on: { click: () => addTpl() } }, '+')),
        el('div', { class: 'hint' }, 'Клік — надіслати в чат. Shift+клік — лише вставити в поле вводу.'),
        el('h3', {}, 'Захист'), raidBtn,
        el('h3', {}, 'Режими чату'),
        tog('Повільний режим', !!cs?.slow_mode, v => setCS(v ? { slow_mode: true, slow_mode_wait_time: Number(slowSel.value) } : { slow_mode: false }), slowSel),
        tog('Лише фоловери', !!cs?.follower_mode, v => setCS(v ? { follower_mode: true, follower_mode_duration: Number(folSel.value) } : { follower_mode: false }), folSel),
        tog('Лише сабскрайбери', !!cs?.subscriber_mode, v => setCS({ subscriber_mode: v })),
        tog('Лише емоути', !!cs?.emote_mode, v => setCS({ emote_mode: v })),
        tog('Унікальні повідомлення', !!cs?.unique_chat_mode, v => setCS({ unique_chat_mode: v })),
        tog('🛡 Режим щита (Shield)', !!shield, v => act(async () => helix('PUT', 'moderation/shield_mode', await ids(), { is_active: v }), v ? 'Щит увімкнено' : 'Щит вимкнено')()),
        el('h3', {}, 'Оголошення'), annText, annColors,
        el('button', { class: 'btn primary block', on: { click: act(async () => {
          const t = annText.value.trim(); if (!t) throw new Error('Напиши текст оголошення');
          await helix('POST', 'chat/announcements', await ids(), { message: t, color: annColor }); annText.value = '';
        }, 'Оголошення надіслано') } }, 'Надіслати оголошення'),
        el('h3', {}, 'Шаут-аут'),
        el('div', { class: 'row' }, soInp, el('button', { class: 'btn', on: { click: act(async () => {
          const u = await userByLogin(soInp.value.trim().replace(/^@/, '').toLowerCase());
          const q = await ids();
          await helix('POST', 'chat/shoutouts', { from_broadcaster_id: q.broadcaster_id, to_broadcaster_id: u.id, moderator_id: 'me' });
          soInp.value = '';
        }, 'Шаут-аут надіслано') } }, 'Надіслати')),
        el('h3', {}, 'Обмежені користувачі'), listsBox,
        el('button', { class: 'btn block', on: { click: loadBanned } }, 'Завантажити список з Twitch'),
        el('h3', {}, 'Очищення'), clearBtn,
        el('h3', {}, 'Керування'),
        el('div', { class: 'legend' },
          el('div', {}, el('b', {}, '→ вправо: '), 'видалити → попередити → мут (1 с … 24 год) → бан'),
          el('div', {}, el('b', {}, '← вліво: '), 'зняти мут/бан → відповісти → закріпити'),
          el('div', {}, el('b', {}, 'Клавіші'), ' (наведи мишку на повідомлення): ', el('code', {}, 'T'), ' наступний крок покарання, ', el('code', {}, 'W'), ' попередити, ', el('code', {}, 'D'), ' видалити, ', el('code', {}, 'B'), ' бан, ', el('code', {}, 'U'), ' розбан, ', el('code', {}, 'R'), ' відповісти, ', el('code', {}, 'P'), ' закріпити, ', el('code', {}, 'I'), ' картка.'),
          el('div', {}, el('b', {}, 'Сходинки покарань: '), 'попередження → 1 хв → 10 хв → 1 год → 24 год → бан (рахуються за 30 днів).'),
          el('div', { class: 'hint' }, 'Клік по позначках біля ніка (🆕 🔗 ⚠ 📝) відкриває картку користувача.'))
      );
      renderLists(); renderTpls();
    }

    if (drawerTab === 'people') {
      feedBox = el('div', { class: 'list' });
      unbanBox = el('div', { class: 'list' });
      add(
        authNote,
        el('h3', {}, 'Нові фоловери'),
        tog('Сповіщення про нових фоловерів', !!S.twitch.followNotify, v => saveTw({ followNotify: v })),
        feedBox,
        el('h3', {}, 'Запити на розбан'),
        el('button', { class: 'btn block', on: { click: loadUnbanRequests } }, 'Оновити'),
        unbanBox
      );
      renderFeed();
      if (me) loadUnbanRequests();
    }

    if (drawerTab === 'mass') {
      const txt = el('input', { placeholder: 'Текст у повідомленні (необов’язково)' });
      const mins = el('select', {}, ...[[2, '2 хв'], [5, '5 хв'], [10, '10 хв'], [30, '30 хв']].map(([v, l]) => el('option', { value: v, selected: v === 5 }, l)));
      let onlyNew = true;
      const res = el('div', { class: 'list' });
      let found = [];
      const banBtn = el('button', { class: 'btn danger block', style: 'display:none' });
      const find = () => {
        found = massFind(txt.value.trim(), Number(mins.value), onlyNew);
        res.replaceChildren(...(found.length ? found.map(f => {
          const cb = el('input', { type: 'checkbox', checked: true, style: 'width:auto' });
          cb.onchange = () => { f.skip = !cb.checked; upd(); };
          const d = daysOld(f.uid);
          return el('label', { class: 'item' }, cb, el('span', { class: 'grow' }, el('b', {}, f.name), el('span', { class: 'hint' }, `${d != null ? ' · ' + d + ' дн.' : ''} · ${f.text.slice(0, 40)}`)));
        }) : [el('p', { class: 'hint' }, 'Нікого не знайдено.')]));
        upd();
      };
      const upd = () => {
        const n = found.filter(f => !f.skip).length;
        banBtn.style.display = n ? '' : 'none';
        banBtn.textContent = `Забанити ${n} (причина: ${curReason() || 'бот'})`;
        delete banBtn.dataset.armed;
      };
      banBtn.onclick = async () => {
        if (!banBtn.dataset.armed) { banBtn.dataset.armed = 1; banBtn.textContent = 'Точно? Натисни ще раз'; return; }
        const list = found.filter(f => !f.skip);
        banBtn.disabled = true;
        let ok = 0;
        for (const f of list) {
          banBtn.textContent = `Баню… ${ok}/${list.length}`;
          try { await restrictUser(f.login, f.uid, f.name, 0, curReason() || 'бот'); ok++; } catch (_) {}
          await new Promise(r => setTimeout(r, 350));
        }
        banBtn.disabled = false;
        toast(`Забанено: ${ok} з ${list.length}`, { kind: 'ok' });
        find();
      };
      add(
        authNote,
        el('div', { class: 'hint' }, 'Для бот-рейдів: знайди всіх, хто писав останні хвилини, і забань разом. Модератори, VIP і стрімер не потрапляють у список.'),
        el('h3', {}, 'Кого шукаємо'),
        txt,
        el('div', { class: 'row', style: 'margin-top:6px;align-items:center' }, el('span', { class: 'hint' }, 'За останні'), mins),
        tog('Лише нові акаунти (до 7 днів)', onlyNew, v => { onlyNew = v; }),
        el('button', { class: 'btn primary block', on: { click: find } }, 'Знайти'),
        res, banBtn
      );
    }

    if (drawerTab === 'filters') {
      const pInp = el('input', { placeholder: 'слово або фраза' });
      let isRe = false;
      const actSel = el('select', {}, el('option', { value: 'mark' }, 'лише підсвітити'), el('option', { value: 'delete' }, 'видаляти'), el('option', { value: 'timeout' }, 'мут 10 хв'), el('option', { value: 'ban' }, 'бан'));
      const list = el('div', { class: 'list' });
      const draw = () => list.replaceChildren(...((S.twitch.filters || []).length ? S.twitch.filters.map((f, i) => el('div', { class: 'item' },
        el('span', { class: 'grow' }, el('b', {}, f.p), el('span', { class: 'hint' }, ` · ${f.re ? 'шаблон · ' : ''}${{ mark: 'підсвітити', delete: 'видаляти', timeout: 'мут 10 хв', ban: 'бан' }[f.act] || 'підсвітити'}`)),
        el('button', { class: 'mini', on: { click: async () => { await saveTw({ filters: S.twitch.filters.filter((_, j) => j !== i) }); draw(); } } }, '✕'))) : [el('p', { class: 'hint' }, 'Фільтрів ще немає.')]));
      const addFilter = async () => {
        const p = pInp.value.trim(); if (!p) return;
        if (isRe) { try { new RegExp(p); } catch (_) { toast('Неправильний шаблон', { kind: 'err' }); return; } }
        await saveTw({ filters: [...(S.twitch.filters || []), { p, re: isRe, act: actSel.value, d: 600 }] });
        pInp.value = ''; draw();
      };
      pInp.addEventListener('keydown', e => { if (e.key === 'Enter') addFilter(); });
      const rInp = el('input', { placeholder: 'нова причина' });
      const reasonsBox = el('div', { class: 'chips' });
      const drawR = () => reasonsBox.replaceChildren(...(S.twitch.reasons || []).map((r, i) => el('span', { class: 'chip' }, r, el('button', { class: 'x', on: { click: async () => { await saveTw({ reasons: S.twitch.reasons.filter((_, j) => j !== i) }); drawR(); } } }, '×'))));
      add(
        el('h3', {}, 'Фільтри слів'),
        el('div', { class: 'hint' }, 'Повідомлення зі збігом підсвічуються 🚩 і дзвонять. Автодії (видалити, мут, бан) спрацьовують лише в режимі модератора.'),
        list,
        el('div', { class: 'row', style: 'margin-top:6px' }, pInp, actSel),
        tog('Це шаблон (regex)', false, v => { isRe = v; }),
        el('button', { class: 'btn primary block', on: { click: addFilter } }, 'Додати фільтр'),
        tog('Звук при спрацюванні', !!S.twitch.filterSound, v => saveTw({ filterSound: v })),
        el('h3', {}, 'Позначки біля ніка'),
        tog('Показувати позначки (🆕 🔗 КАПС ×N ⚠ 📝)', !!S.twitch.showFlags, async v => { await saveTw({ showFlags: v }); refreshFlagsAll(); }),
        el('h3', {}, 'Причини'),
        reasonsBox,
        el('div', { class: 'row', style: 'margin-top:6px' }, rInp, el('button', { class: 'btn', on: { click: async () => { const v = rInp.value.trim(); if (!v) return; await saveTw({ reasons: [...(S.twitch.reasons || []), v] }); rInp.value = ''; drawR(); } } }, '+'))
      );
      draw(); drawR();
    }

    if (drawerTab === 'log') {
      logBox = el('div', { class: 'log big' });
      add(el('div', { class: 'hint' }, 'Твої дії і дії інших модераторів (наживо, якщо є дозволи).'), logBox);
      renderFeed();
    }
  }
  function renderLists() {
    if (!listsBox) { renderFeed(); return; }
    const now = Date.now();
    const items = Object.entries(restrictions).filter(([, r]) => r.until == null || r.until > now);
    listsBox.replaceChildren(...(items.length ? items.map(([l, r]) => el('div', { class: 'item' },
      el('span', { class: 'grow' }, el('b', {}, l), el('span', { class: 'hint' }, r.until ? ` · до ${time(r.until)}` : ' · бан')),
      el('button', { class: 'btn', on: { click: () => unban(l, r.userId) } }, r.until ? 'Зняти мут' : 'Розбан'))) : [el('p', { class: 'hint' }, 'Поки нікого.')]));
    renderFeed();
  }

  // ───────── дії ─────────
  async function userIdOf(line) {
    if (line.dataset.sdUid) return line.dataset.sdUid;
    return (await userByLogin(authorOf(line))).id;
  }
  async function unban(login, userId) {
    try {
      const id = userId || (await userByLogin(login)).id;
      await helix('DELETE', 'moderation/bans', { ...(await ids()), user_id: id });
      delete restrictions[login];
      addLog(`${login}: знято обмеження`);
      toast(`${login}: обмеження знято`, { kind: 'ok' });
      if (drawerOpen) renderLists();
    } catch (e) { toast(e.message, { kind: 'err', ms: 6000 }); }
  }
  async function restrictUser(login, uid, name, sec, reason) {
    reason = reason ?? curReason();
    uid = uid || (await userByLogin(login)).id;
    await helix('POST', 'moderation/bans', await ids(), { data: { user_id: uid, ...(sec ? { duration: Math.round(sec) } : {}), ...(reason ? { reason } : {}) } });
    restrictions[login] = { until: sec ? Date.now() + sec * 1000 : null, userId: uid };
    const what = sec ? 'мут ' + fmtDuration(sec) : 'бан';
    addLog(`${name || login}: ${what}${reason ? ' · ' + reason : ''}`);
    recordHist(login, sec ? 'timeout' : 'ban', sec, reason);
    toast(`${name || login}: ${what}${reason ? ' (' + reason + ')' : ''}`, { kind: 'ok', action: 'Скасувати', onAction: () => unban(login, uid), ms: (S.twitch.undoSeconds || 6) * 1000 });
  }
  function restrict(line, sec, reason) {
    const login = authorOf(line);
    return restrictUser(login, line.dataset.sdUid, line.dataset.sdName || login, sec, reason);
  }
  function replyTo(line) {
    const id = line.dataset.sdId;
    const name = line.dataset.sdName || authorOf(line);
    let done = false;
    const onRes = (e) => {
      let d = {}; try { d = JSON.parse(e.detail); } catch (_) {}
      if (d.id === id && d.ok) done = true;
    };
    window.addEventListener('sd-reply-result', onRes);
    window.dispatchEvent(new CustomEvent('sd-reply', { detail: id || '' }));
    setTimeout(() => {
      window.removeEventListener('sd-reply-result', onRes);
      if (done) return;
      // запасний варіант: кнопка «Відповісти» з меню Twitch або @нік у полі вводу
      line.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      line.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      setTimeout(() => {
        const btn = line.querySelector('button[aria-label*="eply" i], button[aria-label*="ідпов" i], button[aria-label*="твет" i], [data-test-selector*="reply" i] button, button[data-a-target*="reply" i]');
        if (btn) { btn.click(); return; }
        const input = document.querySelector('[data-a-target="chat-input"]');
        if (input) { input.focus(); document.execCommand('insertText', false, `@${name} `); }
      }, 60);
    }, 120);
  }

  async function runAction(act, line) {
    try {
      switch (act.kind) {
        case 'reply': replyTo(line); break;
        case 'delete': {
          if (!line.dataset.sdId) throw new Error('Не вдалося визначити id повідомлення');
          await helix('DELETE', 'moderation/chat', { ...(await ids()), message_id: line.dataset.sdId });
          addLog(`Видалено повідомлення ${line.dataset.sdName || authorOf(line)}`);
          toast('Повідомлення видалено', { kind: 'ok' });
          break;
        }
        case 'timeout': await restrict(line, act.sec); break;
        case 'ban': await restrict(line, 0); break;
        case 'unban': await unban(authorOf(line), line.dataset.sdUid); break;
        case 'warn': await warnUser(authorOf(line), line.dataset.sdUid, line.dataset.sdName); break;
        case 'pin': {
          if (!line.dataset.sdId) throw new Error('Не вдалося визначити id повідомлення');
          await helix('PUT', 'chat/pins', { ...(await ids()), message_id: line.dataset.sdId });
          addLog(`Закріплено повідомлення ${line.dataset.sdName || authorOf(line)}`);
          toast('Повідомлення закріплено', { kind: 'ok' });
          break;
        }
      }
    } catch (e) { toast(e.message, { kind: 'err', ms: 6000 }); }
  }

  // ───────── історія покарань, причини, ескалація ─────────
  let hist = {};   // modHist: { [канал]: { [login]: [{ t, k, d, r }] } }
  let notes = {};  // userNotes: { [login]: текст }
  chrome.storage.local.get(['modHist', 'userNotes']).then(r => { hist = r.modHist || {}; notes = r.userNotes || {}; });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.modHist) { hist = ch.modHist.newValue || {}; refreshFlagsAll(); }
    if (ch.userNotes) { notes = ch.userNotes.newValue || {}; refreshFlagsAll(); }
  });
  const LADDER = [{ k: 'warn' }, { k: 'timeout', d: 60 }, { k: 'timeout', d: 600 }, { k: 'timeout', d: 3600 }, { k: 'timeout', d: 86400 }, { k: 'ban' }];
  const userHist = (login) => (hist[channelLogin()] || {})[login] || [];
  function strikes(login) {
    const since = Date.now() - 30 * 864e5;
    return userHist(login).filter(x => x.t > since && ['warn', 'timeout', 'ban'].includes(x.k)).length;
  }
  const nextStep = (login) => LADDER[Math.min(strikes(login), LADDER.length - 1)];
  const stepLabel = (st) => st.k === 'warn' ? 'попередження' : st.k === 'ban' ? 'бан' : 'мут ' + fmtDuration(st.d);
  const curReason = () => S.twitch.reason || '';
  const reasonsList = () => ['', ...(S.twitch.reasons || [])];
  async function recordHist(login, k, d, r) {
    const ch = channelLogin();
    const all = (await chrome.storage.local.get('modHist')).modHist || {};
    all[ch] = all[ch] || {};
    all[ch][login] = (all[ch][login] || []).concat({ t: Date.now(), k, d: d || 0, r: r || '' }).slice(-30);
    hist = all;
    await chrome.storage.local.set({ modHist: all });
  }
  async function warnUser(login, uid, name, reason) {
    reason = reason || curReason() || 'Порушення правил чату';
    uid = uid || (await userByLogin(login)).id;
    await helix('POST', 'moderation/warnings', await ids(), { data: { user_id: uid, reason } });
    addLog(`${name || login}: попередження · ${reason}`);
    recordHist(login, 'warn', 0, reason);
    toast(`${name || login}: попередження надіслано`, { kind: 'ok' });
  }
  function applyStep(login, uid, name, st, reason) {
    if (st.k === 'warn') return warnUser(login, uid, name, reason);
    return restrictUser(login, uid, name, st.k === 'ban' ? 0 : st.d, reason);
  }

  // ───────── позначки біля ніка ─────────
  const ageCache = {};   // userId -> дата створення акаунта (мс)
  let ageQueue = new Set(), ageTimer = null;
  function queueAge(uid) {
    if (!me || !S.twitch.showFlags || !uid || uid in ageCache) return;
    ageCache[uid] = null;
    ageQueue.add(uid);
    if (!ageTimer) ageTimer = setTimeout(flushAges, 700);
  }
  async function flushAges() {
    ageTimer = null;
    const batch = [...ageQueue].slice(0, 100);
    batch.forEach(i => ageQueue.delete(i));
    if (!batch.length) return;
    const q = new URLSearchParams();
    batch.forEach(i => q.append('id', i));
    try {
      const j = await helix('GET', 'users?' + q.toString());
      for (const u of j?.data || []) ageCache[u.id] = Date.parse(u.created_at);
      for (const id of batch) document.querySelectorAll(`[data-sd-uid="${id}"]`).forEach(renderFlags);
    } catch (_) {}
    if (ageQueue.size) ageTimer = setTimeout(flushAges, 700);
  }
  const daysOld = (uid) => { const c = ageCache[uid]; return c ? Math.floor((Date.now() - c) / 864e5) : null; };
  const LINK_RE = /https?:\/\/|www\.|\b[\w-]+\.(com|ru|net|org|ua|xyz|tv|gg|io|me|ly|shop|site|online|cc|to)\b/i;

  function renderFlags(line) {
    if (!S?.twitch.showFlags) { line.querySelector('.sd-flags')?.remove(); return; }
    const login = authorOf(line);
    if (!login) return;
    const text = textOf.get(line) || line.dataset.sdText || '';
    const chips = [];
    const days = daysOld(line.dataset.sdUid);
    if (days != null && days < 30) chips.push(['age' + (days < 7 ? ' hot' : ''), `🆕${days < 1 ? '<1' : days}д`, `Акаунту ${days < 1 ? 'менше доби' : days + ' дн.'}`]);
    if (LINK_RE.test(text)) chips.push(['link', '🔗', 'Є посилання']);
    const letters = text.replace(/[^A-Za-zА-Яа-яІіЇїЄєҐґ]/g, '');
    if (letters.length >= 8 && letters.replace(/[^A-ZА-ЯІЇЄҐ]/g, '').length / letters.length > 0.7) chips.push(['caps', 'КАПС', 'Майже все великими літерами']);
    const rep = repOf.get(line);
    if (rep > 1) chips.push(['rep', '×' + rep, `Пише те саме вже ${rep}-й раз`]);
    const st = strikes(login);
    if (st) chips.push(['strike', '⚠' + st, `Покарань за 30 днів: ${st}. Наступне: ${stepLabel(nextStep(login))}`]);
    if (notes[login]) chips.push(['note', '📝', notes[login]]);
    if (line.classList.contains('sd-filtered')) chips.push(['filter', '🚩', 'Спрацював фільтр']);
    let box = line.querySelector('.sd-flags');
    if (!chips.length) { box?.remove(); return; }
    const sig = chips.map(c => c[1] + c[2]).join('|');
    if (box && box.dataset.sig === sig) return;
    if (!box) {
      box = document.createElement('span');
      box.className = 'sd-flags';
      box.title = 'Картка користувача';
      box.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); openCard(line); });
      const nameEl = line.querySelector('.chat-author__display-name, [data-a-target="chat-message-username"]');
      const anchor = nameEl?.closest('.chat-line__username-container, .chat-line__username, [data-a-target="chat-message-username"]') || nameEl;
      if (anchor) anchor.before(box); else line.prepend(box);
    }
    box.dataset.sig = sig;
    box.replaceChildren(...chips.map(([c, t, title]) => Object.assign(document.createElement('span'), { className: 'sd-flag ' + c, textContent: t, title })));
  }
  function refreshFlags(login) { document.querySelectorAll(LINE).forEach(l => { if (authorOf(l) === login) renderFlags(l); }); }
  function refreshFlagsAll() { if (S) document.querySelectorAll(LINE).forEach(renderFlags); }

  // ───────── фільтри і нові рядки ─────────
  function matchFilter(text) {
    for (const f of S.twitch.filters || []) {
      try {
        const ok = f.re ? new RegExp(f.p, 'i').test(text) : text.toLowerCase().includes(String(f.p).toLowerCase());
        if (ok && f.p) return f;
      } catch (_) {}
    }
    return null;
  }
  function onNewLine(line, text) {
    const login = authorOf(line);
    if (!login) return;
    const norm = text.toLowerCase().replace(/\s+/g, ' ').trim();
    if (norm) {
      const m = repeats[login] = repeats[login] || {};
      m[norm] = (m[norm] || 0) + 1;
      repOf.set(line, m[norm]);
    }
    const fresh = Date.now() - bornAt > 4000;
    const f = text && login !== myLogin ? matchFilter(text) : null;
    if (!f) return;
    line.classList.add('sd-filtered');
    if (!fresh) return;
    if (S.twitch.filterSound) send('mentionDing', { kind: 'filter', text: `Фільтр «${f.p}» спрацював у ${login} 🚩` }).catch(() => {});
    if (f.act && f.act !== 'mark' && modMode && me) {
      const name = line.dataset.sdName || login;
      const why = 'фільтр: ' + f.p;
      if (f.act === 'delete' && line.dataset.sdId) {
        ids().then(q => helix('DELETE', 'moderation/chat', { ...q, message_id: line.dataset.sdId }))
          .then(() => addLog(`Авто: видалено ${name} (${why})`)).catch(e => toast(e.message, { kind: 'err' }));
      } else if (f.act === 'timeout') restrictUser(login, line.dataset.sdUid, name, f.d || 600, why).catch(e => toast(e.message, { kind: 'err' }));
      else if (f.act === 'ban') restrictUser(login, line.dataset.sdUid, name, 0, why).catch(e => toast(e.message, { kind: 'err' }));
    }
  }

  // ───────── картка користувача ─────────
  let cardHost = null, cardRoot = null;
  function ensureCardHost() {
    if (cardHost && cardHost.isConnected) return;
    cardHost = document.createElement('div');
    cardHost.dataset.sdShift = '1';
    cardHost.style.cssText = 'position:fixed;z-index:10000;left:0;top:0;width:330px;display:none;';
    cardRoot = cardHost.attachShadow({ mode: 'open' });
    cardRoot.innerHTML = `<style>${SHADOW_CSS}</style><div class="card"></div>`;
    document.documentElement.append(cardHost);
    themeEl(cardHost);
    document.addEventListener('pointerdown', (e) => { if (cardHost.style.display !== 'none' && !e.composedPath().includes(cardHost)) closeCard(); }, true);
  }
  function closeCard() { if (cardHost) cardHost.style.display = 'none'; }

  async function openCard(line) {
    ensureCardHost();
    const card = cardRoot.querySelector('.card');
    const login = authorOf(line);
    const name = line.dataset.sdName || login;
    let uid = line.dataset.sdUid;
    const msgs = [...document.querySelectorAll(LINE)].filter(l => authorOf(l) === login)
      .map(l => ({ t: lineTime.get(l), text: textOf.get(l) || l.dataset.sdText || '', del: isDeleted(l) })).slice(-25).reverse();
    const hl = userHist(login).slice().reverse();
    const st = nextStep(login);
    const reasonSel = el('select', {}, ...reasonsList().map(r => el('option', { value: r, selected: r === curReason() }, r || 'без причини')));
    const noteTa = el('textarea', { rows: 2, placeholder: 'Нотатка про користувача (бачиш лише ти)…' });
    noteTa.value = notes[login] || '';
    noteTa.onchange = async () => {
      const all = (await chrome.storage.local.get('userNotes')).userNotes || {};
      if (noteTa.value.trim()) all[login] = noteTa.value.trim(); else delete all[login];
      await chrome.storage.local.set({ userNotes: all });
      toast('Нотатку збережено', { kind: 'ok' });
    };
    const info = el('div', { class: 'hint' }, me ? 'Завантажую дані…' : 'Увійди в Twitch, щоб бачити вік акаунта і фоловінг');
    const ava = el('div', { class: 'ava' }, (name || '?')[0].toUpperCase());
    const run = (fn) => async () => { try { await fn(); closeCard(); } catch (e) { toast(e.message, { kind: 'err', ms: 6000 }); } };
    const B = (label, fn, cls = '') => el('button', { class: 'btn ' + cls, on: { click: run(fn) } }, label);
    const kname = { warn: 'попередження', timeout: 'мут', ban: 'бан', delete: 'видалення' };
    card.replaceChildren(
      el('div', { class: 'head' }, ava, el('div', { class: 'grow' }, el('b', {}, name), el('div', { class: 'hint' }, '@' + login)),
        el('button', { class: 'mini', title: 'Закрити', on: { click: closeCard } }, '✕')),
      el('div', { class: 'body' },
        info,
        el('div', { class: 'row', style: 'margin:8px 0;align-items:center' }, el('span', { class: 'hint' }, 'Причина:'), reasonSel),
        el('div', { class: 'acts' },
          B(`Далі: ${stepLabel(st)}`, () => applyStep(login, uid, name, st, reasonSel.value), 'primary'),
          B('⚠ Попередити', () => warnUser(login, uid, name, reasonSel.value)),
          ...[[60, '1хв'], [600, '10хв'], [3600, '1год'], [86400, '24год']].map(([s, l]) => B(l, () => restrictUser(login, uid, name, s, reasonSel.value))),
          B('Бан', () => restrictUser(login, uid, name, 0, reasonSel.value), 'danger'),
          B('Розбан', () => unban(login, uid)),
          B('↩ Відповісти', () => replyTo(line))),
        el('h3', {}, 'Нотатка'), noteTa,
        el('h3', {}, `Покарання тут (${hl.length})`),
        el('div', { class: 'log' }, ...(hl.length ? hl.map(x => el('div', {}, el('span', { class: 'hint' }, new Date(x.t).toLocaleDateString('uk-UA') + ' '), kname[x.k] || x.k, x.d ? ' ' + fmtDuration(x.d) : '', x.r ? ' · ' + x.r : '')) : [el('p', { class: 'hint' }, 'Чисто.')])),
        el('h3', {}, `Повідомлення в цьому чаті (${msgs.length})`),
        el('div', { class: 'log' }, ...(msgs.length ? msgs.map(m => el('div', { class: m.del ? 'del' : '' }, el('span', { class: 'hint' }, (m.t ? time(m.t) : '') + ' '), m.text)) : [el('p', { class: 'hint' }, '—')])),
        el('a', { class: 'link', href: 'https://www.twitch.tv/' + login, target: '_blank' }, 'Профіль на Twitch ↗'))
    );
    cardHost.style.display = 'block';
    const r = line.getBoundingClientRect();
    const left = r.left > 350 ? r.left - 340 : Math.min(r.right + 10, innerWidth - 340);
    cardHost.style.left = Math.max(8, left) + 'px';
    cardHost.style.top = Math.max(8, Math.min(r.top - 40, innerHeight - Math.min(card.offsetHeight, innerHeight * 0.8) - 8)) + 'px';
    if (!me) return;
    try {
      const u = await userByLogin(login);
      uid = uid || u.id;
      if (u.profile_image_url) ava.replaceChildren(el('img', { src: u.profile_image_url, alt: '' }));
      const c = Date.parse(u.created_at);
      const d = Math.floor((Date.now() - c) / 864e5);
      let fol = '';
      try {
        const f = await helix('GET', 'channels/followers', { broadcaster_id: await broadcasterId(), user_id: u.id });
        const fa = f?.data?.[0]?.followed_at;
        fol = fa ? `фоловить з ${new Date(fa).toLocaleDateString('uk-UA')}` : 'не фоловить';
      } catch (_) { fol = ''; }
      info.textContent = `Акаунт від ${new Date(c).toLocaleDateString('uk-UA')} (${d} дн.)${fol ? ' · ' + fol : ''}`;
    } catch (e) { info.textContent = e.message; }
  }

  // ───────── гарячі клавіші ─────────
  let hoverLine = null;
  document.addEventListener('mouseover', (e) => { const l = e.target.closest?.(LINE); if (l) hoverLine = l; }, true);
  document.addEventListener('mouseout', (e) => { if (hoverLine && !hoverLine.contains(e.relatedTarget)) hoverLine = null; }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeCard();
    if (!modMode || !hoverLine || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return;
    const k = { KeyD: 'delete', KeyT: 'step', KeyB: 'ban', KeyR: 'reply', KeyW: 'warn', KeyI: 'card', KeyU: 'unban', KeyP: 'pin' }[e.code];
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    const line = hoverLine;
    line.classList.remove('sd-flash'); void line.offsetWidth; line.classList.add('sd-flash');
    const login = authorOf(line);
    if (k === 'card') { openCard(line); return; }
    if (k === 'step') { applyStep(login, line.dataset.sdUid, line.dataset.sdName || login, nextStep(login)).catch(er => toast(er.message, { kind: 'err', ms: 6000 })); return; }
    runAction({ kind: k }, line);
  }, true);

  // ───────── масові дії ─────────
  function isPrivileged(line) {
    return !!line.querySelector('img[alt*="Moderator" i], img[alt*="Broadcaster" i], img[alt*="VIP" i], img[alt*="Модератор" i], img[alt*="Мовник" i], img[alt*="Стример" i]');
  }
  function massFind(text, minutes, onlyNew) {
    const since = Date.now() - minutes * 60000;
    const found = new Map();
    for (const l of document.querySelectorAll(LINE)) {
      const t = lineTime.get(l) || 0;
      if (t < since) continue;
      const login = authorOf(l);
      if (!login || login === myLogin || isPrivileged(l)) continue;
      const tx = (textOf.get(l) || l.dataset.sdText || '').toLowerCase();
      if (text && !tx.includes(text.toLowerCase())) continue;
      if (onlyNew) { const d = daysOld(l.dataset.sdUid); if (d == null || d >= 7) continue; }
      if (!found.has(login)) found.set(login, { login, uid: l.dataset.sdUid, name: l.dataset.sdName || login, text: tx });
    }
    return [...found.values()];
  }

  // ───────── живі події (EventSub) ─────────
  let feed = [];
  send('modFeed').then(r => { feed = r || []; }).catch(() => {});
  chrome.runtime.onMessage.addListener((m) => {
    if (m?.type !== 'sdEvent') return;
    feed.unshift(m.item);
    feed = feed.slice(0, 120);
    if (drawerOpen) renderFeed();
  });
  let lastWatch = '';
  setInterval(() => {
    const ch = me && S?.twitch.enhanceNative ? channelLogin() : '';
    const bad = ['directory', 'settings', 'videos', 'search', 'downloads', 'subscriptions', 'inventory', 'wallet', 'drops'];
    const login = bad.includes(ch) ? '' : ch;
    if (login !== lastWatch) { lastWatch = login; send('esWatch', { login }).catch(() => {}); }
  }, 2000);

  let feedBox = null, unbanBox = null;
  function renderFeed() {
    const ch = channelLogin();
    const timeAgo = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'щойно' : m < 60 ? `${m} хв тому` : time(t); };
    if (feedBox) {
      const follows = feed.filter(x => x.kind === 'follow' && x.ch === ch).slice(0, 40);
      feedBox.replaceChildren(...(follows.length ? follows.map(f => {
        const d = daysOld(f.uid);
        if (d == null) queueAge(f.uid);
        return el('div', { class: 'item' },
          el('span', { class: 'grow' }, el('b', {}, f.name), el('span', { class: 'hint' }, ` · ${timeAgo(f.at)}${d != null ? ` · акаунту ${d} дн.` : ''}`)),
          el('div', { class: 'row' },
            el('button', { class: 'btn', title: 'Офіційне попередження Twitch: людина мусить його підтвердити, щоб писати', on: { click: () => warnUser(f.login, f.uid, f.name, S.twitch.followWarnText || 'Підозра на бота').catch(e => toast(e.message, { kind: 'err' })) } }, '⚠ Warn'),
            el('button', { class: 'btn danger', on: { click: () => restrictUser(f.login, f.uid, f.name, 0, 'бот').catch(e => toast(e.message, { kind: 'err' })) } }, 'Бан: бот')));
      }) : [el('p', { class: 'hint' }, 'Поки нових фоловерів не було (показуються з моменту відкриття сторінки).')]));
    }
    if (logBox) {
      const AN = { ban: 'бан', timeout: 'мут', unban: 'розбан', untimeout: 'зняв мут', delete: 'видалив повідомлення', warn: 'попередив', clear: 'очистив чат', slow: 'повільний режим', slowoff: 'вимкнув повільний', followers: 'лише фоловери', followersoff: 'вимкнув «лише фоловери»', subscribers: 'лише саби', subscribersoff: 'вимкнув «лише саби»', emoteonly: 'лише емоути', emoteonlyoff: 'вимкнув «лише емоути»', uniquechat: 'унікальні', uniquechatoff: 'вимкнув «унікальні»', mod: 'дав модерку', unmod: 'забрав модерку', vip: 'дав VIP', unvip: 'забрав VIP', raid: 'рейд', approve_unban_request: 'прийняв розбан', deny_unban_request: 'відхилив розбан' };
      const mods = feed.filter(x => x.kind === 'mod' && x.ch === ch).map(x => ({ ts: x.at, text: `${x.mod}: ${AN[x.action] || x.action}${x.target ? ' → ' + x.target : ''}${x.until ? ' до ' + time(x.until) : ''}${x.reason ? ' · ' + x.reason : ''}`, other: true }));
      const all = [...actionLog.map(a => ({ ...a, other: false })), ...mods].sort((a, b) => b.ts - a.ts).slice(0, 80);
      logBox.replaceChildren(...(all.length ? all.map(a => el('div', { class: a.other ? 'other' : '' }, el('span', { class: 'hint' }, time(a.ts) + ' '), a.text)) : [el('p', { class: 'hint' }, 'Поки порожньо.')]));
    }
  }
  async function loadUnbanRequests() {
    if (!unbanBox) return;
    unbanBox.replaceChildren(el('p', { class: 'hint' }, 'Завантажую…'));
    try {
      const j = await helix('GET', 'moderation/unban_requests', { ...(await ids()), status: 'pending', first: 50 });
      const list = j?.data || [];
      unbanBox.replaceChildren(...(list.length ? list.map(r => {
        const res = el('input', { placeholder: 'Відповідь (необов’язково)' });
        const resolve = (status) => async () => {
          try {
            await helix('PATCH', 'moderation/unban_requests', { ...(await ids()), unban_request_id: r.id, status, resolution_text: res.value.trim() });
            addLog(`Запит на розбан ${r.user_login}: ${status === 'approved' ? 'прийнято' : 'відхилено'}`);
            toast(status === 'approved' ? `${r.user_name} розбанено` : 'Запит відхилено', { kind: 'ok' });
            loadUnbanRequests();
          } catch (e) { toast(e.message, { kind: 'err', ms: 6000 }); }
        };
        return el('div', { class: 'req' },
          el('div', {}, el('b', {}, r.user_name), el('span', { class: 'hint' }, ' · ' + new Date(r.created_at).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))),
          el('div', { class: 'quote' }, r.text || '—'),
          res,
          el('div', { class: 'row' }, el('button', { class: 'btn primary', on: { click: resolve('approved') } }, 'Розбанити'), el('button', { class: 'btn danger', on: { click: resolve('denied') } }, 'Відхилити')));
      }) : [el('p', { class: 'hint' }, 'Немає запитів на розбан.')]));
    } catch (e) { unbanBox.replaceChildren(el('p', { class: 'hint' }, e.message)); }
  }

  // ───────── свайп-жести ─────────
  function snapDuration(sec) {
    if (sec < 60) return Math.max(1, Math.round(sec));
    if (sec < 300) return Math.round(sec / 5) * 5;
    if (sec < 3600) return Math.round(sec / 60) * 60;
    if (sec < 4 * 3600) return Math.round(sec / 300) * 300;
    return Math.min(86400, Math.round(sec / 900) * 900);
  }
  function mix(a, b, t) {
    const pa = a.match(/\w\w/g).map(x => parseInt(x, 16)), pb = b.match(/\w\w/g).map(x => parseInt(x, 16));
    return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('');
  }
  function isRestricted(line) {
    const r = restrictions[authorOf(line)];
    if (r && (r.until == null || r.until > Date.now())) return r;
    if (['banned', 'timeout'].includes(line.dataset.sdState)) return { until: line.dataset.sdState === 'timeout' ? Date.now() + 1 : null };
    return null;
  }
  function actionFor(dx, w, line) {
    const f = Math.abs(dx) / w;
    if (f < 0.12) return { kind: 'none' };
    const reply = { kind: 'reply', label: '↩ Відповісти', color: '#3d8bff' };
    const pin = { kind: 'pin', label: '📌 Закріпити', color: '#a66bff' };
    if (dx > 0) {
      if (f < 0.24) return { kind: 'delete', label: '🗑 Видалити', color: '#ff9f43' };
      if (f < 0.36) return { kind: 'warn', label: '⚠ Попередити', color: '#e6a100' };
      if (f < 0.86) {
        const t = (f - 0.36) / 0.50;
        const sec = snapDuration(Math.exp(t * Math.log(86400)));
        return { kind: 'timeout', sec, label: '⏱ Мут · ' + fmtDuration(sec), color: mix('#ffc94d', '#ff4b2b', t) };
      }
      return { kind: 'ban', label: '⛔ Бан', color: '#ff1f4b' };
    }
    const r = isRestricted(line);
    if (r) {
      if (f < 0.32) return { kind: 'unban', label: r.until ? '🔓 Зняти мут' : '🔓 Розбанити', color: '#2fd18b' };
      return f < 0.6 ? reply : pin;
    }
    return f < 0.45 ? reply : pin;
  }

  let g = null;
  let swallowClick = false;
  document.addEventListener('pointerdown', (e) => {
    if (!modMode || e.button !== 0 || g) return;
    const line = e.target.closest?.(LINE);
    if (!line || e.target.closest('button, a, [data-a-target="chat-message-username"], .chat-author__display-name, input, textarea')) return;
    g = { x: e.clientX, y: e.clientY, pid: e.pointerId, line, w: line.clientWidth || 300, active: false, act: null, bg: null };
  }, true);
  window.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.pid) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }
      if (Math.abs(dx) < 10) return;
      g.active = true;
      try { g.line.setPointerCapture(g.pid); } catch (_) {}
      const scroller = g.line.closest('[class*="scrollable"], [role="log"]') || g.line.parentElement;
      const bgc = getComputedStyle(scroller).backgroundColor;
      g.line.style.setProperty('--sd-chatbg', bgc && bgc !== 'rgba(0, 0, 0, 0)' ? bgc : (document.documentElement.classList.contains('tw-root--theme-light') ? '#fff' : '#18181b'));
      g.line.classList.add('sd-swiping');
      g.bg = document.createElement('div');
      g.bg.className = 'sd-swipe-bg';
      g.bg.append(document.createElement('span'));
      g.line.prepend(g.bg);
      getSelection()?.removeAllRanges();
    }
    e.preventDefault();
    let x = dx;
    const lim = g.w * 0.97;
    if (Math.abs(x) > lim) x = Math.sign(x) * (lim + (Math.abs(x) - lim) * 0.2);
    g.line.style.setProperty('--sdx', x + 'px');
    const act = actionFor(dx, g.w, g.line);
    g.bg.classList.toggle('right', dx < 0);
    g.bg.style.background = act.kind === 'none' ? 'rgba(127,127,127,.25)' : act.color;
    if (!g.act || g.act.label !== act.label) {
      g.bg.firstChild.textContent = act.kind === 'none' ? '' : (Math.abs(x) < 110 ? act.label.split(' ')[0] : act.label);
      if (!g.act || g.act.kind !== act.kind) { g.bg.classList.remove('bump'); void g.bg.offsetWidth; g.bg.classList.add('bump'); }
    }
    g.act = act;
  }, { passive: false });
  const end = (e) => {
    if (!g || e.pointerId !== g.pid) return;
    const cur = g; g = null;
    if (!cur.active) return;
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 50);
    cur.line.classList.add('sd-settle');
    cur.line.style.setProperty('--sdx', '0px');
    setTimeout(() => { cur.line.classList.remove('sd-swiping', 'sd-settle'); cur.bg?.remove(); cur.line.style.removeProperty('--sdx'); }, 260);
    if (e.type === 'pointerup' && cur.act && cur.act.kind !== 'none') runAction(cur.act, cur.line);
  };
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('click', (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);

  // ───────── старт ─────────
  const SHADOW_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .drawer { position: absolute; left: 0; top: 0; bottom: 0; width: min(340px, 92%); visibility: hidden; transition: transform .26s cubic-bezier(.2,.85,.25,1), visibility 0s .26s; pointer-events: auto; display: flex; flex-direction: column;
      background: var(--bg); color: var(--text); font: 13px/1.4 "Segoe UI", system-ui, sans-serif; border-right: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
      box-shadow: 8px 0 30px rgba(0,0,0,.45); transform: translateX(-105%); }
    :host(.left) .drawer { width: 100%; transform: translateX(105%); border-right: 0; border-left: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); box-shadow: -8px 0 30px rgba(0,0,0,.45); }
    .drawer.open, :host(.left) .drawer.open { transform: none; visibility: visible; transition: transform .26s cubic-bezier(.2,.85,.25,1), visibility 0s; }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid color-mix(in srgb, var(--text) 9%, transparent); color: var(--accent); }
    .head b { color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ic svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; }
    .grow { flex: 1; min-width: 0; }
    .mini { border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 14px; padding: 4px 6px; border-radius: 6px; }
    .mini:hover { background: var(--bg3); color: var(--text); }
    .body { flex: 1; overflow-y: auto; padding: 10px 14px 24px; }
    .body::-webkit-scrollbar { width: 8px; } .body::-webkit-scrollbar-thumb { background: var(--bg3); border-radius: 4px; }
    h3 { margin: 16px 0 8px; font-size: 11.5px; text-transform: uppercase; letter-spacing: .08em; color: var(--accent); }
    .note { font-size: 12px; padding: 7px 10px; border-radius: 8px; background: var(--bg3); margin-bottom: 6px; }
    .note.warn { background: color-mix(in srgb, var(--bg3) 70%, #ffb547); }
    .note.ok { background: color-mix(in srgb, var(--bg3) 75%, #3ddc97); }
    .toggle { display: flex; align-items: center; gap: 8px; padding: 6px 0; }
    .tl { flex: 1; }
    select, input, textarea { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid color-mix(in srgb, var(--text) 12%, transparent); border-radius: 7px; padding: 5px 8px; outline: none; }
    select:focus, input:focus, textarea:focus { border-color: var(--accent); }
    textarea, input { width: 100%; }
    textarea { resize: vertical; }
    .sw { position: relative; width: 36px; height: 20px; flex: none; }
    .sw input { opacity: 0; position: absolute; inset: 0; margin: 0; cursor: pointer; z-index: 1; width: 100%; }
    .sw i { position: absolute; inset: 0; border-radius: 10px; background: var(--bg3); transition: .18s; }
    .sw i::after { content: ""; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--muted); transition: .18s; }
    .sw input:checked + i { background: var(--accent); }
    .sw input:checked + i::after { transform: translateX(16px); background: #fff; }
    .btn { border: 1px solid color-mix(in srgb, var(--text) 12%, transparent); background: var(--bg3); color: var(--text); border-radius: 8px; padding: 6px 11px; font: 600 12.5px system-ui, sans-serif; cursor: pointer; }
    .btn:hover { filter: brightness(1.15); }
    .btn.primary { background: var(--accent); border-color: transparent; color: #fff; }
    .btn.danger { color: #ff6b81; }
    .btn.block { width: 100%; margin-top: 6px; }
    .row { display: flex; gap: 6px; }
    .colors { display: flex; gap: 6px; margin: 8px 0 2px; }
    .colors button { width: 22px; height: 22px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; }
    .colors button.sel { border-color: var(--text); }
    .item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; background: var(--bg2); margin-bottom: 5px; }
    .hint { color: var(--muted); font-size: 12px; }
    .log { font-size: 12px; display: flex; flex-direction: column; gap: 3px; max-height: 160px; overflow-y: auto; }
    .legend { font-size: 12px; display: flex; flex-direction: column; gap: 6px; }
    .tabs { display: flex; gap: 2px; padding: 6px 8px; border-bottom: 1px solid color-mix(in srgb, var(--text) 9%, transparent); flex-wrap: wrap; }
    .tab { border: 0; background: none; color: var(--muted); font: 600 12px system-ui, sans-serif; padding: 5px 9px; border-radius: 7px; cursor: pointer; }
    .tab:hover { color: var(--text); background: var(--bg3); }
    .tab.sel { color: #fff; background: var(--accent); }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip { border: 1px solid color-mix(in srgb, var(--text) 12%, transparent); background: var(--bg2); color: var(--text); border-radius: 14px; padding: 3px 10px; font: 12px system-ui, sans-serif; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
    .chip.sel { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 25%, transparent); }
    .chip .x { border: 0; background: none; color: var(--muted); cursor: pointer; padding: 0 0 0 2px; font-size: 14px; }
    code { background: var(--bg3); padding: 0 5px; border-radius: 4px; font: 700 11px monospace; }
    .log.big { max-height: none; }
    .log .other { color: var(--muted); }
    .log .del { text-decoration: line-through; opacity: .6; }
    .req { background: var(--bg2); border-radius: 9px; padding: 8px; margin-bottom: 6px; display: flex; flex-direction: column; gap: 6px; }
    .quote { font-size: 12.5px; border-left: 3px solid var(--accent); padding-left: 8px; white-space: pre-wrap; }
    .card { background: var(--bg); color: var(--text); font: 13px/1.4 "Segoe UI", system-ui, sans-serif; border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); border-radius: 12px; box-shadow: 0 16px 44px rgba(0,0,0,.55); max-height: 80vh; display: flex; flex-direction: column; overflow: hidden; }
    .card .body { padding: 8px 12px 14px; }
    .ava { width: 38px; height: 38px; border-radius: 50%; background: color-mix(in srgb, var(--accent) 30%, transparent); display: grid; place-items: center; font-weight: 700; overflow: hidden; flex: none; }
    .ava img { width: 100%; height: 100%; }
    .acts { display: flex; flex-wrap: wrap; gap: 5px; }
    .acts .btn { padding: 5px 9px; font-size: 12px; }
    .link { color: var(--accent); font-size: 12px; display: inline-block; margin-top: 10px; text-decoration: none; }
    .tpls { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
    .tpl { display: flex; align-items: center; gap: 4px; }
    .tpl-text { flex: 1; min-width: 0; text-align: left; border: 1px solid color-mix(in srgb, var(--text) 10%, transparent); background: var(--bg2); color: var(--text);
      border-radius: 8px; padding: 6px 9px; font: 12.5px "Segoe UI", system-ui, sans-serif; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .tpl-text:hover { border-color: var(--accent); }
    .toast { position: absolute; left: 10px; right: 10px; bottom: 10px; pointer-events: auto; display: flex; align-items: center; gap: 10px; padding: 9px 12px; border-radius: 10px;
      background: var(--bg3); color: var(--text); font: 13px "Segoe UI", system-ui, sans-serif; border: 1px solid color-mix(in srgb, var(--text) 10%, transparent);
      box-shadow: 0 10px 30px rgba(0,0,0,.45); transform: translateY(14px); opacity: 0; visibility: hidden; transition: .2s; }
    .toast.show { transform: none; opacity: 1; visibility: visible; }
    .toast.err { border-color: #ff4d6a; } .toast.ok { border-color: #3ddc97; }
    .toast span { flex: 1; }
    .toast button { border: 0; background: var(--accent); color: #fff; border-radius: 7px; padding: 4px 10px; font-weight: 600; cursor: pointer; }
  `;

  async function loadAll() {
    S = await SD.loadSettings();
    try { me = await send('me'); } catch (_) { me = null; }
    const cookie = document.cookie.match(/(?:^|;\s*)login=([^;]+)/);
    myLogin = (me?.login || (cookie ? decodeURIComponent(cookie[1]) : '') || '').toLowerCase();
    const { modMode: mm } = await chrome.storage.local.get('modMode');
    modMode = !!mm && S.twitch.enhanceNative;
    applyPageStyle();
    themeHost();
    ensureModButton();
  }

  (document.head || document.documentElement).append(pageStyle);
  loadAll().then(() => document.querySelectorAll(LINE).forEach(enqueue));
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && (ch.settings || ch.twitchAuth)) loadAll().then(() => { if (drawerOpen) { placeHost(); } });
  });
  setInterval(() => { ensureModButton(); if (drawerOpen) placeHost(); }, 700);
  window.addEventListener('resize', () => { if (drawerOpen) placeHost(); });
})();
