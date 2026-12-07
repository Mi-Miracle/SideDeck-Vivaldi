// SideDeck для Vivaldi — service worker.
// Бічна панель, групи вкладок і месенджери тепер вбудовані у Vivaldi, тож тут лишилось тільки те,
// чого у браузера немає: вхід у Twitch, модерація через Helix, сповіщення, автозбір балів і дропів.
importScripts('../lib/defaults.js', 'eventsub.js');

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

// ───────────────────────── Звук згадки в чаті ─────────────────────────
let offP = null;
async function ensureOffscreen() {
  if (!offP) {
    offP = (async () => {
      if (await chrome.offscreen.hasDocument()) return;
      await chrome.offscreen.createDocument({ url: 'offscreen/offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'Звукове сповіщення про згадку в чаті' });
    })().catch(() => {}).finally(() => setTimeout(() => { offP = null; }, 0));
  }
  return offP;
}
async function ding(force = false) {
  const s = await SD.loadSettings();
  if (!force && !s.twitch.sound) return;
  await ensureOffscreen();
  chrome.runtime.sendMessage({ type: 'ding', volume: s.twitch.soundVolume }).catch(() => {});
}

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

chrome.alarms.create('sd-live', { periodInMinutes: 2 });
chrome.alarms.onAlarm.addListener((al) => { if (al.name === 'sd-live') liveTick(); });

// ───────────────────────── Повідомлення ─────────────────────────
const handlers = {
  twitchLogin: () => twitchLogin(),
  twitchQuickLogin: () => twitchQuickLogin(),
  twitchToken: (m) => saveToken(m.token, null, 'paste'),
  twitchRefresh: () => twitchRefresh(),
  twitchLogout: () => twitchLogout(),
  redirectUrl: () => chrome.identity.getRedirectURL(),
  testSound: () => ding(true),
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
  },
  async dropClaimed(m) {
    const { dropStats = { claims: 0 } } = await chrome.storage.local.get('dropStats');
    dropStats.claims = (dropStats.claims || 0) + 1;
    dropStats.last = Date.now();
    await chrome.storage.local.set({ dropStats });
    petEvent('drop', m.name ? `Дроп отримано: ${m.name} 🎁` : 'Дроп отримано 🎁');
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
});

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.settings && ch.settings.newValue?.twitch?.keepAwake !== ch.settings.oldValue?.twitch?.keepAwake) keepAwakeAll();
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await chrome.storage.local.set({ settings: SD.DEFAULTS });
  keepAwakeAll();
  // перший запуск — одразу відкриваємо налаштування з інструкцією для Vivaldi
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(keepAwakeAll);
