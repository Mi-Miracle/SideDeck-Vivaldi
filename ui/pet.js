// Улюбленець у смузі: піксельний котик. Кліпає, махає хвостом, засинає, коли тебе довго немає,
// радіє, коли гладиш, і реагує на події (згадки, фоловери, дропи, сон вкладок).
import { h, send } from './util.js';

const MAP = [
  '................',
  '..k.........k...',
  '.kbk.......kbk..',
  '.kbbk.....kbbk..',
  '.kbpbkkkkkbpbk..',
  '.kbbbbbbbbbbbk..',
  '.kbbebbbbbebbk..',
  '.kbbbbbnbbbbbk..',
  '..kbbwwwwwbbk...',
  '...kkbbbbbkk....',
  '..kbbbwwwbbbk.tt',
  '.kbbbbwwwbbbbkt.',
  '.kbbbbwwwbbbbkt.',
  '.kbbbbbbbbbbbkt.',
  '.kbdbbbbbbbdbk..',
  '..kkkkkkkkkkk...'
];

export const PET_COLORS = {
  ginger: { name: 'Рудий', b: '#f2994a', d: '#c46a25', w: '#fff1dc', k: '#3b2416', e: '#2b1a10', p: '#ff9eb0', n: '#ff7a95' },
  grey:   { name: 'Сірий', b: '#a3a8b0', d: '#6f747c', w: '#eef0f3', k: '#24262b', e: '#15171a', p: '#ffb3c2', n: '#ff8fa5' },
  black:  { name: 'Чорний', b: '#34343c', d: '#1f1f24', w: '#55555f', k: '#0b0b0d', e: '#ffd23f', p: '#e88aa0', n: '#e88aa0' },
  white:  { name: 'Білий', b: '#f4f4f6', d: '#d2d3d8', w: '#ffffff', k: '#5b5d66', e: '#3a6cf0', p: '#ffb3c2', n: '#ff8fa5' },
  calico: { name: 'Плямистий', b: '#f6efe6', d: '#e08a3c', w: '#ffffff', k: '#3a2b22', e: '#2b1a10', p: '#ffb3c2', n: '#ff8fa5' },
  accent: { name: 'Колір теми', b: 'var(--accent)', d: 'color-mix(in srgb, var(--accent) 60%, #000)', w: 'color-mix(in srgb, var(--accent) 25%, #fff)', k: '#14121a', e: '#14121a', p: '#ffb3c2', n: '#ff8fa5' }
};

const PHRASES = [
  'Мур 💜', 'Ще погладь!', 'Мрррр…', 'Я слідкую за чатом 👀', 'Хто тут ботів банить? Ти!',
  'Може перерва на чай? ☕', 'Мяу! Стрім сьогодні буде?', 'Тсс… я охороняю вкладки', 'Ти найкращий модер 🛡',
  'Обійми котика 🐾', 'Мені скучно, відкрий YouTube Music 🎵'
];

function svgFor(c) {
  const cells = [];
  MAP.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === '.') return;
    const fill = ch === 't' ? c.d : c[ch] || c.b;
    const cls = ch === 'e' ? 'eye' : ch === 't' ? 'tail' : '';
    cells.push({ x, y, fill, cls });
  }));
  const rect = (p) => `<rect x="${p.x}" y="${p.y}" width="1.02" height="1.02" fill="${p.fill}"/>`;
  return `<svg viewBox="0 0 16 16" shape-rendering="crispEdges">
    <g class="body">${cells.filter(p => !p.cls).map(rect).join('')}
      <g class="eyes">${cells.filter(p => p.cls === 'eye').map(p => `<rect class="eye" x="${p.x}" y="${p.y}" width="1.02" height="1.02" fill="${p.fill}"/>`).join('')}</g>
    </g>
    <g class="tail">${cells.filter(p => p.cls === 'tail').map(rect).join('')}</g>
  </svg>`;
}

export class Pet {
  constructor(app, mountEl, onBubble) {
    this.app = app;
    this.el = mountEl;
    this.onBubble = onBubble;  // (true|false) — розширити iframe під бульбашку
    this.state = 'idle';
    this.bubbleT = null;
    this.moodT = null;
    this.el.addEventListener('click', () => this.pet());
    this.el.addEventListener('dblclick', (e) => { e.preventDefault(); this.stats(); });
    this.el.addEventListener('mouseenter', () => { if (this.state === 'sleep') this.wake(); send('petPing').catch(() => {}); });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'session' && ch.petEvent?.newValue) this.onEvent(ch.petEvent.newValue);
    });
    setInterval(() => this.checkIdle(), 20000);
    this.render();
    setTimeout(() => this.checkIdle(), 1500);
  }

  get cfg() { return this.app.settings.pet || { enabled: true, color: 'ginger', name: 'Мурчик' }; }

  render() {
    const cfg = this.cfg;
    this.el.style.display = cfg.enabled ? '' : 'none';
    if (!cfg.enabled) return;
    const c = PET_COLORS[cfg.color] || PET_COLORS.ginger;
    if (this._color !== cfg.color) {
      this._color = cfg.color;
      this.el.innerHTML = svgFor(c) + '<span class="zzz">z</span>';
    }
    this.el.title = `${cfg.name || 'Котик'} — погладь (клік), статистика (подвійний клік)`;
    this.el.className = 'pet ' + this.state;
  }

  setState(st, ms) {
    clearTimeout(this.moodT);
    this.state = st;
    this.render();
    if (ms) this.moodT = setTimeout(() => { this.state = 'idle'; this.render(); this.checkIdle(); }, ms);
  }

  say(text, ms = 3800) {
    const b = document.getElementById('pet-bubble');
    if (!b || !this.cfg.enabled) return;
    const r = this.el.getBoundingClientRect();
    b.textContent = text;
    b.style.top = Math.max(8, r.top + r.height / 2 - 20) + 'px';
    b.classList.add('show');
    this.onBubble(true);
    clearTimeout(this.bubbleT);
    this.bubbleT = setTimeout(() => this.hideBubble(), ms);
  }
  hideBubble() {
    const b = document.getElementById('pet-bubble');
    b?.classList.remove('show');
    clearTimeout(this.bubbleT);
    setTimeout(() => this.onBubble(false), 200);
  }

  hearts(n = 3) {
    for (let i = 0; i < n; i++) {
      const s = h('span.heart', '♥');
      s.style.left = (10 + Math.random() * 22) + 'px';
      s.style.animationDelay = (i * 0.12) + 's';
      this.el.append(s);
      setTimeout(() => s.remove(), 1400);
    }
  }

  pet() {
    if (!this.cfg.enabled) return;
    send('petPing').catch(() => {});
    this.setState('happy', 2200);
    this.hearts(3);
    this.say(PHRASES[Math.floor(Math.random() * PHRASES.length)]);
  }

  wake() {
    this.setState('stretch', 1200);
    this.say(['Мяу? Ти повернувся! 😺', 'Ааа… я просто прикрив очі', 'Доброго… якого там часу? 😸'][Math.floor(Math.random() * 3)], 3000);
  }

  async stats() {
    const tabs = await chrome.tabs.query({});
    const sleeping = tabs.filter(t => t.discarded).length;
    const audible = tabs.filter(t => t.audible).length;
    this.setState('happy', 1800);
    this.say(`Вкладок: ${tabs.length} · сплять: ${sleeping}${audible ? ` · грають: ${audible}` : ''} 🐾`, 4500);
  }

  onEvent(ev) {
    if (!this.cfg.enabled || document.visibilityState !== 'visible' || Date.now() - ev.at > 5000) return;
    const mood = { mention: 'alert', follow: 'excited', filter: 'alert', drop: 'excited', live: 'excited', sleep: 'sleepy' }[ev.kind] || 'excited';
    this.setState(mood, 3000);
    if (mood === 'excited') this.hearts(2);
    this.say(ev.text, 4500);
  }

  async checkIdle() {
    if (!this.cfg.enabled || ['happy', 'excited', 'alert', 'stretch'].includes(this.state)) return;
    let last = Date.now();
    try { last = (await chrome.storage.session.get('lastAct')).lastAct || Date.now(); } catch (_) {}
    const hour = new Date().getHours();
    const away = Date.now() - last > 5 * 60 * 1000;
    const night = hour >= 1 && hour < 6;
    const next = away ? 'sleep' : night ? 'sleepy' : 'idle';
    if (next !== this.state) { this.state = next; this.render(); }
  }
}
