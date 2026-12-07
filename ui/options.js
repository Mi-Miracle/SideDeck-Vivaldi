// Сторінка налаштувань SideDeck для Vivaldi: перехід з Chrome, Twitch, вигляд, інше.
/* global SD */
import { $, h, send, toast, icon, fill, applyTheme } from './util.js';
import { Pet, PET_COLORS } from './pet.js';

const app = { settings: null, tab: (location.hash.slice(1) || 'vivaldi') };
const TABS = [['vivaldi', 'Vivaldi'], ['twitch', 'Twitch'], ['look', 'Вигляд'], ['other', 'Інше']];

const set = (patch) => SD.saveSettings(patch);
const setTw = (patch) => SD.saveSettings({ twitch: patch });
const sw = (checked, fn) => h('span.sw', h('input', { type: 'checkbox', checked, on: { change: e => fn(e.target.checked) } }), h('i'));
const tog = (label, checked, fn, hint) => h('div', h('label.toggle', h('span', label), sw(checked, fn)), hint ? h('div.hint.tog-hint', hint) : null);
const range = (label, val, min, max, step, unit, fn) => {
  const out = h('b', val + unit);
  const r = h('input', { type: 'range', min, max, step, value: val });
  r.oninput = () => { out.textContent = r.value + unit; };
  r.onchange = () => fn(Number(r.value));
  return h('div.field', h('div.row.between', h('label.lbl', label), out), r);
};
const sect = (title) => h('h3.sect', title);
const copyBtn = (text) => h('button.mini', { title: 'Копіювати', on: { click: () => { navigator.clipboard.writeText(text); toast('Скопійовано'); } } }, '⧉');

// ───────── Vivaldi: як зібрати «як у GX» із вбудованих можливостей
function paneVivaldi() {
  const step = (n, title, ...body) => h('div.step', h('div.step-n', String(n)), h('div.grow', h('b', title), ...body));
  const panels = [
    ['Telegram', 'https://web.telegram.org/k/'],
    ['Instagram', 'https://www.instagram.com/'],
    ['ChatGPT', 'https://chatgpt.com/'],
    ['YouTube Music', 'https://music.youtube.com/'],
    ['YouTube', 'https://www.youtube.com/']
  ];
  return [
    sect('Бічна панель як в Opera GX — уже вбудована у Vivaldi'),
    h('p.hint', 'Старий SideDeck сам малював смугу, групи і панелі, і саме ця частина глючила з фоновими вкладками. У Vivaldi все це є з коробки, тож розширення відповідає лише за Twitch. Налаштування — хвилин п’ять:'),
    step(1, 'Вкладки зліва',
      h('p.hint', 'Налаштування Vivaldi → Вкладки (Tabs) → Розташування панелі вкладок (Tab Bar Position) → Ліворуч.')),
    step(2, 'Групи вкладок = Робочі простори (Workspaces)',
      h('p.hint', 'Кнопка робочих просторів — угорі панелі вкладок → New Workspace. Кожен простір показує тільки свої вкладки, як групи в GX. Правий клік по вкладці → перенести в інший простір.'),
      h('p.hint', 'Порада: у Налаштування → Вкладки → Workspaces можна додати правило, щоб twitch.tv сам відкривався в просторі «Стрім».')),
    step(3, 'Месенджери і музика = Веб-панелі (Web Panels)',
      h('p.hint', 'Унизу бічної панелі Vivaldi є «+» (Add Web Panel) — встав адресу. Адреси для копіювання:'),
      h('div.url-list', ...panels.map(([n, u]) => h('div.copyrow', h('span.u-name', n), h('code', u), copyBtn(u)))),
      h('p.hint', 'Панелі відкриваються мобільною версією сайту. Якщо сайт просить «завантаж застосунок» — кнопка «Desktop/Mobile» угорі панелі або правий клік по іконці → Show Desktop Version.')),
    step(4, 'Кольори як у GX',
      h('p.hint', 'Налаштування Vivaldi → Теми → редактор теми. Кольори GX: акцент ', h('code', '#fa1e4e'), ' фон ', h('code', '#121017'), ' панелі ', h('code', '#1b1822'), '.')),
    step(5, 'Економія пам’яті',
      h('p.hint', 'Налаштування Vivaldi → Вкладки → Memory Saver. SideDeck сам не дає присипляти вкладки twitch.tv, щоб бали й дропи збиралися (вимикається у вкладці Twitch).')),
    step(6, 'Перенести налаштування з Chrome',
      h('p.hint', 'У Chrome: смуга SideDeck → ⚙ → Інше → Експорт. Тут: вкладка «Інше» → Імпорт. Переносяться Twitch-налаштування, фільтри, причини, шаблони, тема і котик. Вхід у Twitch доведеться зробити ще раз — токен не експортується.'))
  ];
}

// ───────── Twitch
async function paneTwitch() {
  const tw = app.settings.twitch;
  const { twitchAuth } = await chrome.storage.local.get('twitchAuth');
  const auth = twitchAuth && twitchAuth.expiresAt > Date.now() ? twitchAuth : null;
  const { pointsStats, dropStats } = await chrome.storage.local.get(['pointsStats', 'dropStats']);
  const redirect = chrome.identity.getRedirectURL();

  const clientId = h('input.inp', { value: tw.clientId, placeholder: 'Client ID твого застосунку Twitch', spellcheck: false });
  clientId.onchange = () => setTw({ clientId: clientId.value.trim() });
  const words = h('input.inp', { value: tw.highlightWords.join(', '), placeholder: 'наприклад: symphoria, сім, адмін' });
  words.onchange = () => setTw({ highlightWords: words.value.split(',').map(x => x.trim()).filter(Boolean) });
  const doLogin = (type, data) => async (e) => {
    const btn = e.currentTarget;
    const txt = btn.textContent;
    btn.disabled = true; btn.textContent = 'Чекаю на Twitch…';
    try {
      const r = await send(type, data ? data() : {});
      toast(`Привіт, ${r.login}!` + (r.missing?.length ? ' Деяких дозволів для модерації бракує.' : ''), { kind: 'ok', ms: 5000 });
      render();
    } catch (er) { toast(er.message, { kind: 'err', ms: 9000 }); }
    finally { btn.disabled = false; btn.textContent = txt; }
  };
  const missing = auth ? SD.TWITCH_SCOPES.filter(sc => !(auth.scopes || []).includes(sc)) : [];
  const tokenInp = h('input.inp', { type: 'password', placeholder: 'oauth:… або сам токен', spellcheck: false });
  const account = auth
    ? h('div', h('div.acc', h('div.grow', 'Увійшов як ', h('b', auth.login)),
        h('button.btn', { on: { click: async () => { await send('twitchLogout'); toast('Вийшов з Twitch'); render(); } } }, 'Вийти')),
        missing.length ? h('div.md-note.warn', 'Бракує дозволів: ' + missing.join(', ') + '. Вийди і увійди знову, щоб модерація працювала повністю.') : null)
    : h('div',
        h('button.btn.primary.block', { on: { click: doLogin('twitchQuickLogin') } }, 'Увійти через Twitch'),
        h('p.hint', 'Відкриється вкладка, де треба натиснути «Authorize» у Twitch. Після цього вона сама закриється. Вхід іде через сервіс twitchtokengenerator.com — токен зберігається лише в цьому браузері.'),
        h('details.setup',
          h('summary', 'Інші способи входу'),
          h('p.hint', h('b', 'Вставити готовий токен'), ' (наприклад, з twitchtokengenerator.com з потрібними дозволами):'),
          h('div.row', tokenInp, h('button.btn', { on: { click: doLogin('twitchToken', () => ({ token: tokenInp.value })) } }, 'Увійти')),
          h('p.hint', { style: { marginTop: '12px' } }, h('b', 'Власний застосунок Twitch'), ' — найнадійніше:'),
          h('ol.hint',
            h('li', 'Відкрий ', h('a', { href: 'https://dev.twitch.tv/console/apps/create', target: '_blank' }, 'dev.twitch.tv/console'), ' (потрібна двофакторна автентифікація на акаунті) і створи застосунок.'),
            h('li', 'Category — Chat Bot, Client Type — Public.'),
            h('li', 'OAuth Redirect URLs:', h('div.copyrow', h('code', redirect), copyBtn(redirect))),
            h('li', 'Встав Client ID нижче і натисни кнопку.')),
          h('div.row', clientId, h('button.btn', { on: { click: doLogin('twitchLogin') } }, 'Увійти'))
        ));

  const acc = SD.themeVars(app.settings).accent;
  const col = (c, custom) => c === 'accent' ? `color-mix(in srgb, ${acc} ${tw.altStrength}%, transparent)`
    : c === 'custom' ? `color-mix(in srgb, ${custom} ${tw.altStrength}%, transparent)` : c;

  return [
    sect('Акаунт'),
    account,
    sect('Чат'),
    tog('Покращувати рідний чат на twitch.tv', tw.enhanceNative, v => setTw({ enhanceNative: v }),
      'Кнопка «Мод» біля поля вводу чату вмикає режим модератора: свайпи по повідомленнях і мод-панель.'),
    h('div.field', h('label.lbl', 'Мод-панель'), h('div.chips',
      ...[['over', 'Поверх чату'], ['left', 'Зліва від чату']].map(([id, l]) => h('button.chip' + ((tw.modPanelPos || 'over') === id ? '.sel' : ''), { on: { click: () => setTw({ modPanelPos: id }) } }, l)))),
    h('div.field', h('label.lbl', 'Додаткові слова для підсвічування'), words, h('div.hint', 'Твій нік підсвічується завжди. Через кому.')),
    tog('Звук при згадці', tw.sound, v => setTw({ sound: v })),
    h('div.row', { style: { gap: '10px', marginBottom: '14px' } },
      h('input', { type: 'range', min: 0.05, max: 1, step: 0.05, value: tw.soundVolume, on: { change: e => setTw({ soundVolume: Number(e.target.value) }) } }),
      h('button.btn', { title: 'Перевірити звук', on: { click: () => send('testSound') } }, icon('sound'))),
    tog('Чергувати фон повідомлень', tw.altRows, v => setTw({ altRows: v })),
    tw.altRows ? h('div.field', h('label.lbl', 'Кольори чергування'),
      h('div.pal-grid', ...Object.entries(SD.ALT_PALETTES).map(([id, p]) => h('button.pal-chip' + (tw.altPalette === id ? '.sel' : ''), {
        on: { click: () => setTw({ altPalette: id }) }
      }, h('span.pal-prev', ...[0, 1, 2, 3].map(i => h('i', { style: { background: i % 2 ? col(p.b, tw.altCustom) : col(p.a, tw.altCustom) } }))), p.name)))) : null,
    tw.altRows && tw.altPalette === 'custom' ? h('div.field', h('div.row.between', h('label.lbl', 'Свій колір'),
      h('input', { type: 'color', value: tw.altCustom, on: { change: e => setTw({ altCustom: e.target.value }) } }))) : null,
    tw.altRows && ['custom', 'accent'].includes(tw.altPalette) ? range('Яскравість смуг', tw.altStrength, 4, 35, 1, '%', v => setTw({ altStrength: v })) : null,
    tog('Видалені повідомлення показувати закресленими (як у 7TV)', tw.showDeleted, v => setTw({ showDeleted: v }), 'Працює для повідомлень, які встигли з’явитись у тебе в чаті.'),
    tog('Позначки біля ніка (🆕 новий акаунт, 🔗, КАПС, ×N, ⚠, 📝)', tw.showFlags, v => setTw({ showFlags: v })),
    range('Скільки секунд показувати «Скасувати» після муту/бану', tw.undoSeconds, 3, 15, 1, 'с', v => setTw({ undoSeconds: v })),

    sect('Сповіщення'),
    tog('Хто з моїх підписок в ефірі', tw.liveWatch, v => { setTw({ liveWatch: v }); setTimeout(() => send('liveRefresh'), 300); },
      'Список з’являється у вікні кнопки SideDeck, плюс сповіщення про старт. Перевірка раз на 2 хвилини.'),
    tog('Сповіщення про нових фоловерів (з кнопкою «Бан: бот»)', tw.followNotify, v => setTw({ followNotify: v }),
      'Для каналу, відкритого у вкладці twitch.tv, де ти модератор або стрімер.'),
    h('div.field', h('label.lbl', 'Текст попередження для підозрілих фоловерів'), (() => { const t = h('textarea.inp', { rows: 2, value: tw.followWarnText || '' }); t.onchange = () => setTw({ followWarnText: t.value.trim() }); return t; })()),

    sect('Автозбір'),
    tog('Автозбір балів каналу', tw.autoClaim, v => setTw({ autoClaim: v }),
      `Працює у відкритій вкладці twitch.tv зі стрімом. Зібрано бонусів: ${pointsStats?.claims || 0}.`),
    tog('Автозбір Twitch Drops', tw.autoDrops !== false, v => setTw({ autoDrops: v }),
      `Тримай відкритою вкладку twitch.tv/drops/inventory (можна в іншому робочому просторі). Отримано дропів: ${dropStats?.claims || 0}.`),
    tog('Не давати Vivaldi присипляти вкладки Twitch', tw.keepAwake !== false, v => setTw({ keepAwake: v }),
      'Інакше Memory Saver може приспати фонову вкладку, і бали з дропами перестануть збиратися.')
  ];
}

// ───────── Вигляд (мод-панель у чаті і котик)
function paneLook() {
  const s = app.settings;
  const themes = h('div.themes', ...Object.entries(SD.THEMES).map(([id, t]) => h('button.theme-chip' + (s.theme === id ? '.sel' : ''), {
    on: { click: () => set({ theme: id, customAccent: '' }) }
  }, h('span.sw3', h('i', { style: { background: t.bg } }), h('i', { style: { background: t.bg3 } }), h('i', { style: { background: t.accent } })), t.name)));
  const accent = h('input', { type: 'color', value: SD.themeVars(s).accent });
  accent.onchange = () => set({ customAccent: accent.value });
  const pet = s.pet || {};
  return [
    sect('Тема'),
    h('p.hint', 'Кольори мод-панелі, картки користувача і вікна SideDeck.'),
    h('div.field', themes),
    h('div.field', h('div.row.between', h('label.lbl', 'Свій колір акценту'), h('div.row', accent,
      s.customAccent ? h('button.btn', { on: { click: () => set({ customAccent: '' }) } }, 'Як у темі') : null))),
    tog('Світіння акценту', s.glow, v => set({ glow: v })),
    tog('Анімації', s.animations, v => set({ animations: v })),
    sect('Котик'),
    tog('Котик у вікні SideDeck', pet.enabled !== false, v => set({ pet: { enabled: v } }), 'Клік — погладити, подвійний клік — статистика вкладок. Розповідає про згадки, фоловерів, дропи й ефіри.'),
    pet.enabled !== false ? h('div.field', h('label.lbl', 'Окрас'), h('div.chips', ...Object.entries(PET_COLORS).map(([id, c]) =>
      h('button.chip' + ((pet.color || 'ginger') === id ? '.sel' : ''), { on: { click: () => set({ pet: { color: id } }) } }, c.name)))) : null,
    pet.enabled !== false ? h('div.field', h('label.lbl', 'Ім’я'), (() => { const i = h('input.inp', { value: pet.name || 'Мурчик', maxlength: 20 }); i.onchange = () => set({ pet: { name: i.value.trim() || 'Мурчик' } }); return i; })()) : null
  ];
}

// ───────── Інше
const KEEP = ['theme', 'customAccent', 'glow', 'animations', 'pet', 'twitch'];
function paneOther() {
  const exportBtn = h('button.btn', { on: { click: async () => {
    const { settings } = await chrome.storage.local.get('settings');
    const blob = new Blob([JSON.stringify(settings || SD.DEFAULTS, null, 2)], { type: 'application/json' });
    h('a', { href: URL.createObjectURL(blob), download: 'sidedeck-settings.json' }).click();
  } } }, 'Експорт');
  const file = h('input', { type: 'file', accept: '.json', style: { display: 'none' } });
  file.onchange = async () => {
    try {
      const data = JSON.parse(await file.files[0].text());
      // файл зі старого SideDeck для Chrome теж підходить: беремо лише те, що є в цій версії
      const picked = Object.fromEntries(KEEP.filter(k => k in data).map(k => [k, data[k]]));
      if (!Object.keys(picked).length) throw new Error('empty');
      await chrome.storage.local.set({ settings: SD.deepMerge(SD.DEFAULTS, picked) });
      toast('Налаштування імпортовано', { kind: 'ok' });
    } catch (_) { toast('Не вдалося прочитати файл', { kind: 'err' }); }
    file.value = '';
  };
  const resetBtn = h('button.btn.danger', 'Скинути все');
  resetBtn.onclick = async () => {
    if (!resetBtn.dataset.armed) { resetBtn.dataset.armed = 1; resetBtn.textContent = 'Точно?'; setTimeout(() => { delete resetBtn.dataset.armed; resetBtn.textContent = 'Скинути все'; }, 3000); return; }
    await chrome.storage.local.set({ settings: SD.DEFAULTS });
    toast('Налаштування скинуто');
  };
  return [
    sect('Гарячі клавіші'),
    h('p.hint', 'Alt+Shift+P — картинка в картинці для відео на сторінці. У чаті Twitch (режим модератора, наведи на повідомлення): T — наступне покарання, W — попередження, D — видалити, B — бан, U — розбан, R — відповісти, P — закріпити, I — картка.'),
    h('p.hint', h('a', { href: '#', on: { click: (e) => { e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); } } }, 'Змінити клавіші розширення')),
    sect('Резервна копія'),
    h('p.hint', 'Імпорт приймає і файл зі старого SideDeck для Chrome.'),
    h('div.row', { style: { flexWrap: 'wrap' } }, exportBtn, h('button.btn', { on: { click: () => file.click() } }, 'Імпорт'), resetBtn, file)
  ];
}

async function render() {
  app.settings = await SD.loadSettings();
  applyTheme(app.settings);
  if (!TABS.some(([id]) => id === app.tab)) app.tab = 'vivaldi';
  fill($('#nav'), TABS.map(([id, l]) => h('button.chip' + (app.tab === id ? '.sel' : ''), {
    on: { click: () => { app.tab = id; history.replaceState(null, '', '#' + id); render(); scrollTo(0, 0); } }
  }, l)));
  const keep = scrollY;
  const kids = app.tab === 'twitch' ? await paneTwitch() : app.tab === 'look' ? paneLook() : app.tab === 'other' ? paneOther() : paneVivaldi();
  fill($('#body'), kids);
  scrollTo(0, keep);
  app.pet?.render();
}

// не перемальовуємо, поки людина друкує в полі (інакше злетить фокус)
function typing() {
  const a = document.activeElement;
  return a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'range', 'color', 'file'].includes(a.type)));
}

async function init() {
  $('.ver').textContent = chrome.runtime.getManifest().version;
  await render();
  app.pet = new Pet(app, $('#pet'), () => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && (ch.settings || ch.twitchAuth) && !typing()) render();
  });
  addEventListener('hashchange', () => { app.tab = location.hash.slice(1) || 'vivaldi'; render(); });
}

init();
