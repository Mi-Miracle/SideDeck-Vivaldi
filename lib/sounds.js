// Звуки SideDeck у стилі Opera GX. Усе синтезується на льоту через Web Audio, без файлів.
// Підключається у фоновий offscreen-документ (звуки браузера), у сторінки сайтів (друк і кліки)
// і на сторінку налаштувань (прослуховування). Свій звук замість будь-якого — файлом у налаштуваннях.
(function () {
  const EVENTS = {
    tabOpen:   { name: 'Нова вкладка', group: 'browser' },
    tabClose:  { name: 'Закриття вкладки', group: 'browser' },
    tabSwitch: { name: 'Перемикання вкладок', group: 'browser' },
    download:  { name: 'Завантаження завершено', group: 'browser' },
    notify:    { name: 'Сповіщення: ефір, фоловер, дроп', group: 'twitch' },
    points:    { name: 'Зібрано бонус балів каналу', group: 'twitch' },
    mention:   { name: 'Згадка в чаті', group: 'twitch' },
    site:      { name: 'Сповіщення сайтів', group: 'sites' },
    key:       { name: 'Друк на сайтах', group: 'page' },
    click:     { name: 'Клік по кнопках і посиланнях', group: 'page' }
  };

  const PACKS = {
    gx:    { name: 'GX Неон',     base: 587.33, wave: 'triangle', cutoff: 5200, decay: 1,   detune: 9 },
    soft:  { name: 'М’які',       base: 523.25, wave: 'sine',     cutoff: 2600, decay: 1.5, detune: 0 },
    retro: { name: 'Ретро 8-біт', base: 440,    wave: 'square',   cutoff: 3400, decay: .75, detune: 0, gain: .5 },
    glass: { name: 'Скло',        base: 1046.5, wave: 'sine',     cutoff: 0,    decay: 2.2, detune: 0, bell: true }
  };

  // [півтони від бази, тривалість (с), затримка (с)]
  const NOTES = {
    tabOpen:   [[0, .07, 0], [7, .1, .055]],
    tabClose:  [[7, .07, 0], [0, .1, .055]],
    tabSwitch: [[12, .045, 0]],
    download:  [[0, .09, 0], [4, .09, .07], [7, .09, .14], [12, .25, .21]],
    notify:    [[7, .12, 0], [12, .3, .1]],
    points:    [[12, .06, 0], [16, .06, .05], [19, .06, .1], [24, .22, .15]]
  };

  function tone(c, out, { f, f2 = 0, dur, delay = 0, wave = 'sine', vol = .5, cutoff = 0, detune = 0, bell = false }) {
    const t = c.currentTime + delay + 0.005;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let dest = g;
    if (cutoff) {
      const fl = c.createBiquadFilter();
      fl.type = 'lowpass';
      fl.frequency.value = cutoff;
      fl.connect(g);
      dest = fl;
    }
    const osc = (freq, cents, type, level) => {
      const o = c.createOscillator();
      const og = c.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (f2) o.frequency.exponentialRampToValueAtTime(freq * f2 / f, t + dur * .7);
      o.detune.value = cents;
      og.gain.value = level;
      o.connect(og);
      og.connect(dest);
      o.start(t);
      o.stop(t + dur + 0.05);
    };
    osc(f, 0, wave, 1);
    if (detune) osc(f, detune, wave, .6);
    if (bell) osc(f * 2.76, 0, 'sine', .25);
    g.connect(out);
  }

  let noiseBuf = null;
  function noise(c) {
    if (noiseBuf && noiseBuf.sampleRate === c.sampleRate) return noiseBuf;
    const n = Math.floor(c.sampleRate * 0.08);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return (noiseBuf = b);
  }

  function tick(c, out, { freq, q = 1.2, dur = .03, vol = .5, type = 'bandpass', delay = 0 }) {
    const t = c.currentTime + delay + 0.002;
    const s = c.createBufferSource();
    const f = c.createBiquadFilter();
    const g = c.createGain();
    s.buffer = noise(c);
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    g.gain.setValueAtTime(Math.max(0.0002, vol), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(out);
    s.start(t);
    s.stop(t + dur + 0.01);
  }

  const rnd = (spread) => 1 - spread / 2 + Math.random() * spread;
  // висота «клавіші»: Enter нижче, пробіл товстіший, Backspace трохи нижче
  const keyPitch = (k) => k === 'Enter' ? .6 : k === ' ' ? .75 : k === 'Backspace' ? .85 : 1;

  const KEY = {
    gx: (c, o, v, k) => {
      const p = keyPitch(k);
      tick(c, o, { freq: 3200 * p * rnd(.16), q: 1.4, dur: .035, vol: v * .9 });
      tick(c, o, { freq: 180 * p, q: .7, dur: .05, vol: v * .5, type: 'lowpass' });
    },
    soft: (c, o, v, k) => tick(c, o, { freq: 900 * keyPitch(k) * rnd(.2), q: .8, dur: .05, vol: v * .9, type: 'lowpass' }),
    retro: (c, o, v, k) => tone(c, o, { f: (k === 'Enter' ? 660 : k === 'Backspace' ? 330 : 880) * (Math.random() < .5 ? 1 : 1.12), dur: .03, wave: 'square', vol: v * .22 }),
    glass: (c, o, v, k) => tone(c, o, { f: (k === 'Enter' ? 1568 : 2093) * rnd(.06), dur: .07, vol: v * .3, bell: true })
  };
  const CLICK = {
    gx: (c, o, v) => { tick(c, o, { freq: 2400, q: 2, dur: .025, vol: v * .7 }); tone(c, o, { f: 1174.7, dur: .04, wave: 'triangle', vol: v * .12 }); },
    soft: (c, o, v) => tick(c, o, { freq: 700, q: .8, dur: .04, vol: v * .8, type: 'lowpass' }),
    retro: (c, o, v) => tone(c, o, { f: 1320, dur: .025, wave: 'square', vol: v * .18 }),
    glass: (c, o, v) => tone(c, o, { f: 2637, dur: .05, vol: v * .22, bell: true })
  };

  // Окремі звуки сповіщень — можна поставити на будь-яку подію або на конкретний сайт
  const TONES = {
    chime:   { name: 'Дзвіночок', fn: (c, o, v) => { tone(c, o, { f: 1046.5, dur: .35, vol: v * .3, bell: true }); tone(c, o, { f: 1568, dur: .5, delay: .11, vol: v * .28, bell: true }); } },
    bubble:  { name: 'Бульбашка', fn: (c, o, v) => { tone(c, o, { f: 420, f2: 980, dur: .12, vol: v * .5 }); tone(c, o, { f: 640, f2: 1300, dur: .1, delay: .1, vol: v * .3 }); } },
    pop:     { name: 'Поп', fn: (c, o, v) => tone(c, o, { f: 700, f2: 260, dur: .09, vol: v * .55 }) },
    drop:    { name: 'Крапля', fn: (c, o, v) => { tone(c, o, { f: 1400, f2: 380, dur: .14, vol: v * .45 }); tone(c, o, { f: 1100, f2: 500, dur: .1, delay: .16, vol: v * .18 }); } },
    ping:    { name: 'Пінг', fn: (c, o, v) => tone(c, o, { f: 1760, dur: .45, vol: v * .3, bell: true }) },
    marimba: { name: 'Марімба', fn: (c, o, v) => { [[523.25, 0], [783.99, .12]].forEach(([f, d]) => { tone(c, o, { f, dur: .28, delay: d, vol: v * .4 }); tone(c, o, { f: f * 4, dur: .06, delay: d, vol: v * .12 }); }); } },
    coin:    { name: 'Монетка', fn: (c, o, v) => { tone(c, o, { f: 987.77, dur: .08, wave: 'square', vol: v * .16, cutoff: 4000 }); tone(c, o, { f: 1318.5, dur: .38, delay: .08, wave: 'square', vol: v * .16, cutoff: 4000 }); } },
    sparkle: { name: 'Іскри', fn: (c, o, v) => { [0, 4, 7, 11, 14].forEach((st, i) => tone(c, o, { f: 1318.5 * 2 ** (st / 12), dur: .16, delay: i * .045, vol: v * .2, bell: true })); } },
    knock:   { name: 'Стук', fn: (c, o, v) => { [0, .14].forEach(d => tone(c, o, { f: 190, f2: 120, dur: .1, delay: d, wave: 'triangle', vol: v * .7, cutoff: 900 })); } },
    alert:   { name: 'Сигнал', fn: (c, o, v) => { [0, .16].forEach(d => tone(c, o, { f: 880, dur: .11, delay: d, wave: 'triangle', vol: v * .35, cutoff: 3000 })); } },
    level:   { name: 'Рівень вгору', fn: (c, o, v) => { [0, 4, 7, 12].forEach((st, i) => tone(c, o, { f: 523.25 * 2 ** (st / 12), dur: i === 3 ? .3 : .08, delay: i * .07, wave: 'square', vol: v * .13, cutoff: 3500 })); } }
  };

  // Відомі сайти зі сповіщеннями: хост → назва і звук за замовчуванням
  const SITES = {
    'web.telegram.org': { name: 'Telegram', tone: 'bubble' },
    'web.whatsapp.com': { name: 'WhatsApp', tone: 'pop' },
    'discord.com':      { name: 'Discord', tone: 'ping' },
    'instagram.com':    { name: 'Instagram', tone: 'drop' },
    'mail.google.com':  { name: 'Gmail', tone: 'marimba' },
    'youtube.com':      { name: 'YouTube', tone: 'sparkle' },
    'twitch.tv':        { name: 'Twitch', tone: 'coin' },
    'app.slack.com':    { name: 'Slack', tone: 'knock' }
  };

  const clamp = (x) => Math.max(0, Math.min(1, Number(x) || 0));

  // toneId — окремий звук із TONES замість звуку з набору (для будь-якої події, крім друку й кліків)
  function play(c, ev, packId, volume = .5, variant, toneId) {
    const pack = PACKS[packId] || PACKS.gx;
    const out = c.destination;
    const v = clamp(volume) * (pack.gain || 1);
    if (!v) return;
    if (toneId && TONES[toneId] && ev !== 'key' && ev !== 'click') return TONES[toneId].fn(c, out, clamp(volume));
    if (ev === 'site') return TONES.chime.fn(c, out, clamp(volume));
    if (ev === 'key') return (KEY[packId] || KEY.gx)(c, out, v, variant);
    if (ev === 'click') return (CLICK[packId] || CLICK.gx)(c, out, v, variant);
    if (ev === 'mention') {
      // класичний «дзвіночок» SideDeck — однаковий у всіх наборах, щоб згадку впізнавати одразу
      tone(c, out, { f: 880, dur: .55, vol: clamp(volume) * .5 });
      tone(c, out, { f: 1318.5, dur: .5, delay: .09, vol: clamp(volume) * .45 });
      return;
    }
    const notes = NOTES[ev];
    if (!notes) return;
    const share = 1 / (pack.detune ? 1.6 : 1) / (pack.bell ? 1.25 : 1);
    for (const [st, dur, delay] of notes) {
      tone(c, out, {
        f: pack.base * 2 ** (st / 12), dur: dur * pack.decay, delay,
        wave: pack.wave, vol: v * .45 * share, cutoff: pack.cutoff, detune: pack.detune, bell: pack.bell
      });
    }
  }

  function playBuffer(c, buf, volume = .5) {
    const s = c.createBufferSource();
    const g = c.createGain();
    s.buffer = buf;
    g.gain.value = clamp(volume);
    s.connect(g);
    g.connect(c.destination);
    s.start();
  }

  // data:audio/...;base64,... → ArrayBuffer (без fetch, щоб не заважав CSP сайтів)
  function dataToBuf(data) {
    const bin = atob(String(data).slice(String(data).indexOf(',') + 1));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }

  // хост сайту → ключ у SITES (піддомени теж: www.instagram.com → instagram.com)
  const siteKey = (host) => Object.keys(SITES).find(k => host === k || host.endsWith('.' + k)) || null;

  globalThis.SDSFX = { EVENTS, PACKS, TONES, SITES, siteKey, play, playBuffer, dataToBuf };
})();
