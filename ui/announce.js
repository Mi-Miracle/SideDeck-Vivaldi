// Анонс стріму в Telegram: назва гри чи фільму + дата й час → постер знаходиться сам →
// прев'ю поста → «Надіслати». Публікує бот, якого ти додала адміністратором у свій канал.
/* global SD */
import { $, h, toast, fill, applyTheme, esc } from './util.js';

const KEY = 'tgAnnounce';
const TYPES = {
  game:   { name: '🎮 Гра',    emoji: '🎮', action: 'Граємо в' },
  movie:  { name: '🎬 Фільм',  emoji: '🎬', action: 'Дивимось фільм' },
  series: { name: '📺 Серіал', emoji: '📺', action: 'Дивимось серіал' },
  other:  { name: '✨ Інше',   emoji: '✨', action: 'Стрім:' }
};
const DEFAULT_TEMPLATE = '{emoji} <b>{action} «{title}»</b> ({year})\n\n🗓 {date} о {time}\n{note}\n\n🔴 Приєднуйтесь: {link}';
const VARS = {
  emoji: 'смайл типу', action: '«Граємо в» / «Дивимось фільм»…', title: 'назва', year: 'рік (рядок зникне, якщо року нема)',
  date: '«сьогодні», «завтра» або «у середу, 10 грудня»', time: 'час', note: 'твоя примітка', about: 'короткий опис зі знайденого', link: 'посилання на стрім'
};
const CFG_DEFAULTS = { token: '', chat: '', tmdbKey: '', template: DEFAULT_TEMPLATE, links: [], link: '', time: '20:00', silent: false, pin: false, about: false, type: 'game' };
const CAPTION_MAX = 1024;

const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const st = {
  cfg: null, settings: null, type: 'game', title: '', date: today(), time: '20:00', note: '', link: '',
  results: [], picked: null, searching: false, searchedFor: '', captionEdited: false, caption: '', sending: false, sent: null
};

const saveCfg = async (patch) => { Object.assign(st.cfg, patch); await chrome.storage.local.set({ [KEY]: st.cfg }); };

// ───────────────────────── Пошук постерів ─────────────────────────
const enc = encodeURIComponent;
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${new URL(url).hostname}: ${r.status}`);
  return r.json();
}
const yearOf = (s) => (String(s || '').match(/\b(18|19|20)\d{2}\b/) || [''])[0];
const firstSentence = (s) => { s = String(s || '').trim(); const m = s.match(/^.{20,280}?[.!?](\s|$)/); return (m ? m[0] : s.slice(0, 280)).trim(); };
const cleanTitle = (t) => String(t || '').replace(/\s*\([^)]*\)\s*$/, '').trim();

async function steam(q) {
  const r = await getJSON(`https://store.steampowered.com/api/storesearch/?term=${enc(q)}&l=ukrainian&cc=UA`);
  return (r.items || []).filter(x => !/soundtrack|\bost\b|artbook|\bdlc\b|season pass/i.test(x.name)).slice(0, 6).map(x => {
    const base = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${x.id}`;
    return {
      src: 'Steam', title: x.name, img: `${base}/library_600x900_2x.jpg`, fallback: `${base}/header.jpg`,
      more: async () => {
        const d = (await getJSON(`https://store.steampowered.com/api/appdetails?appids=${x.id}&l=ukrainian&filters=basic,release_date`))[x.id]?.data || {};
        return { year: yearOf(d.release_date?.date), about: firstSentence(d.short_description) };
      }
    };
  });
}

async function wiki(q, lang, suffix) {
  const url = `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search`
    + `&gsrsearch=${enc((q + ' ' + suffix).trim())}&gsrlimit=8&prop=pageimages|extracts&exintro=1&explaintext=1`
    + '&exsentences=2&exlimit=max&piprop=thumbnail&pithumbsize=900&pilicense=any';
  const pages = Object.values((await getJSON(url)).query?.pages || {}).sort((a, b) => a.index - b.index);
  const ql = q.toLowerCase();
  return pages.filter(p => p.thumbnail?.source && !/\.svg/i.test(p.thumbnail.source))
    // сторінка з назвою, схожою на запит, — вище (а не «Список нагород…»)
    .sort((a, b) => (b.title.toLowerCase().includes(ql) ? 1 : 0) - (a.title.toLowerCase().includes(ql) ? 1 : 0))
    .slice(0, 4)
    .map(p => ({ src: `Вікіпедія ${lang}`, title: cleanTitle(p.title), img: p.thumbnail.source, year: yearOf(p.extract), about: firstSentence(p.extract) }));
}

async function itunesTv(q) {
  const r = await getJSON(`https://itunes.apple.com/search?term=${enc(q)}&media=tvShow&entity=tvSeason&limit=10&country=us`);
  const seen = new Set();
  return (r.results || []).filter(x => x.artworkUrl100 && !seen.has(x.artistName) && seen.add(x.artistName)).slice(0, 4).map(x => ({
    src: 'Apple TV', title: x.artistName || x.collectionName, img: x.artworkUrl100.replace(/\d+x\d+bb/, '1000x1000bb'), square: true,
    year: yearOf(x.releaseDate), about: firstSentence(x.longDescription)
  }));
}

async function tmdb(q, kind) {
  const k = (st.cfg.tmdbKey || '').trim();
  if (!k) return [];
  const v4 = k.length > 60;   // довгий ключ — це «API Read Access Token»
  const url = `https://api.themoviedb.org/3/search/${kind}?query=${enc(q)}&language=uk-UA&include_adult=false${v4 ? '' : '&api_key=' + enc(k)}`;
  const r = await getJSON(url, v4 ? { headers: { Authorization: 'Bearer ' + k } } : undefined);
  return (r.results || []).filter(x => x.poster_path).slice(0, 6).map(x => ({
    src: 'TMDB', title: x.title || x.name, img: `https://image.tmdb.org/t/p/w780${x.poster_path}`,
    year: yearOf(x.release_date || x.first_air_date), about: firstSentence(x.overview)
  }));
}

const PROVIDERS = {
  game:   (q) => [steam(q), wiki(q, 'uk', 'відеогра'), wiki(q, 'en', 'video game')],
  movie:  (q) => [tmdb(q, 'movie'), wiki(q, 'uk', 'фільм'), wiki(q, 'en', 'film')],
  series: (q) => [tmdb(q, 'tv'), wiki(q, 'uk', 'серіал'), itunesTv(q), wiki(q, 'en', 'TV series')],
  other:  (q) => [wiki(q, 'uk', ''), wiki(q, 'en', '')]
};

async function search() {
  const q = st.title.trim();
  if (!q) { toast('Напиши назву'); $('#title')?.focus(); return; }
  st.searching = true; st.results = []; st.searchedFor = q;
  renderResults();
  const settled = await Promise.allSettled(PROVIDERS[st.type](q));
  const seen = new Set();
  st.results = settled.flatMap(x => x.status === 'fulfilled' ? x.value : []).filter(x => !seen.has(x.img) && seen.add(x.img));
  const errs = settled.filter(x => x.status === 'rejected').map(x => x.reason?.message);
  st.searching = false;
  if (errs.length && !st.results.length) toast('Пошук не вдався: ' + errs.join(', '), { kind: 'err', ms: 7000 });
  if (st.results.length && !(st.picked && st.picked.own)) await pick(st.results[0], { auto: true });
  renderResults();
  renderPreview();
}

async function pick(item, { auto = false } = {}) {
  st.picked = item;
  if (!auto && item.title && !item.own) { st.title = item.title; const t = $('#title'); if (t) t.value = item.title; }
  if (item.more && !item.loaded) {
    item.loaded = true;
    try { Object.assign(item, await item.more()); } catch (_) {}
  }
  renderResults();
  renderPreview();
}

// свій постер: файл, вставка з буфера або посилання
function ownImage(file) {
  if (!file || !/^image\//.test(file.type)) { toast('Це не картинка', { kind: 'err' }); return; }
  if (file.size > 10 * 1024 * 1024) { toast('Картинка завелика — до 10 МБ', { kind: 'err' }); return; }
  pick({ own: true, src: 'Свій', title: '', img: URL.createObjectURL(file), file });
}
addEventListener('paste', (e) => {
  const f = [...(e.clipboardData?.files || [])].find(x => /^image\//.test(x.type));
  if (f) { e.preventDefault(); ownImage(f); toast('Постер вставлено з буфера', { kind: 'ok' }); }
});

// ───────────────────────── Текст поста ─────────────────────────
const WD = ['у неділю', 'у понеділок', 'у вівторок', 'у середу', 'у четвер', 'у п’ятницю', 'у суботу'];
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00');
  const t0 = new Date(today() + 'T00:00');
  const diff = Math.round((d - t0) / 864e5);
  if (diff === 0) return 'сьогодні';
  if (diff === 1) return 'завтра';
  return `${WD[d.getDay()]}, ${d.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' })}`;
}
const normLink = (u) => { u = String(u || '').trim(); return !u ? '' : /^https?:\/\//i.test(u) ? u : 'https://' + u; };

function buildCaption() {
  const t = TYPES[st.type];
  const p = st.picked || {};
  const vars = {
    emoji: t.emoji, action: t.action, title: esc(st.title.trim()), year: p.year || '',
    date: fmtDate(st.date), time: st.time, note: esc(st.note.trim()), about: esc(p.about || ''), link: esc(normLink(st.link))
  };
  let tpl = st.cfg.template || DEFAULT_TEMPLATE;
  if (st.cfg.about && !tpl.includes('{about}')) tpl = tpl.replace('\n', '\n\n<i>{about}</i>\n');
  const lines = tpl.split('\n').map(line => {
    const had = /\{\w+\}/.test(line);
    let empty = false;
    let out = line
      .replace(/\s*\(\{(\w+)\}\)/g, (m, k) => (k in vars && !vars[k]) ? ((empty = true), '') : m)
      .replace(/\{(\w+)\}/g, (m, k) => !(k in vars) ? m : vars[k] || ((empty = true), ''));
    // рядок, у якому лишились тільки смайли й розділові знаки, бо змінна порожня, — прибираємо
    if (had && empty && !/[\p{L}\p{N}]/u.test(out.replace(/<[^>]*>/g, ''))) return null;
    return out;
  }).filter(x => x !== null);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// безпечне прев'ю: лише ті теги, які розуміє Telegram
const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'INS', 'S', 'STRIKE', 'DEL', 'A', 'CODE', 'PRE', 'BLOCKQUOTE', 'TG-SPOILER', 'SPAN']);
function safeNodes(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const walk = (n) => [...n.childNodes].map(c => {
    if (c.nodeType === 3) return document.createTextNode(c.textContent);
    if (c.nodeType !== 1) return null;
    if (!ALLOWED.has(c.tagName)) return walk(c);
    const el = document.createElement(c.tagName === 'TG-SPOILER' ? 'span' : c.tagName);
    if (c.tagName === 'A' && /^https?:/i.test(c.getAttribute('href') || '')) { el.href = c.getAttribute('href'); el.target = '_blank'; }
    el.append(...walk(c).flat().filter(Boolean));
    return el;
  }).flat().filter(Boolean);
  return walk(doc.body.firstChild);
}
// посилання в тексті Telegram робить клікабельними сам — показуємо так само
function linkify(nodes) {
  const re = /https?:\/\/[^\s<]+/g;
  const fix = (n) => {
    if (n.nodeType === 3) {
      const t = n.textContent; if (!re.test(t)) return n; re.lastIndex = 0;
      const frag = document.createDocumentFragment(); let i = 0, m;
      while ((m = re.exec(t))) { frag.append(t.slice(i, m.index), h('a', { href: m[0], target: '_blank' }, m[0])); i = m.index + m[0].length; }
      frag.append(t.slice(i)); return frag;
    }
    if (n.tagName !== 'A') [...n.childNodes].forEach(c => c.replaceWith(fix(c)));
    return n;
  };
  return nodes.map(fix);
}
const textLen = (html) => safeNodes(html).map(n => n.textContent).join('').length;

// ───────────────────────── Telegram ─────────────────────────
function tgError(desc) {
  const d = String(desc || '');
  if (/unauthorized|^not found$/i.test(d) || d === '404') return 'Невірний токен бота — перевір його в ⚙';
  if (/chat not found/i.test(d)) return 'Канал не знайдено. Перевір @назву і що бот доданий у канал адміністратором';
  if (/not enough rights|have no rights|need administrator|not a member/i.test(d)) return 'Бот не має права публікувати в каналі — дай йому права адміністратора «Публікувати повідомлення»';
  if (/can't parse entities/i.test(d)) return 'Помилка в HTML-розмітці шаблону: ' + d.replace(/^.*?: /, '');
  if (/caption is too long/i.test(d)) return 'Підпис задовгий (до 1024 символів)';
  if (/wrong file|failed to get http url|wrong type of the web page content|IMAGE_PROCESS_FAILED/i.test(d)) return 'Telegram не зміг узяти цю картинку — вибери інший постер';
  return 'Telegram: ' + d;
}
async function tg(method, params = {}, file) {
  const token = (st.cfg.token || '').trim();
  if (!token) throw new Error('Спочатку додай токен бота в ⚙ Бот і шаблон');
  const fd = new FormData();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  if (file) fd.append(file.field, file.blob, file.name);
  let r;
  try { r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', body: fd }); }
  catch (_) { throw new Error('Немає зв’язку з Telegram'); }
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(tgError(j.description || r.status));
  return j.result;
}
const postLink = (msg) => msg.chat.username ? `https://t.me/${msg.chat.username}/${msg.message_id}` : `https://t.me/c/${String(msg.chat.id).replace(/^-100/, '')}/${msg.message_id}`;

async function sendPost() {
  const caption = st.caption;
  if (!st.cfg.chat.trim()) { toast('Вкажи канал у ⚙ Бот і шаблон', { kind: 'err' }); openCfg(true); return; }
  if (textLen(caption) > (st.picked ? CAPTION_MAX : 4096)) { toast('Текст задовгий для Telegram', { kind: 'err' }); return; }
  st.sending = true; renderPreview();
  try {
    const base = { chat_id: st.cfg.chat.trim(), parse_mode: 'HTML', disable_notification: st.cfg.silent || undefined };
    let msg;
    if (st.picked) {
      let blob = st.picked.file || null;
      if (!blob) {
        try {
          const r = await fetch(st.picked.shown || st.picked.img);
          if (r.ok) blob = await r.blob();
        } catch (_) {}
      }
      msg = blob && blob.size < 10 * 1024 * 1024
        ? await tg('sendPhoto', { ...base, caption }, { field: 'photo', blob, name: 'poster.jpg' })
        : await tg('sendPhoto', { ...base, caption, photo: st.picked.shown || st.picked.img });
    } else {
      msg = await tg('sendMessage', { ...base, text: caption, link_preview_options: { is_disabled: true } });
    }
    let pinErr = '';
    if (st.cfg.pin) {
      try { await tg('pinChatMessage', { chat_id: base.chat_id, message_id: msg.message_id, disable_notification: true }); }
      catch (e) { pinErr = 'Не вдалося закріпити: бот не має права закріплювати.'; }
    }
    st.sent = { url: postLink(msg), at: Date.now(), pinErr };
    await saveCfg({ time: st.time, link: st.link, type: st.type, links: [...new Set([normLink(st.link), ...(st.cfg.links || [])].filter(Boolean))].slice(0, 8) });
    toast('Анонс опубліковано 🎉', { kind: 'ok', ms: 5000 });
  } catch (e) {
    toast(e.message, { kind: 'err', ms: 9000 });
  } finally {
    st.sending = false; renderPreview();
  }
}

// ───────────────────────── Інтерфейс ─────────────────────────
function renderForm() {
  const title = h('input.inp#title', { value: st.title, placeholder: 'Назва гри або фільму', autocomplete: 'off', spellcheck: false });
  title.oninput = () => { st.title = title.value; renderPreview(); };
  title.onkeydown = (e) => { if (e.key === 'Enter') search(); };
  const date = h('input.inp', { type: 'date', value: st.date });
  date.onchange = () => { st.date = date.value; renderPreview(); };
  const time = h('input.inp', { type: 'time', value: st.time });
  time.onchange = () => { st.time = time.value; renderPreview(); };
  const note = h('textarea.inp', { rows: 2, value: st.note, placeholder: 'Примітка (необов’язково): з ким граємо, що буде на стрімі…' });
  note.oninput = () => { st.note = note.value; renderPreview(); };
  const link = h('input.inp', { value: st.link, placeholder: 'twitch.tv/твій_канал', list: 'links', spellcheck: false });
  link.oninput = () => { st.link = link.value; renderPreview(); };
  const sugg = [...new Set([...(st.cfg.links || []), ...suggestLinks()])];

  fill($('#form'),
    h('div.field', h('div.types', ...Object.entries(TYPES).map(([id, t]) => h('button.chip' + (st.type === id ? '.sel' : ''), {
      on: { click: () => { st.type = id; renderForm(); renderPreview(); if (st.searchedFor) search(); } }
    }, t.name)))),
    h('div.field', h('label', 'Що'), h('div.search-row', title, h('button.btn.primary', { on: { click: search } }, '🔍 Знайти постер'))),
    h('div.when',
      h('div.field', h('label', 'Дата'), date),
      h('div.field', h('label', 'Час'), time)),
    h('div.field', h('label', 'Посилання на стрім'), link, h('datalist#links', ...sugg.map(u => h('option', { value: u })))),
    h('div.field', h('label', 'Примітка'), note)
  );
}
function suggestLinks() {
  const out = [];
  if (st.login) out.push('https://twitch.tv/' + st.login);
  if (st.settings?.twitch?.channel) out.push('https://twitch.tv/' + st.settings.twitch.channel);
  return out;
}

function renderResults() {
  const box = $('#results');
  const file = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
  file.onchange = () => ownImage(file.files[0]);
  const urlBtn = h('button.btn', '🔗 За посиланням');
  urlBtn.onclick = () => {
    const u = prompt('Посилання на картинку (jpg, png, webp):');
    if (u && /^https?:\/\//i.test(u.trim())) pick({ own: true, src: 'Посилання', title: '', img: u.trim() });
  };
  const tools = h('div.row', { style: { flexWrap: 'wrap', marginTop: '12px' } },
    h('button.btn', { on: { click: () => file.click() } }, '📁 Свій постер'), urlBtn,
    st.picked ? h('button.btn', { on: { click: () => { st.picked = null; renderResults(); renderPreview(); } } }, 'Без картинки') : null,
    h('span.hint', 'або вставити картинку Ctrl+V'), file);

  if (st.searching) { fill(box, h('h3', 'Постери'), h('div.empty', h('span.spin'), 'Шукаю постери…'), tools); return; }
  if (!st.searchedFor) { fill(box, h('h3', 'Постери'), h('div.empty', 'Напиши назву і натисни «Знайти постер»: шукаю у Steam, Вікіпедії', st.cfg.tmdbKey ? ', TMDB' : '', ' та Apple TV.'), tools); return; }
  if (!st.results.length) {
    fill(box, h('h3', 'Постери'), h('div.empty', `Нічого не знайшов для «${st.searchedFor}». Спробуй назву англійською, інший тип або свій постер.`), tools);
    return;
  }
  const card = (it) => {
    const img = h('img.img', { src: it.img, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy', style: { width: '100%', objectFit: 'cover', display: 'block' } });
    const btn = h('button.poster' + (st.picked === it ? '.sel' : '') + (it.square ? '.wide' : ''), { on: { click: () => pick(it) }, title: it.title },
      img, h('span.tick', '✓'), h('div.cap', h('b', it.title), h('span.src', [it.src, it.year].filter(Boolean).join(' · '))));
    img.onload = () => { it.shown = img.src; if (img.naturalWidth > img.naturalHeight * 1.2) btn.classList.add('wide'); if (st.picked === it) renderPreview(); };
    img.onerror = () => {
      if (it.fallback && img.src !== it.fallback) { img.src = it.fallback; btn.classList.add('wide'); }
      else { btn.remove(); st.results = st.results.filter(x => x !== it); if (st.picked === it) pick(st.results[0] || null); }
    };
    return btn;
  };
  fill(box, h('h3', `Постери для «${st.searchedFor}»`), h('div.posters', ...st.results.map(card)), tools);
}

function renderPreview() {
  if (!st.captionEdited) st.caption = buildCaption();
  const len = textLen(st.caption);
  const max = st.picked ? CAPTION_MAX : 4096;
  const p = st.picked;
  const photo = p
    ? h('div.ph', { style: { backgroundImage: `url("${(p.shown || p.img).replace(/"/g, '%22')}")`, aspectRatio: p.square || (p.shown && p.fallback && p.shown === p.fallback) ? 'auto' : '2 / 3', minHeight: '180px' } })
    : h('div.ph.none', 'без картинки');
  const ta = h('textarea.inp', { value: st.caption, spellcheck: false });
  ta.oninput = () => { st.caption = ta.value; st.captionEdited = true; updateText(); };
  const counter = h('div.counter' + (len > max ? '.over' : ''), `${len} / ${max}`);
  const text = h('div.tx');
  const updateText = () => {
    fill(text, linkify(safeNodes(st.caption)));
    const l = textLen(st.caption);
    counter.textContent = `${l} / ${max}`;
    counter.classList.toggle('over', l > max);
  };
  updateText();
  const opt = (label, key) => h('label', h('input', { type: 'checkbox', checked: !!st.cfg[key], on: { change: e => { saveCfg({ [key]: e.target.checked }); renderPreview(); } } }), label);
  const chat = st.cfg.chat.trim();

  fill($('#preview'),
    h('h3', 'Так виглядатиме пост'),
    h('div.tg-post', photo, text, h('div.meta', st.time || '')),
    h('div.cap-edit',
      h('div.row.between', h('label.lbl', 'Текст (можна правити)'),
        st.captionEdited ? h('button.mini', { title: 'Скинути до шаблону', on: { click: () => { st.captionEdited = false; renderPreview(); } } }, '↺ з шаблону') : null),
      ta, counter),
    h('div.send-opts', opt('без звуку', 'silent'), opt('закріпити', 'pin'), opt('додати опис', 'about')),
    h('button.btn.primary.send-btn', { disabled: st.sending || !chat || !st.cfg.token, on: { click: sendPost } },
      st.sending ? 'Надсилаю…' : chat ? `Надіслати в ${chat}` : 'Спочатку налаштуй бота ⚙'),
    st.sent ? h('div.sent', '✅ Опубліковано: ', h('a', { href: st.sent.url, target: '_blank' }, st.sent.url), st.sent.pinErr ? h('div.hint', st.sent.pinErr) : null) : null
  );
}

// ───────────────────────── Налаштування бота ─────────────────────────
function openCfg(force) {
  const box = $('#cfg');
  box.hidden = force ? false : !box.hidden;
  if (!box.hidden) renderCfg();
}
function renderCfg() {
  const c = st.cfg;
  const token = h('input.inp', { type: 'password', value: c.token, placeholder: '123456789:AA…', spellcheck: false, autocomplete: 'off' });
  token.onchange = () => { saveCfg({ token: token.value.trim() }); renderPreview(); };
  const chat = h('input.inp', { value: c.chat, placeholder: '@мій_канал або -100…', spellcheck: false });
  chat.onchange = () => { saveCfg({ chat: chat.value.trim() }); renderPreview(); };
  const tmdbKey = h('input.inp', { type: 'password', value: c.tmdbKey, placeholder: 'необов’язково', spellcheck: false });
  tmdbKey.onchange = () => saveCfg({ tmdbKey: tmdbKey.value.trim() });
  const tpl = h('textarea.inp', { rows: 7, value: c.template, spellcheck: false, style: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '13px' } });
  tpl.oninput = () => { saveCfg({ template: tpl.value }); st.captionEdited = false; renderPreview(); };
  const out = h('div');

  const check = async () => {
    fill(out, h('div.hint', h('span.spin'), 'Перевіряю…'));
    try {
      const me = await tg('getMe');
      const lines = [`Бот: @${me.username} ✓`];
      if (c.chat.trim()) {
        const ch = await tg('getChat', { chat_id: c.chat.trim() });
        const mem = await tg('getChatMember', { chat_id: ch.id, user_id: me.id });
        const canPost = mem.status === 'creator' || (mem.status === 'administrator' && (ch.type !== 'channel' || mem.can_post_messages));
        lines.push(`Канал: ${ch.title} ✓`, canPost ? 'Право публікувати ✓' : '⚠ Бот не може публікувати — дай йому права адміністратора «Публікувати повідомлення»');
        if (st.cfg.pin && !(mem.status === 'creator' || mem.can_pin_messages || (ch.type === 'channel' && mem.can_edit_messages))) lines.push('⚠ Для закріплення бракує права «Редагувати повідомлення» / «Закріплювати»');
      }
      fill(out, ...lines.map(l => h('div', l)));
    } catch (e) { fill(out, h('div.md-note.warn', e.message)); }
  };
  const findChats = async () => {
    fill(out, h('div.hint', h('span.spin'), 'Шукаю канали, куди додано бота…'));
    try {
      const ups = await tg('getUpdates', { allowed_updates: ['my_chat_member', 'channel_post', 'message'] });
      const chats = new Map();
      for (const u of ups) {
        const ch = u.my_chat_member?.chat || u.channel_post?.chat || u.message?.chat;
        if (ch && ch.type !== 'private') chats.set(ch.id, ch);
      }
      if (!chats.size) { fill(out, h('div.hint', 'Не знайшов. Додай бота в канал адміністратором (або перепризнач його) і натисни ще раз — Telegram пам’ятає це лише добу.')); return; }
      fill(out, h('div.hint', 'Вибери канал:'), h('div.chatlist', ...[...chats.values()].map(ch => h('button.btn', {
        on: { click: () => { const v = ch.username ? '@' + ch.username : String(ch.id); saveCfg({ chat: v }); chat.value = v; renderPreview(); check(); } }
      }, `${ch.title || ch.username} · ${ch.username ? '@' + ch.username : ch.id}`))));
    } catch (e) { fill(out, h('div.md-note.warn', e.message)); }
  };

  fill($('#cfg'),
    h('h3', 'Бот і канал'),
    h('ol.hint', { style: { margin: '0 0 12px', paddingLeft: '18px' } },
      h('li', 'У Telegram відкрий ', h('a', { href: 'https://t.me/BotFather', target: '_blank' }, '@BotFather'), ' → /newbot → придумай ім’я → скопіюй токен сюди.'),
      h('li', 'У своєму каналі: Керування каналом → Адміністратори → Додати адміністратора → знайди бота → «Публікувати повідомлення» (і «Редагувати», якщо хочеш закріплювати).'),
      h('li', 'Натисни «Знайти мої канали» або впиши @назву каналу.')),
    h('div.field', h('label', 'Токен бота'), token, h('div.hint', 'Зберігається лише в цьому браузері й не потрапляє в експорт налаштувань.')),
    h('div.field', h('label', 'Канал'), h('div.row', chat, h('button.btn', { on: { click: findChats } }, 'Знайти мої канали'), h('button.btn', { on: { click: check } }, 'Перевірити'))),
    out,
    h('h3', { style: { marginTop: '18px' } }, 'Шаблон поста'),
    h('div.field', tpl,
      h('div.hint.vars', 'Змінні (клік — вставити): ', ...Object.entries(VARS).map(([k, d]) => h('code', { title: d, on: { click: () => {
        const v = `{${k}}`; const a = tpl.selectionStart ?? tpl.value.length;
        tpl.setRangeText(v, a, tpl.selectionEnd ?? a, 'end'); tpl.focus(); tpl.dispatchEvent(new Event('input'));
      } } }, `{${k}}`), ' ')),
      h('div.hint', 'Розмітка Telegram: <b>жирний</b>, <i>курсив</i>, <u>підкреслений</u>, <a href="…">посилання</a>, <tg-spoiler>спойлер</tg-spoiler>. Рядок зникає, якщо його змінна порожня.'),
      h('div.row', { style: { marginTop: '6px' } }, h('button.btn', { on: { click: () => { tpl.value = DEFAULT_TEMPLATE; tpl.dispatchEvent(new Event('input')); } } }, 'Шаблон за замовчуванням'))),
    h('h3', { style: { marginTop: '18px' } }, 'Кращі постери фільмів (необов’язково)'),
    h('div.field', tmdbKey, h('div.hint', 'Безкоштовний ключ TMDB дає постери й описи фільмів і серіалів українською: ',
      h('a', { href: 'https://www.themoviedb.org/settings/api', target: '_blank' }, 'themoviedb.org → Settings → API'), '. Без ключа шукаю у Вікіпедії.'))
  );
}

async function init() {
  st.settings = await SD.loadSettings();
  applyTheme(st.settings);
  const o = await chrome.storage.local.get([KEY, 'twitchAuth']);
  st.cfg = { ...CFG_DEFAULTS, ...(o[KEY] || {}) };
  st.login = o.twitchAuth?.login || '';
  st.type = st.cfg.type || 'game';
  st.time = st.cfg.time || '20:00';
  st.link = st.cfg.link || suggestLinks()[0] || '';
  $('#cfg-btn').onclick = () => openCfg();
  renderForm();
  renderResults();
  renderPreview();
  if (!st.cfg.token || !st.cfg.chat) openCfg(true);
  $('#title').focus();
}
init();
