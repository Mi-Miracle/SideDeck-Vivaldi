// Спливне вікно кнопки SideDeck на панелі Vivaldi: котик, хто в ефірі, швидкі перемикачі.
/* global SD */
import { $, h, send, toast, icon, fill, applyTheme } from './util.js';
import { Pet } from './pet.js';

const app = { settings: null };

const sw = (checked, fn) => h('span.sw', h('input', { type: 'checkbox', checked, on: { change: e => fn(e.target.checked) } }), h('i'));
const tog = (label, checked, fn) => h('label.toggle', h('span', label), sw(checked, fn));
const setTw = (patch) => SD.saveSettings({ twitch: patch });

async function renderAccount() {
  const { twitchAuth: a } = await chrome.storage.local.get('twitchAuth');
  const ok = a && a.expiresAt > Date.now();
  fill($('#acc'), ok
    ? ['Twitch: ', h('b', a.login)]
    : h('a', { href: '#', on: { click: (e) => { e.preventDefault(); openSettings('twitch'); } } }, 'Увійти в Twitch →'));
}

async function renderLive() {
  const tw = app.settings.twitch;
  const box = $('#live');
  if (!tw.liveWatch) { box.replaceChildren(); box.hidden = true; return; }
  const { liveNow = [] } = await chrome.storage.local.get('liveNow');
  box.hidden = false;
  fill(box,
    h('h3.sect', `В ефірі (${liveNow.length})`),
    liveNow.length
      ? liveNow.map(st => h('button.live-row', {
          title: st.title || '',
          on: { click: () => { chrome.tabs.create({ url: 'https://www.twitch.tv/' + st.login }); window.close(); } }
        },
          h('img', { src: st.avatar || '../icons/48.png', alt: '' }),
          h('span.grow', h('b', st.name), h('span.hint', st.game || '')),
          h('span.viewers', '● ' + st.viewers)))
      : h('div.hint', 'Зараз ніхто з підписок не стрімить.'));
}

function renderQuick() {
  const tw = app.settings.twitch;
  fill($('#quick'),
    tog('Інструменти в чаті Twitch', tw.enhanceNative, v => setTw({ enhanceNative: v })),
    tog('Звук при згадці', tw.sound, v => setTw({ sound: v })),
    tog('Звуки браузера', app.settings.sounds.enabled, v => SD.saveSettings({ sounds: { enabled: v } })),
    tog('Автозбір балів', tw.autoClaim, v => setTw({ autoClaim: v })),
    tog('Автозбір дропів', tw.autoDrops !== false, v => setTw({ autoDrops: v })),
    h('div.row.pop-actions',
      h('button.btn', { title: 'Винести відео з поточної вкладки в окреме вікно (Alt+Shift+P)', on: { click: pipNow } }, icon('pip'), ' Відео у вікні'),
      h('button.btn', { on: { click: () => openSettings() } }, icon('gear'), ' Налаштування')),
    h('button.btn.primary.block', { style: { marginTop: '8px' }, title: 'Пост в Telegram-канал з постером гри чи фільму (Alt+Shift+A)', on: { click: () => { chrome.tabs.create({ url: chrome.runtime.getURL('ui/announce.html') }); window.close(); } } }, '📣 Анонс у Telegram')
  );
}

async function renderStats() {
  const { pointsStats, dropStats } = await chrome.storage.local.get(['pointsStats', 'dropStats']);
  $('#stats').textContent = `Зібрано бонусів: ${pointsStats?.claims || 0} · дропів: ${dropStats?.claims || 0}`;
}

async function pipNow() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  try {
    const r = await send('pip', { tabId: tab.id });
    if (r === 'none') toast('На цій сторінці немає відео', { kind: 'err' });
    else window.close();
  } catch (e) { toast(e.message, { kind: 'err', ms: 5000 }); }
}

function openSettings(section) {
  const url = chrome.runtime.getURL('ui/options.html') + (section ? '#' + section : '');
  chrome.tabs.create({ url });
  window.close();
}

async function render() {
  app.settings = await SD.loadSettings();
  applyTheme(app.settings);
  renderQuick();
  await Promise.all([renderAccount(), renderLive(), renderStats()]);
  app.pet?.render();
}

async function init() {
  $('#settings').append(icon('gear'));
  $('#settings').onclick = () => openSettings();
  await render();
  app.pet = new Pet(app, $('#pet'), () => {});
  // свіжа подія (згадка, фоловер, дроп) — котик розповість про неї, щойно відкриєш вікно
  const { petEvent } = await chrome.storage.session.get('petEvent').catch(() => ({}));
  if (petEvent && Date.now() - petEvent.at < 10 * 60 * 1000) setTimeout(() => app.pet.onEvent({ ...petEvent, at: Date.now() }), 250);
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && (ch.settings || ch.liveNow || ch.twitchAuth || ch.pointsStats || ch.dropStats)) render();
  });
  send('liveRefresh').catch(() => {});
}

init();
