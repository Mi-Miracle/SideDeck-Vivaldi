// Фоновий документ для звуків SideDeck (service worker сам грати звук не вміє).
// Синтез — у lib/sounds.js; свої звуки приходять як data-URL і кешуються, поки документ живий.
/* global SDSFX */
let ctx = null;
const ac = () => {
  ctx = ctx || new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
};
const bufs = new Map();

chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (!m || m.type !== 'sfx') return false;
  const c = ac();
  if (m.customId) {
    const b = bufs.get(m.customId);
    if (b) { SDSFX.playBuffer(c, b, m.volume); respond({ ok: true }); return false; }
    if (!m.customData) { respond({ need: true }); return false; }
    c.decodeAudioData(SDSFX.dataToBuf(m.customData)).then(
      (buf) => { bufs.set(m.customId, buf); SDSFX.playBuffer(c, buf, m.volume); respond({ ok: true }); },
      () => { SDSFX.play(c, m.ev, m.pack, m.volume, undefined, m.tone); respond({ ok: false }); }
    );
    return true;
  }
  SDSFX.play(c, m.ev, m.pack, m.volume, undefined, m.tone);
  respond({ ok: true });
  return false;
});
