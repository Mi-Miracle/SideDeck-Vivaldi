// Звук SideDeck: «дзвіночок» згадки в чаті. Усе синтезується на льоту — без файлів.
let ctx = null;
const ac = () => (ctx = ctx || new AudioContext());

function env(g, t, peak, dur) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}

// tone(частота від, до, тривалість, тип, затримка)
function tone(vol, f1, f2, dur, type = 'sine', delay = 0, filter = 0) {
  const c = ac();
  const t = c.currentTime + delay;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f1, t);
  if (f2 && f2 !== f1) o.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.8);
  env(g, t, vol, dur);
  let node = o;
  if (filter) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = filter; o.connect(f); node = f; }
  node.connect(g);
  g.connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function ding(volume = 0.6) {
  tone(volume * 0.5, 880, 880, 0.55);
  tone(volume * 0.45, 1318.5, 1318.5, 0.5, 'sine', 0.09);
}

chrome.runtime.onMessage.addListener((m) => {
  if (!m) return;
  if (m.type === 'ding') ding(m.volume);
});
