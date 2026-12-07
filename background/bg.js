// SideDeck для Vivaldi — service worker.
// Бічна панель, групи вкладок і месенджери тепер вбудовані у Vivaldi, тож тут лишилось тільки те,
// чого у браузера немає: вхід у Twitch, модерація через Helix, сповіщення, автозбір балів і дропів.
importScripts('../lib/defaults.js', '../lib/sounds.js', '../lib/sitesearch.js', 'eventsub.js');

// ───────────────────────── Вхід у Twitch ─────────────────────────
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function saveToken(token, refresh, source) {
  token = String(token || '').trim().replace(/^oauth:/i, '');
  if (!token) throw new Error('Порожній токен');
  const r = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + token } });
  const v = await r.json().catch(() => ({}));
  if (!r.ok || !v.login) throw new Error('Twitch не прийняв токен (' + (v.message || r.status) + ')');
  const auth = {
    token, refresh: refresh || null, source,
    clientId: v.client_id, login: v.login, userId: v.user_id, scopes: v.scopes || [],
    expiresAt: v.expires_in ? Date.now() + v.expires_in * 1000 : Date.now() + 60 * 24 * 3600 * 1000
  };
  await chrome.storage.local.set({ twitchAuth: auth });
  const missing = SD.TWITCH_SCOPES.filter(sc => !auth.scopes.includes(sc));
  return { login: auth.login, missing };
}

// Вхід через власний застосунок Twitch (Client ID + Redirect URL)
async function twitchLogin() {
  const s = await SD.loadSettings();
  const clientId = (s.twitch.clientId || '').trim();
  if (!clientId) throw new Error('Спочатку встав Client ID свого застосунку');
  const redirect = chrome.identity.getRedirectURL();
  const state = Math.random().toString(36).slice(2);
  const url = 'https://id.twitch.tv/oauth2/authorize?response_type=token'
    + `&client_id=${encodeURIComponent(clientId)}`
    + `&redirect_uri=${encodeURIComponent(redirect)}`
    + `&scope=${encodeURIComponent(SD.TWITCH_SCOPES.join(' '))}`
    + `&state=${state}&force_verify=true`;
  let resp;
  try {
    resp = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  } catch (e) {
    const m = String(e?.message || e);
    if (/did not approve|canceled|cancelled/i.test(m)) throw new Error('Вхід скасовано');
    if (/could not be loaded/i.test(m)) throw new Error(`Twitch не відкрив вхід. Перевір, що в застосунку OAuth Redirect URL рівно ${redirect} і Client ID скопійований повністю.`);
    throw new Error('Помилка входу: ' + m);
  }
  const u = new URL(resp);
  const params = new URLSearchParams(u.hash.slice(1) || u.search.slice(1));
  if (params.get('error')) throw new Error('Twitch: ' + (params.get('error_description') || params.get('error')).replace(/\+/g, ' '));
  if (params.get('state') !== state) throw new Error('Невірна відповідь Twitch, спробуй ще раз');
  return saveToken(params.get('access_token'), null, 'app');
}

// Швидкий вхід без реєстрації застосунку — через twitchtokengenerator.com
async function twitchQuickLogin() {
  const title = btoa('SideDeck');
  const created = await fetch(`https://twitchtokengenerator.com/api/create/${title}/${SD.TWITCH_SCOPES.join('+')}`).then(r => r.json()).catch(() => null);
  if (!created || !created.success || !created.id) throw new Error('Сервіс швидкого входу недоступний — спробуй інший спосіб нижче');
  const authUrl = typeof created.message === 'string' && created.message.startsWith('http') ? created.message : `https://twitchtokengenerator.com/quick/${created.id}`;
  const tab = await chrome.tabs.create({ url: authUrl });
  const started = Date.now();
  while (Date.now() - started < 4 * 60 * 1000) {
    await sleep(2500);
    const st = await fetch(`https://twitchtokengenerator.com/api/status/${created.id}`).then(r => r.json()).catch(() => null);
    if (st && st.success) {
      const token = st.token || st.access_token || st.accessToken || st.data?.token;
      const refresh = st.refresh || st.refresh_token || st.refreshToken || st.data?.refresh;
      try { await chrome.tabs.remove(tab.id); } catch (_) {}
      if (!token) throw new Error('Сервіс не повернув токен');
      return saveToken(token, refresh, 'ttg');
    }
    if (st && st.error && Number(st.error) !== 3) throw new Error(st.message || 'Помилка сервісу входу');
    try { await chrome.tabs.get(tab.id); } catch (_) { if (Date.now() - started > 4000) throw new Error('Сторінку входу закрито'); }
  }
  throw new Error('Час на вхід вийшов');
}

// Оновлення токена швидкого входу
async function twitchRefresh() {
  const { twitchAuth: a } = await chrome.storage.local.get('twitchAuth');
  if (!a) return null;
  if (a.expiresAt > Date.now() + 60000) return a;
  if (a.source !== 'ttg' || !a.refresh) return null;
  const r = await fetch(`https://twitchtokengenerator.com/api/refresh/${encodeURIComponent(a.refresh)}`).then(x => x.json()).catch(() => null);
  const token = r && (r.token || r.access_token);
  if (!token) return null;
  await saveToken(token, r.refresh || r.refresh_token || a.refresh, 'ttg');
  return (await chrome.storage.local.get('twitchAuth')).twitchAuth;
}

async function twitchLogout() {
  const { twitchAuth } = await chrome.storage.local.get('twitchAuth');
  if (twitchAuth?.clientId) {
    try {
      await fetch('https://id.twitch.tv/oauth2/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `client_id=${encodeURIComponent(twitchAuth.clientId)}&token=${encodeURIComponent(twitchAuth.token)}`
      });
    } catch (_) {}
  }
  await chrome.storage.local.remove('twitchAuth');
}

// ───────────────────────── Helix для модерації в рідному чаті Twitch ─────────────────────────
const HELIX_ERR = [
  [/may not be banned|cannot be banned|is not allowed to ban/i, 'Цього користувача не можна забанити (модератор або стрімер)'],
  [/already banned/i, 'Користувач уже в бані'],
  [/is not banned/i, 'Користувач не в бані'],
  [/missing scope|scope/i, 'Бракує дозволів — вийди і увійди в Twitch заново (Налаштування SideDeck → Twitch)'],
  [/must be a moderator|not a moderator|does not have moderator|forbidden/i, 'Ти не модератор цього каналу'],
  [/already pinned/i, 'Повідомлення вже закріплене'],
  [/not found/i, 'Повідомлення або користувача не знайдено'],
  [/invalid oauth|unauthorized/i, 'Сесія Twitch завершилась — увійди заново в налаштуваннях SideDeck'],
  [/too many requests|rate/i, 'Забагато запитів, зачекай трохи']
];
async function helixReq({ method = 'GET', path, query = {}, body }) {
  let { twitchAuth: a } = await chrome.storage.local.get('twitchAuth');
  if (a && a.expiresAt <= Date.now() + 60000) a = await twitchRefresh().catch(() => null);
  if (!a) throw new Error('Увійди в Twitch: кнопка SideDeck на панелі → Налаштування → Twitch');
  const s = await SD.loadSettings();
  const url = new URL('https://api.twitch.tv/helix/' + path);
  for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, v);
  if (query.moderator_id === 'me') url.searchParams.set('moderator_id', a.userId);
  const r = await fetch(url, {
    method,
    headers: { Authorization: 'Bearer ' + a.token, 'Client-Id': a.clientId || s.twitch.clientId, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j.message || `Помилка Twitch ${r.status}`;
    for (const [re, t] of HELIX_ERR) if (re.test(msg)) throw new Error(t);
    throw new Error(msg);
  }
  return j;
}

// ───────────────────────── Котик у спливному вікні: події і активність ─────────────────────────
async function petEvent(kind, text) {
  try { await chrome.storage.session.set({ petEvent: { kind, text, at: Date.now() } }); } catch (_) {}
}
let lastActSaved = 0;
function markActivity() {
  const now = Date.now();
  if (now - lastActSaved < 20000) return;
  lastActSaved = now;
  chrome.storage.session.set({ lastAct: now }).catch(() => {});
}
chrome.tabs.onActivated.addListener(markActivity);
chrome.windows.onFocusChanged.addListener((w) => { if (w !== chrome.windows.WINDOW_ID_NONE) markActivity(); });
chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === 'loading') markActivity(); });

// ───────────────────────── Звуки (як в Opera GX) ─────────────────────────
// Service worker не вміє грати звук, тож грає offscreen-документ (offscreen/offscreen.js + lib/sounds.js).
let offP = null;
async function ensureOffscreen() {
  if (!offP) {
    offP = (async () => {
      if (await chrome.offscreen.hasDocument()) return;
      await chrome.offscreen.createDocument({ url: 'offscreen/offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'Звуки SideDeck: вкладки, завантаження, сповіщення, згадки в чаті' });
    })().catch(() => {}).finally(() => setTimeout(() => { offP = null; }, 0));
  }
  return offP;
}

const sfxLast = {};
let muteTabsUntil = 0;
// Налаштування сповіщень конкретного сайту: { key, on, tone }. key — для свого звуку ('site:<key>')
function siteConf(so, host) {
  const preset = SDSFX.siteKey(host);
  const key = preset || host;
  const own = so.sites[key];
  if (own) return { key, on: own.on !== false, tone: own.tone || (preset && SDSFX.SITES[preset].tone) || 'chime' };
  if (preset) return { key, on: true, tone: SDSFX.SITES[preset].tone };
  return { key: '*', on: !!so.siteOther.on, tone: so.siteOther.tone || 'chime' };
}

async function sfx(ev, { force = false, host = '', tone = '' } = {}) {
  const now = Date.now();
  // перемикання вкладки одразу після відкриття/закриття не озвучуємо — інакше два звуки поспіль
  if (ev === 'tabSwitch' && now - (sfxLast.tabOC || 0) < 300) return;
  if ((ev === 'tabOpen' || ev === 'tabClose' || ev === 'tabSwitch') && now < muteTabsUntil) return;   // службові вкладки SideDeck
  if (ev === 'tabOpen' || ev === 'tabClose') sfxLast.tabOC = now;
  const gap = ev === 'site' ? 4000 : 70;   // сайт часто шле кілька сповіщень підряд — граємо один раз
  const lastKey = ev === 'site' ? 'site:' + host : ev;
  if (!force && now - (sfxLast[lastKey] || 0) < gap) return;
  sfxLast[lastKey] = now;
  if (!force && ev !== 'mention') {
    const { quietUntil = 0 } = await chrome.storage.session.get('quietUntil').catch(() => ({}));
    if (now < quietUntil) return;   // старт браузера: Vivaldi відновлює вкладки — не тріщимо
  }
  const s = await SD.loadSettings();
  const so = s.sounds;
  let volume = so.volume;
  let customKey = ev;
  tone = tone || so.pick[ev] || '';
  if (ev === 'mention') {
    if (!force && !s.twitch.sound) return;
    volume = s.twitch.soundVolume;
  } else if (ev === 'site') {
    const sc = siteConf(so, host);
    if (!force && (!so.enabled || !so.ev.site || !sc.on)) return;
    tone = sc.tone;
    customKey = 'site:' + sc.key;
  } else if (!force && (!so.enabled || !so.ev[ev])) return;
  const { sfxCustom = {} } = await chrome.storage.local.get('sfxCustom');
  const cu = sfxCustom[customKey];
  await ensureOffscreen();
  const msg = { type: 'sfx', ev, pack: so.pack, tone, volume, customId: cu ? cu.id : null };
  const r = await chrome.runtime.sendMessage(msg).catch(() => null);
  if (r && r.need && cu) await chrome.runtime.sendMessage({ ...msg, customData: cu.data }).catch(() => {});
}
const ding = (force = false) => sfx('mention', { force });

chrome.tabs.onCreated.addListener(() => sfx('tabOpen'));
chrome.tabs.onRemoved.addListener((id, info) => { if (!info.isWindowClosing) sfx('tabClose'); });
chrome.tabs.onActivated.addListener(() => sfx('tabSwitch'));
chrome.downloads.onChanged.addListener((d) => { if (d.state && d.state.current === 'complete') sfx('download'); });

// Сповіщення сайтів №1: лічильник у заголовку вкладки — «(3) WhatsApp», «Inbox (2) - Gmail».
// Працює без жодних дозволів на сайти. Звук — коли число зростає.
const hostOf = (url) => { try { return new URL(url).hostname; } catch (_) { return ''; } };
const titleCount = (t) => { const m = /[([](\d{1,4})\+?[)\]]/.exec(t || ''); return m ? Number(m[1]) : 0; };
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.title === undefined || !/^https?:/.test(tab.url || '') || Date.now() < muteTabsUntil) return;
  const n = titleCount(info.title);
  const h = hostOf(tab.url);
  const key = 'tc:' + tabId;
  const prev = (await chrome.storage.session.get(key))[key];   // { h, n }
  await chrome.storage.session.set({ [key]: { h, n } });
  // перший заголовок сайту у вкладці — лише запам'ятовуємо, щоб не дзвонити при відкритті
  if (prev && prev.h === h && n > prev.n) sfx('site', { host: h });
});
chrome.tabs.onRemoved.addListener((tabId) => { chrome.storage.session.remove('tc:' + tabId).catch(() => {}); });

// Скрипти на всіх сайтах (лише з дозволом на сайти): звуки друку й кліків і
// сповіщення сайтів №2 — перехоплення Notification, щоб звучало навіть без лічильника в заголовку.
const PAGE_SCRIPTS = [
  { want: (so) => so.ev.key || so.ev.click,
    script: { id: 'sd-sfx', matches: ['<all_urls>'], js: ['lib/defaults.js', 'lib/sounds.js', 'content/sfx.js'], runAt: 'document_start', allFrames: true, persistAcrossSessions: true } },
  { want: (so) => so.ev.site && so.siteApi,
    script: { id: 'sd-notify-main', matches: ['<all_urls>'], js: ['content/notify-main.js'], runAt: 'document_start', world: 'MAIN', allFrames: false, persistAcrossSessions: true } },
  { want: (so) => so.ev.site && so.siteApi,
    script: { id: 'sd-notify', matches: ['<all_urls>'], js: ['content/notify.js'], runAt: 'document_start', allFrames: false, persistAcrossSessions: true } }
];
async function syncPageSfx() {
  const so = (await SD.loadSettings()).sounds;
  const perm = await chrome.permissions.contains({ origins: ['<all_urls>'] });
  const ex = new Set((await chrome.scripting.getRegisteredContentScripts().catch(() => [])).map(x => x.id));
  const added = [];
  for (const { want, script } of PAGE_SCRIPTS) {
    const on = !!(so.enabled && perm && want(so));
    if (on && !ex.has(script.id)) { await chrome.scripting.registerContentScripts([script]).catch(() => {}); added.push(script); }
    else if (!on && ex.has(script.id)) await chrome.scripting.unregisterContentScripts({ ids: [script.id] }).catch(() => {});
  }
  // уже відкриті вкладки — одразу, без перезавантаження
  if (added.length) {
    for (const t of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
      for (const sc of added) chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: sc.allFrames }, files: sc.js, world: sc.world || 'ISOLATED' }).catch(() => {});
    }
  }
}
chrome.permissions.onAdded.addListener(syncPageSfx);
chrome.permissions.onRemoved.addListener(syncPageSfx);

// ───────────────────────── Пошук постерів на сайтах через фонову вкладку ─────────────────────────
// Коли сайт ховається за перевіркою Cloudflare, звичайний запит не проходить. Тоді відкриваємо
// пошук у фоновій вкладці (там працюють cookies браузера), чекаємо результатів і закриваємо її.
// Якщо сайт просить натиснути «Я людина» — показуємо вкладку, натиснути має сама людина.
async function siteSearchTab({ url, linkMatch = '', timeout = 25000 }) {
  muteTabsUntil = Date.now() + 2000;
  const tab = await chrome.tabs.create({ url, active: false });
  const started = Date.now();
  let shown = false;
  try {
    while (Date.now() - started < timeout) {
      await sleep(900);
      let t;
      try { t = await chrome.tabs.get(tab.id); } catch (_) { throw new Error('Вкладку пошуку закрито'); }
      if (t.status !== 'complete') continue;
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['lib/sitesearch.js'] }).then(() =>
        chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (lm) => ({ items: SDSites.parse(document, location.href, { linkMatch: lm }), challenge: SDSites.isChallenge(document.documentElement.outerHTML.slice(0, 20000)) }), args: [linkMatch] })
      ).catch(() => [null]);
      const res = r && r.result;
      if (res && res.items.length) return res.items;
      if (res && res.challenge && !shown && Date.now() - started > 5000) {
        // автоматично не пройшло — просимо людину натиснути перевірку
        shown = true;
        timeout += 60000;
        await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        chrome.notifications.create('sitechk|' + Date.now(), { type: 'basic', iconUrl: 'icons/128.png', title: 'Сайт просить перевірку', message: `${new URL(url).hostname}: підтверди «Я людина» у вкладці — пошук продовжиться сам.`, silent: true });
      }
      if (res && !res.challenge && Date.now() - started > 8000) return [];   // сторінка відкрилась, але постерів нема
    }
    throw new Error(`${new URL(url).hostname} не відповів вчасно`);
  } finally {
    muteTabsUntil = Date.now() + 1500;
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// ───────────────────────── Автооновлення з GitHub ─────────────────────────
// Папка розширення — клон репозиторію. Завдання Windows (updater/install.cmd) робить git pull,
// а тут ми помічаємо, що на диску вже нова версія, і перезапускаємо розширення.
const REPO = 'Mi-Miracle/SideDeck-Vivaldi';
function vcmp(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
const diskVersion = () => fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' }).then(r => r.json()).then(m => m.version);
async function updCheck() {
  const cur = chrome.runtime.getManifest().version;
  const st = { cur, checkedAt: Date.now() };
  try { st.disk = await diskVersion(); } catch (e) { st.diskErr = String(e.message || e); }
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/manifest.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('GitHub ' + r.status);
    st.remote = (await r.json()).version;
  } catch (e) { st.remoteErr = String(e.message || e); }
  const { upd: prev = {} } = await chrome.storage.local.get('upd');
  if (st.remote && vcmp(st.remote, st.disk || cur) > 0) st.behindSince = prev.remote === st.remote && prev.behindSince ? prev.behindSince : Date.now();
  await chrome.storage.local.set({ upd: st });

  const s = await SD.loadSettings();
  if (st.disk && vcmp(st.disk, cur) > 0 && s.update.autoReload) {
    // даємо git дописати решту файлів і перевіряємо ще раз
    await sleep(15000);
    if (vcmp(await diskVersion().catch(() => cur), cur) > 0) {
      await chrome.storage.local.set({ updFrom: cur });
      chrome.runtime.reload();
    }
  }
  return st;
}
async function updAnnounce() {
  const { updFrom } = await chrome.storage.local.get('updFrom');
  if (!updFrom) return;
  await chrome.storage.local.remove('updFrom');
  const v = chrome.runtime.getManifest().version;
  if (updFrom === v) return;
  const tw = await chrome.tabs.query({ url: ['https://www.twitch.tv/*', 'https://dashboard.twitch.tv/*'] });
  chrome.notifications.create('upd|' + Date.now(), {
    type: 'basic', iconUrl: 'icons/128.png',
    title: `SideDeck оновлено: ${updFrom} → ${v}`,
    message: tw.length ? 'Щоб нова версія запрацювала в чаті, онови вкладки Twitch.' : 'Нова версія вже працює.',
    buttons: tw.length ? [{ title: 'Оновити вкладки Twitch' }] : [], silent: true
  });
  petEvent('update', `Я оновився до ${v}! ✨`);
}
chrome.notifications.onButtonClicked.addListener(async (id, i) => {
  if (!id.startsWith('upd|') || i !== 0) return;
  for (const t of await chrome.tabs.query({ url: ['https://www.twitch.tv/*', 'https://dashboard.twitch.tv/*'] })) chrome.tabs.reload(t.id);
  chrome.notifications.clear(id);
});

// ───────────────────────── Картинка в картинці ─────────────────────────
async function pip(tabId) {
  const fn = async () => {
    try {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return 'exit'; }
      const vids = [...document.querySelectorAll('video')].filter(v => v.readyState > 0 && v.offsetWidth > 0)
        .sort((a, b) => (b.offsetWidth * b.offsetHeight) - (a.offsetWidth * a.offsetHeight));
      const v = vids.find(x => !x.paused) || vids[0];
      if (!v) return 'none';
      v.disablePictureInPicture = false;
      v.removeAttribute('disablepictureinpicture');
      await v.requestPictureInPicture();
      return 'ok';
    } catch (e) { return 'err:' + e.message; }
  };
  let r = await chrome.scripting.executeScript({ target: { tabId }, func: fn });
  let res = r?.[0]?.result;
  if (res === 'none') {
    r = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: fn });
    res = r.map(x => x.result).find(x => x === 'ok' || x === 'exit') || r.map(x => x.result).find(x => x && x.startsWith('err')) || 'none';
  }
  if (res && res.startsWith('err')) throw new Error('Не вдалося: ' + res.slice(4));
  return res;
}

// ───────────────────────── Вкладки Twitch не засинають ─────────────────────────
// Vivaldi (як і Chrome) може присипляти фонові вкладки, і тоді автозбір балів і дропів зупиняється.
const isTwitch = (url) => /^https:\/\/(www|dashboard)\.twitch\.tv\//.test(url || '');
async function keepAwake(tab) {
  if (!tab || !isTwitch(tab.url)) return;
  const s = await SD.loadSettings();
  const want = !s.twitch.keepAwake;   // autoDiscardable: false — не присипляти
  if (tab.autoDiscardable === want) return;
  try { await chrome.tabs.update(tab.id, { autoDiscardable: want }); } catch (_) {}
}
chrome.tabs.onUpdated.addListener((id, info, tab) => { if (info.url || info.status === 'complete') keepAwake(tab); });
async function keepAwakeAll() {
  for (const t of await chrome.tabs.query({ url: ['https://www.twitch.tv/*', 'https://dashboard.twitch.tv/*'] })) await keepAwake(t);
}

// ───────────────────────── Хто в ефірі (Twitch) ─────────────────────────
async function liveTick() {
  const s = await SD.loadSettings();
  if (!s.twitch.liveWatch) { await chrome.storage.local.set({ liveNow: [] }); return; }
  const { twitchAuth: a } = await chrome.storage.local.get('twitchAuth');
  if (!a) return;
  if (!(a.scopes || []).includes('user:read:follows')) return;
  const j = await helixReq({ path: 'streams/followed', query: { user_id: a.userId, first: 30 } }).catch(() => null);
  if (!j) return;
  const streams = j.data || [];
  let avatars = {};
  if (streams.length) {
    const q = new URLSearchParams();
    for (const st of streams.slice(0, 30)) q.append('id', st.user_id);
    const u = await helixReq({ path: 'users?' + q.toString() }).catch(() => null);
    for (const x of u?.data || []) avatars[x.id] = x.profile_image_url;
  }
  const live = streams.map(st => ({ login: st.user_login, name: st.user_name, title: st.title, game: st.game_name, viewers: st.viewer_count, avatar: avatars[st.user_id] || '' }));
  const { liveNow: prev = [] } = await chrome.storage.local.get('liveNow');
  const had = new Set(prev.map(x => x.login));
  await chrome.storage.local.set({ liveNow: live });
  if (prev.length || (await chrome.storage.session.get('liveInit')).liveInit) {
    for (const st of live.filter(x => !had.has(x.login)).slice(0, 3)) {
      petEvent('live', `${st.name} в ефірі! 📺`);
      sfx('notify');
      const opts = { type: 'basic', iconUrl: st.avatar || 'icons/128.png', title: `${st.name} в ефірі!`, message: `${st.game || ''}${st.title ? ' — ' + st.title : ''}`.slice(0, 180), silent: false };
      chrome.notifications.create('live:' + st.login, opts, () => {
        if (chrome.runtime.lastError) chrome.notifications.create('live:' + st.login, { ...opts, iconUrl: 'icons/128.png' });
      });
    }
  }
  await chrome.storage.session.set({ liveInit: true });
}
chrome.notifications.onClicked.addListener((id) => {
  if (id.startsWith('live:')) chrome.tabs.create({ url: 'https://www.twitch.tv/' + id.slice(5) });
  chrome.notifications.clear(id);
});

// створюємо будильник лише якщо його ще нема: повторне create при кожному пробудженні worker'а скидає таймер
const alarm = (name, periodInMinutes, delayInMinutes) => chrome.alarms.get(name).then(a => { if (!a) chrome.alarms.create(name, { periodInMinutes, delayInMinutes }); });
alarm('sd-live', 2);
alarm('sd-upd', 5, 1);
chrome.alarms.onAlarm.addListener((al) => {
  if (al.name === 'sd-live') liveTick();
  if (al.name === 'sd-upd') updCheck();
});

// ───────────────────────── Повідомлення ─────────────────────────
const handlers = {
  twitchLogin: () => twitchLogin(),
  twitchQuickLogin: () => twitchQuickLogin(),
  twitchToken: (m) => saveToken(m.token, null, 'paste'),
  twitchRefresh: () => twitchRefresh(),
  twitchLogout: () => twitchLogout(),
  redirectUrl: () => chrome.identity.getRedirectURL(),
  testSound: () => ding(true),
  sfxTest: (m) => sfx(m.ev, { force: true, host: m.host || '' }),
  siteSearchTab: (m) => siteSearchTab(m),
  siteNotify: (m, sender) => { const u = sender.tab?.url || sender.url; if (u) sfx('site', { host: hostOf(u) }); },
  updCheck: () => updCheck(),
  mentionDing: (m) => { ding(false); petEvent(m.kind || 'mention', m.text || 'Тебе згадали в чаті! 👀'); },
  petPing: () => markActivity(),
  helix: (m) => helixReq(m.req),
  pip: (m) => pip(m.tabId),
  liveRefresh: () => liveTick(),
  openSettings: () => chrome.runtime.openOptionsPage(),
  async modFeed() { return (await chrome.storage.session.get('modFeed')).modFeed || []; },
  esWatch: (m, sender) => { if (sender.tab) { if (m.login) ES.watch(sender.tab.id, m.login); else ES.unwatch(sender.tab.id); } },
  async me() { const { twitchAuth: a } = await chrome.storage.local.get('twitchAuth'); return a ? { login: a.login, userId: a.userId } : null; },
  async pointsClaimed() {
    const { pointsStats = { claims: 0 } } = await chrome.storage.local.get('pointsStats');
    pointsStats.claims = (pointsStats.claims || 0) + 1;
    pointsStats.last = Date.now();
    await chrome.storage.local.set({ pointsStats });
    sfx('points');
  },
  async dropClaimed(m) {
    const { dropStats = { claims: 0 } } = await chrome.storage.local.get('dropStats');
    dropStats.claims = (dropStats.claims || 0) + 1;
    dropStats.last = Date.now();
    await chrome.storage.local.set({ dropStats });
    petEvent('drop', m.name ? `Дроп отримано: ${m.name} 🎁` : 'Дроп отримано 🎁');
    sfx('notify');
    chrome.notifications.create('drop|' + Date.now(), { type: 'basic', iconUrl: 'icons/128.png', title: 'Twitch Drop отримано', message: m.name || 'Новий дроп в інвентарі', silent: true });
  },
  async autoClaimEnabled() { return (await SD.loadSettings()).twitch.autoClaim; }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = msg && handlers[msg.type];
  if (!h) return false;
  Promise.resolve()
    .then(() => h(msg, sender))
    .then(r => sendResponse({ ok: true, data: r }), e => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;
});

chrome.commands.onCommand.addListener(async (cmd) => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (cmd === 'pip' && tab) pip(tab.id).catch(() => {});
  if (cmd === 'announce') chrome.tabs.create({ url: chrome.runtime.getURL('ui/announce.html') });
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.settings && ch.settings.newValue?.twitch?.keepAwake !== ch.settings.oldValue?.twitch?.keepAwake) keepAwakeAll();
  if (area === 'local' && ch.settings && JSON.stringify(ch.settings.newValue?.sounds) !== JSON.stringify(ch.settings.oldValue?.sounds)) syncPageSfx();
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await chrome.storage.local.set({ settings: SD.DEFAULTS });
  keepAwakeAll();
  syncPageSfx();
  updAnnounce();
  // перший запуск — одразу відкриваємо налаштування з інструкцією для Vivaldi
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.session.set({ quietUntil: Date.now() + 8000 }).catch(() => {});
  keepAwakeAll();
  syncPageSfx();
  updCheck();
});
