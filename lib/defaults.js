// Спільні налаштування за замовчуванням і теми. Підключається як звичайний скрипт
// у service worker (importScripts), content script, спливне вікно і сторінку налаштувань.
(function () {
  const THEMES = {
    gx:      { name: 'GX Червоний', accent: '#fa1e4e', bg: '#121017', bg2: '#1b1822', bg3: '#25212f', text: '#ecebf2', muted: '#8d8a99' },
    twitch:  { name: 'Twitch',      accent: '#9147ff', bg: '#0e0e10', bg2: '#18181b', bg3: '#26262c', text: '#efeff1', muted: '#9a9aa5' },
    neon:    { name: 'Неон',        accent: '#00f5d4', bg: '#0a1214', bg2: '#101c1f', bg3: '#18292d', text: '#e6fbf8', muted: '#7fa3a0' },
    sakura:  { name: 'Сакура',      accent: '#ff8fab', bg: '#171114', bg2: '#21181c', bg3: '#2e2127', text: '#f8eaef', muted: '#a68e97' },
    ocean:   { name: 'Океан',       accent: '#3a86ff', bg: '#0b1020', bg2: '#121a2e', bg3: '#1b2640', text: '#e8eefc', muted: '#8391b0' },
    gold:    { name: 'Золото',      accent: '#ffbe0b', bg: '#14120c', bg2: '#1e1b12', bg3: '#2a261a', text: '#f7f2e3', muted: '#a49d86' },
    toxic:   { name: 'Токсик',      accent: '#9ef01a', bg: '#0f130b', bg2: '#171d11', bg3: '#222a19', text: '#eef7e3', muted: '#93a184' },
    light:   { name: 'Світла',      accent: '#e5484d', bg: '#f6f5f8', bg2: '#ffffff', bg3: '#ebe9f0', text: '#1c1a22', muted: '#6f6b7c' }
  };

  const DEFAULTS = {
    theme: 'gx',
    customAccent: '',             // власний акцент поверх теми
    glow: true,                   // світіння акценту
    animations: true,
    pet: { enabled: true, color: 'ginger', name: 'Мурчик' },
    // Звуки браузера як в Opera GX (lib/sounds.js). Свої файли — окремо, у storage 'sfxCustom'.
    sounds: {
      enabled: true,
      pack: 'gx',
      volume: 0.5,
      pageVolume: 0.35,             // друк і кліки на сайтах
      ev: { tabOpen: true, tabClose: true, tabSwitch: false, download: true, notify: true, points: true, key: false, click: false, site: true },
      pick: {},                     // подія → окремий звук із SDSFX.TONES ('' — звук із набору)
      siteApi: false,               // ловити системні сповіщення сайтів (потрібен дозвіл на сайти)
      sites: {},                    // хост → { on, tone }; відомі сайти — у SDSFX.SITES
      siteOther: { on: false, tone: 'chime' }
    },
    update: { autoReload: true },   // перезапускати розширення, щойно оновлювач підтягнув нову версію з GitHub
    twitch: {
      clientId: '',
      channel: '',
      favorites: [],
      highlightWords: [],
      sound: true,
      soundVolume: 0.6,
      altRows: true,
      altPalette: 'neutral',
      altCustom: '#9147ff',
      altStrength: 12,
      showDeleted: true,
      timestamps: true,
      emotes7tv: true,
      emotesBttv: true,
      emotesFfz: true,
      history: true,
      autoClaim: true,
      fontSize: 13,
      firstMsgHighlight: true,
      enhanceNative: true,
      undoSeconds: 6,
      liveWatch: false,
      modPanelPos: 'over',            // 'over' — поверх чату, 'left' — зліва від чату
      showFlags: true,                // позначки біля ніка: 🆕 новий акаунт, 🔗, КАПС, ×N, ⚠, 📝
      followNotify: true,             // сповіщення про нових фоловерів з кнопкою «Бан: бот»
      followWarnText: 'Підозра на бота. Якщо ти жива людина — підтвердь попередження і привітайся в чаті 🙂',
      autoDrops: true,                // автозбір Twitch Drops на сторінці інвентарю
      keepAwake: true,                // не давати браузеру присипляти вкладки twitch.tv (бали, дропи)
      filterSound: true,
      filters: [],                    // { p, re, act: 'mark'|'delete'|'timeout'|'ban', d }
      reasons: ['спам', 'образи', 'реклама', 'спойлери', 'бот', 'флуд', 'капс'],
      reason: '',                     // причина за замовчуванням
      templates: ['Правила чату: без спаму, образ і реклами 🙏', 'Будь ласка, без спойлерів!', 'Не спамте, будь ласка 🙂']
    }
  };

  // Набори кольорів для чергування фону в чаті Twitch: [непарні, парні]
  const ALT_PALETTES = {
    neutral: { name: 'Нейтральний', a: 'rgba(127,127,127,.085)', b: 'transparent' },
    accent:  { name: 'Акцент теми', a: 'accent', b: 'transparent' },
    night:   { name: 'Нічне небо', a: 'rgba(80,120,255,.11)', b: 'rgba(150,80,255,.06)' },
    purple:  { name: 'Фіолет', a: 'rgba(145,71,255,.13)', b: 'transparent' },
    mint:    { name: 'М’ята', a: 'rgba(0,220,160,.10)', b: 'transparent' },
    sunset:  { name: 'Захід сонця', a: 'rgba(255,140,60,.11)', b: 'rgba(255,60,120,.06)' },
    sakura:  { name: 'Сакура', a: 'rgba(255,143,171,.12)', b: 'transparent' },
    ukraine: { name: 'Синьо-жовтий', a: 'rgba(0,91,187,.16)', b: 'rgba(255,213,0,.07)' },
    contrast:{ name: 'Контраст', a: 'rgba(255,255,255,.10)', b: 'rgba(0,0,0,.20)' },
    custom:  { name: 'Свій колір', a: 'custom', b: 'transparent' }
  };


  const TWITCH_SCOPES = [
    'chat:read', 'chat:edit',
    'moderator:manage:banned_users', 'moderator:manage:chat_messages',
    'moderator:manage:chat_settings', 'moderator:manage:announcements',
    'moderator:manage:shield_mode', 'moderator:manage:shoutouts',
    'moderation:read', 'user:read:follows',
    'moderator:read:followers', 'moderator:manage:warnings', 'moderator:manage:unban_requests',
    'moderator:read:blocked_terms', 'moderator:read:moderators', 'moderator:read:vips'
  ];

  function deepMerge(base, over) {
    if (Array.isArray(base)) return Array.isArray(over) ? over : base;
    if (base && typeof base === 'object') {
      const out = { ...base };
      if (over && typeof over === 'object') {
        for (const k of Object.keys(over)) out[k] = k in base ? deepMerge(base[k], over[k]) : over[k];
      }
      return out;
    }
    return over === undefined ? base : over;
  }

  async function loadSettings() {
    const { settings } = await chrome.storage.local.get('settings');
    return deepMerge(DEFAULTS, settings || {});
  }

  async function saveSettings(patch) {
    const cur = await loadSettings();
    const next = deepMerge(cur, patch);
    await chrome.storage.local.set({ settings: next });
    return next;
  }

  function themeVars(s) {
    const t = THEMES[s.theme] || THEMES.gx;
    return { ...t, accent: s.customAccent || t.accent };
  }

  globalThis.SD = { THEMES, ALT_PALETTES, DEFAULTS, TWITCH_SCOPES, deepMerge, loadSettings, saveSettings, themeVars };
})();
