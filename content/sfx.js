// Звуки друку і кліків на сайтах (як клавіатурні звуки в Opera GX).
// Вмикається в налаштуваннях SideDeck → Звуки; лише слухає натискання, вміст сторінок не читає.
// Адресний рядок і меню самого Vivaldi розширенню недоступні, тож там звуку не буде.
/* global SD, SDSFX */
(() => {
  if (globalThis.__sdSfx) return;
  globalThis.__sdSfx = true;

  let S = null;
  let custom = {};
  let ctx = null;
  const bufs = new Map();

  async function load() {
    try {
      S = await SD.loadSettings();
      custom = (await chrome.storage.local.get('sfxCustom')).sfxCustom || {};
    } catch (_) { S = null; }   // розширення оновилось — цей екземпляр скрипта більше не працює
  }
  load();
  try {
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && (ch.settings || ch.sfxCustom)) load(); });
  } catch (_) {}

  const ac = () => {
    ctx = ctx || new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  async function play(ev, variant) {
    const so = S && S.sounds;
    if (!so || !so.enabled || !so.ev || !so.ev[ev]) return;
    const c = ac();
    const cu = custom[ev];
    if (cu && cu.data) {
      let b = bufs.get(cu.id);
      if (!b) {
        try { b = await c.decodeAudioData(SDSFX.dataToBuf(cu.data)); bufs.set(cu.id, b); } catch (_) { return; }
      }
      SDSFX.playBuffer(c, b, so.pageVolume);
      return;
    }
    SDSFX.play(c, ev, so.pack, so.pageVolume, variant);
  }

  const NOT_TEXT = /^(checkbox|radio|range|color|file|button|submit|reset|image|hidden)$/i;
  const editable = (el) => !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !NOT_TEXT.test(el.type)));

  addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!editable(e.composedPath()[0] || e.target)) return;
    if (e.key.length !== 1 && !['Enter', 'Backspace', 'Delete', 'Tab'].includes(e.key)) return;
    play('key', e.key);
  }, true);

  const CLICKABLE = 'a[href],button,[role="button"],[role="tab"],[role="menuitem"],[role="link"],summary,label,select,input[type="checkbox"],input[type="radio"],input[type="submit"],input[type="button"]';
  addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    const t = e.composedPath()[0] || e.target;
    if (!t || !t.closest || !t.closest(CLICKABLE)) return;
    play('click');
  }, true);
})();
