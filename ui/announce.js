// Анонс стріму в Telegram: назва гри чи фільму + дата й час → постер знаходиться сам →
// прев'ю поста → «Надіслати». Публікує або твій власний акаунт Telegram (через GramJS, як звичайний
// клієнт), або бот-адміністратор каналу.
/* global SD, TGUser, SDSites */
import { $, h, toast, fill, applyTheme, esc, send } from './util.js';

const KEY = 'tgAnnounce';
const TYPES = {
  game:   { name: '🎮 Гра',    emoji: '🎮', action: 'Граємо в' },
  movie:  { name: '🎬 Фільм',  emoji: '🎬', action: 'Дивимось фільм' },
  series: { name: '📺 Серіал', emoji: '📺', action: 'Дивимось серіал' },
  other:  { name: '✨ Інше',   emoji: '✨', action: 'Стрім:' }
};
const OLD_DEFAULT = '{emoji} <b>{action} «{title}»</b> ({year})\n\n🗓 {date} о {time}\n{note}\n\n🔴 Приєднуйтесь: {link}';
// Вбудовані шаблони: їх можна правити (і скинути назад), а поруч — створювати свої
const BUILTIN_TPL = [
  { id: 'game', name: 'Гра', type: 'game', builtin: true, text: '🎮 <b>Граємо в «{title}»</b> ({year})\n\n🗓 {date} о {time}\n{note}\n\n🔴 Приєднуйтесь: {link}' },
  { id: 'movie', name: 'Кіно', type: 'movie', builtin: true, text: '🎬 <b>Кіновечір: «{title}»</b> ({year})\n\n<i>{about}</i>\n\n🍿 {date} о {time} дивимось разом\n{note}\n\n🔴 Приєднуйтесь: {link}' },
  { id: 'series', name: 'Серіал', type: 'series', builtin: true, text: '📺 <b>Серіал «{title}»</b> ({year})\n\n🗓 {date} о {time} — дивимось нову серію\n{note}\n\n🔴 Приєднуйтесь: {link}' },
  { id: 'other', name: 'Інше', type: 'other', builtin: true, text: '✨ <b>{title}</b>\n\n🗓 {date} о {time}\n{note}\n\n🔴 Приєднуйтесь: {link}' }
];
const VARS = {
  emoji: 'смайл типу', action: '«Граємо в» / «Дивимось фільм»…', title: 'назва', year: 'рік (рядок зникне, якщо року нема)',
  date: '«сьогодні», «завтра» або «у середу, 10 грудня»', time: 'час', note: 'твоя примітка', about: 'короткий опис зі знайденого', link: 'посилання на стрім'
};
const CFG_DEFAULTS = { mode: 'user', apiId: '', apiHash: '', me: null, target: null, token: '', chat: '', tmdbKey: '', templates: null, tplFor: {}, sites: null, links: [], link: '', time: '20:00', silent: false, pin: false, about: false, type: 'game' };
const CAPTION_MAX = 1024;

const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const st = {
  cfg: null, settings: null, type: 'game', title: '', date: today(), time: '20:00', note: '', link: '',
  results: [], picked: null, searching: false, searchedFor: '', captionEdited: false, caption: '', sending: false, sent: null
};

const SESSION_KEY = 'tgUserSession';   // окремо від решти: це повний доступ до акаунту
const saveCfg = async (patch) => { Object.assign(st.cfg, patch); await chrome.storage.local.set({ [KEY]: st.cfg }); };

// ───────────────────────── Шаблони ─────────────────────────
const templates = () => st.cfg.templates;
const tplById = (id) => templates().find(t => t.id === id);
const tplForType = (type) => tplById(st.cfg.tplFor[type]) || templates().find(t => t.type === type) || templates()[0];
const curTpl = () => tplById(st.tplId) || tplForType(st.type);
async function useTpl(id) {
  st.tplId = id;
  st.captionEdited = false;
  await saveCfg({ tplFor: { ...st.cfg.tplFor, [st.type]: id } });
}
async function saveTpl(id, patch) {
  await saveCfg({ templates: templates().map(t => t.id === id ? { ...t, ...patch } : t) });
}
async function newTpl(from) {
  const base = from || curTpl();
  const t = { id: 't' + Date.now().toString(36), name: from ? base.name + ' (копія)' : 'Мій шаблон', type: st.type, text: base.text };
  await saveCfg({ templates: [...templates(), t] });
  await useTpl(t.id);
  return t;
}
async function dropTpl(id) {
  const t = tplById(id);
  if (!t || t.builtin) return;
  const tplFor = Object.fromEntries(Object.entries(st.cfg.tplFor).filter(([, v]) => v !== id));
  await saveCfg({ templates: templates().filter(x => x.id !== id), tplFor });
  if (st.tplId === id) st.tplId = tplForType(st.type).id;
  st.captionEdited = false;
}
function migrateTemplates(c) {
  if (!Array.isArray(c.templates) || !c.templates.length) c.templates = BUILTIN_TPL.map(t => ({ ...t }));
  for (const b of BUILTIN_TPL) if (!c.templates.some(t => t.id === b.id)) c.templates.push({ ...b });
  // шаблон зі старої версії (один на все) стає «Мій шаблон»
  if (c.template && c.template !== OLD_DEFAULT && !c.templates.some(t => t.id === 'mine')) {
    c.templates.push({ id: 'mine', name: 'Мій шаблон', type: 'any', text: c.template });
    c.tplFor = { ...(c.tplFor || {}), [c.type || 'game']: 'mine' };
  }
  delete c.template;
  c.tplFor = c.tplFor || {};
  return c;
}

// ───────────────────────── Свої сайти пошуку ─────────────────────────
function migrateSites(c) {
  const list = Array.isArray(c.sites) ? c.sites : [];
  for (const p of SDSites.PRESETS) if (!list.some(x => x.id === p.id)) list.push({ ...p, on: true, builtin: true });
  c.sites = list;
  return c;
}
const siteOrigin = (site) => { try { return new URL(site.url.replace('{q}', 'x')).origin + '/*'; } catch (_) { return ''; } };
const sitesFor = (type) => st.cfg.sites.filter(x => x.on && (x.types || []).includes(type) && siteOrigin(x));

async function siteSearch(site, q) {
  const url = site.url.replace('{q}', enc(q));
  let items = null;
  try {
    const r = await fetch(url, { credentials: 'include' });
    const html = await r.text();
    // прибираємо скрипти й inline-обробники: нам потрібна лише розмітка, і так CSP не сварить
    const clean = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    if (r.ok && !SDSites.isChallenge(html)) items = SDSites.parse(new DOMParser().parseFromString(clean, 'text/html'), url, { linkMatch: site.linkMatch || '' });
  } catch (_) {}
  // сайт за Cloudflare — шукаємо через фонову вкладку
  if (items === null) items = await send('siteSearchTab', { url, linkMatch: site.linkMatch || '' });
  const ql = q.toLowerCase();
  return items
    .sort((a, b) => (b.title.toLowerCase().includes(ql) ? 1 : 0) - (a.title.toLowerCase().includes(ql) ? 1 : 0))
    .slice(0, 6)
    .map(x => ({ src: site.name, title: x.title, img: x.img, year: yearOf(x.title), more: x.href ? () => sitePageInfo(x.href) : null }));
}

// рік і короткий опис зі сторінки фільму (якщо сайт віддає її без перевірки)
async function sitePageInfo(href) {
  const r = await fetch(href, { credentials: 'include' });
  const html = await r.text();
  if (!r.ok || SDSites.isChallenge(html)) return {};
  const d = new DOMParser().parseFromString(html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ''), 'text/html');
  const meta = (sel) => d.querySelector(sel)?.getAttribute('content') || '';
  const desc = meta('meta[property="og:description"]') || meta('meta[name="description"]');
  const head = [d.querySelector('h1')?.textContent, d.title, meta('meta[property="og:title"]')].join(' ');
  // SEO-описи на кшталт «дивитися онлайн, трейлер» — не опис, пропускаємо
  const seo = /дивитис|смотреть|онлайн|online|трейлер|безкоштовно|бесплатно|в хорошій якості|HD/i.test(desc);
  return { year: yearOf(head) || yearOf(desc), about: seo ? '' : firstSentence(desc) };
}

// ───────────────────────── Пошук постерів ─────────────────────────
const enc = encodeURIComponent;
async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${new URL(url).hostname}: ${r.status}`);
  return r.json();
}
const yearOf = (s) => (String(s || '').match(/\b(18|19|20)\d{2}\b/) || [''])[0];
// перше речення, не обриваючи на скороченнях на кшталт «англ.», «р.», «т. ч.»
const ABBR = /(?:^|[\s(])(?:англ|укр|рос|нім|франц|яп|лат|досл|букв|прибл|тис|млн|млрд|ст|р|рр|т|ч|ін|ім|св|напр|див|Mr|Dr|St|vs|etc)\.$/i;
function firstSentence(s) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  const re = /[.!?…](?=\s+[«"„A-ZА-ЯІЇЄҐ0-9]|$)/g;
  let m;
  while ((m = re.exec(s))) {
    const end = m.index + 1;
    if (end < 20 || ABBR.test(s.slice(Math.max(0, end - 12), end))) continue;
    if (end > 300) break;
    return s.slice(0, end);
  }
  return s.length > 300 ? s.slice(0, 297).replace(/\s+\S*$/, '') + '…' : s;
}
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
  const kw = suffix.split(' ')[0].toLowerCase();
  // сторінка самого фільму чи гри — вище; «Список нагород…», люди й категорії — геть
  const score = (p) => {
    const t = cleanTitle(p.title).toLowerCase();
    const ex = (p.extract || '').toLowerCase();
    return (t === ql ? 4 : t.includes(ql) ? 2 : 0) + (kw && ex.includes(kw) ? 1 : 0) - (/^(список|list of|категорія|category)/i.test(t) ? 3 : 0);
  };
  const good = pages.filter(p => p.thumbnail?.source && !/\.svg/i.test(p.thumbnail.source)).map(p => ({ p, sc: score(p) })).filter(x => x.sc > 0);
  return good.sort((a, b) => b.sc - a.sc || a.p.index - b.p.index).map(x => x.p)
    .slice(0, 3)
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

// порядок = порядок показу: головне джерело, далі українські сайти (ss), далі Вікіпедія
const PROVIDERS = {
  game:   (q, ss) => [steam(q), ...ss, wiki(q, 'uk', 'відеогра'), wiki(q, 'en', 'video game')],
  movie:  (q, ss) => [tmdb(q, 'movie'), ...ss, wiki(q, 'uk', 'фільм'), wiki(q, 'en', 'film')],
  series: (q, ss) => [tmdb(q, 'tv'), ...ss, wiki(q, 'uk', 'серіал'), itunesTv(q), wiki(q, 'en', 'TV series')],
  other:  (q, ss) => [...ss, wiki(q, 'uk', ''), wiki(q, 'en', '')]
};

async function search() {
  const q = st.title.trim();
  if (!q) { toast('Напиши назву'); $('#title')?.focus(); return; }
  // дозвіл на сайти пошуку просимо одразу, поки триває клік
  let sites = sitesFor(st.type);
  if (sites.length) {
    const origins = [...new Set(sites.map(siteOrigin))];
    const ok = await chrome.permissions.contains({ origins }) || await chrome.permissions.request({ origins }).catch(() => false);
    if (!ok) { sites = []; toast('Без дозволу на сайти шукаю лише у Steam, Вікіпедії й TMDB', { ms: 5000 }); }
  }
  st.searching = true; st.results = []; st.searchedFor = q;
  if (st.picked && !st.picked.own) st.picked = null;   // свій постер лишаємо, знайдений — замінимо новим
  const run = (st.searchRun = (st.searchRun || 0) + 1);   // новий пошук скасовує показ старого
  renderResults();
  const seen = new Set();
  const errs = [];
  // результати з’являються, щойно відповів кожен сайт, — не чекаємо найповільнішого
  const jobs = PROVIDERS[st.type](q, sites.map(x => siteSearch(x, q))).map((p, order) => Promise.resolve(p).then(async (items) => {
    if (run !== st.searchRun) return;
    for (const it of items) { if (seen.has(it.img)) continue; seen.add(it.img); it.order = order; st.results.push(it); }
    st.results.sort((x, y) => x.order - y.order);
    if (st.results.length && !st.picked) await pick(st.results[0], { auto: true });
    renderResults();
  }, (e) => { errs.push(e?.message || String(e)); }));
  await Promise.all(jobs);
  if (run !== st.searchRun) return;
  st.searching = false;
  if (errs.length && !st.results.length) toast('Пошук не вдався: ' + errs.join(', '), { kind: 'err', ms: 7000 });
  else if (errs.length) console.warn('SideDeck: частина пошуку не вдалась', errs);
  renderResults();
  renderPreview();
}

async function pick(item, { auto = false } = {}) {
  st.picked = item;
  if (!auto && item.title && !item.own) { st.title = item.title; const t = $('#title'); if (t) t.value = item.title; }
  if (item.more && !item.loaded) {
    item.loaded = true;
    try { const extra = await item.more(); for (const k of ['year', 'about']) if (extra[k]) item[k] = extra[k]; } catch (_) {}
  }
  // рік чи опис бракує — беремо в іншого джерела з тією самою назвою (напр. постер із kino-teatr, рік із Вікіпедії)
  if (!item.year || !item.about) {
    const key = cleanTitle(item.title).toLowerCase();
    for (const o of st.results) {
      if (o === item || cleanTitle(o.title).toLowerCase() !== key) continue;
      if (!item.year && o.year) item.year = o.year;
      if (!item.about && o.about) item.about = o.about;
    }
  }
  renderResults();
  renderPreview();
}

// свій постер: файл, вставка з буфера або посилання
function ownImage(file) {
  if (!file || !/^image\//.test(file.type)) { toast('Це не картинка', { kind: 'err' }); return; }
  if (file.size > 10 * 1024 * 1024) { toast('Картинка завелика — до 10 МБ', { kind: 'err' }); return; }
  pick({ own: true, src: 'Свій', title: '', img: URL.createObjectURL(file), file, year: st.picked?.year, about: st.picked?.about });
}
// Перетягування: файл із комп'ютера або картинка з іншої вкладки
let dragDepth = 0;
const dragKind = (e) => { const t = [...(e.dataTransfer?.types || [])]; return t.includes('Files') || t.includes('text/uri-list') || t.includes('text/html'); };
addEventListener('dragenter', (e) => { if (!dragKind(e)) return; e.preventDefault(); dragDepth++; document.body.classList.add('dropping'); });
addEventListener('dragover', (e) => { if (!dragKind(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); } });
addEventListener('drop', async (e) => {
  if (!dragKind(e)) return;
  e.preventDefault();
  dragDepth = 0; document.body.classList.remove('dropping');
  const dt = e.dataTransfer;
  const f = [...dt.files].find(x => /^image\//.test(x.type));
  if (f) { ownImage(f); return; }
  let url = '';
  const html = dt.getData('text/html');
  if (html) url = new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('src') || '';
  if (!url) url = (dt.getData('text/uri-list') || dt.getData('text/plain') || '').split(/\r?\n/).map(x => x.trim()).find(x => /^(https?:|data:image\/)/i.test(x)) || '';
  if (!url) { toast('Тут немає картинки — перетягни файл або саму картинку з сайту', { kind: 'err' }); return; }
  if (url.startsWith('data:image/')) { const b = await (await fetch(url)).blob(); ownImage(new File([b], 'poster.' + (b.type.split('/')[1] || 'png'), { type: b.type })); return; }
  pick({ own: true, src: 'Перетягнуто', title: '', img: url, year: st.picked?.year, about: st.picked?.about });
  toast('Постер поставлено', { kind: 'ok' });
});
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
  let tpl = curTpl().text || '';
  if (st.cfg.about && !tpl.includes('{about}')) tpl = tpl.replace('\n', '\n\n<i>{about}</i>\n');
  const lines = tpl.split('\n').map(line => {
    const had = /\{\w+\}/.test(line);
    let empty = false;
    let out = line
      .replace(/\s*\(\{(\w+)\}\)/g, (m, k) => (k in vars && !vars[k]) ? ((empty = true), '') : m)
      .replace(/\{(\w+)\}/g, (m, k) => !(k in vars) ? m : vars[k] || ((empty = true), ''));
    // рядок без примітки, опису чи посилання прибираємо цілком («🔴 Приєднуйтесь:» без адреси нікому не треба);
    // інші — якщо лишились тільки смайли й розділові знаки
    if (['note', 'about', 'link'].some(k => line.includes(`{${k}}`) && !vars[k])) return null;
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
  if (!token) throw new Error('Спочатку додай токен бота в ⚙ Налаштування');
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

// ───────────────────────── Свій акаунт (GramJS) ─────────────────────────
let tgLoad = null;
function loadTG() {
  if (globalThis.TGUser) return Promise.resolve();
  if (!tgLoad) tgLoad = new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = '../lib/tg-user.js';
    sc.onload = res;
    sc.onerror = () => { tgLoad = null; rej(new Error('Не вдалося завантажити модуль Telegram')); };
    document.head.append(sc);
  });
  return tgLoad;
}
const USER_ERR = [
  [/API_ID_INVALID|API_ID_PUBLISHED/, 'Невірні api_id / api_hash — скопіюй їх ще раз з my.telegram.org'],
  [/PHONE_NUMBER_INVALID/, 'Невірний номер. Пиши у форматі +380…'],
  [/PHONE_NUMBER_BANNED/, 'Цей номер заблокований у Telegram'],
  [/PHONE_CODE_INVALID/, 'Невірний код — спробуй ще раз'],
  [/PHONE_CODE_EXPIRED/, 'Код застарів — почни вхід заново'],
  [/PASSWORD_HASH_INVALID/, 'Невірний пароль двоетапної перевірки'],
  [/FLOOD_WAIT_(\d+)|FLOOD/, 'Telegram просить зачекати перед новою спробою'],
  [/AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED/, 'Сесію завершено (вихід з пристрою в Telegram) — увійди заново в ⚙'],
  [/CHAT_WRITE_FORBIDDEN|CHAT_ADMIN_REQUIRED|CHANNEL_PRIVATE/, 'Немає права публікувати в цьому каналі'],
  [/ENTITY_BOUNDS_INVALID|ENTITY|parse/i, 'Помилка в HTML-розмітці шаблону'],
  [/MEDIA_CAPTION_TOO_LONG/, 'Підпис задовгий (до 1024 символів)']
];
const userErr = (e) => { const m = String(e?.errorMessage || e?.message || e); for (const [re, t] of USER_ERR) if (re.test(m)) return t; return 'Telegram: ' + m; };
const FATAL = /API_ID|BANNED|FLOOD|EXPIRED|AUTH_USER_CANCEL/;

async function userClient() {
  const { [SESSION_KEY]: session } = await chrome.storage.local.get(SESSION_KEY);
  if (!session) throw new Error('Увійди у свій акаунт Telegram у ⚙ Налаштування');
  await loadTG();
  try {
    await TGUser.connect({ apiId: st.cfg.apiId, apiHash: st.cfg.apiHash, session });
    return TGUser;
  } catch (e) { throw new Error(userErr(e)); }
}

// картинку з довільного сайту завантажуємо лише з дозволом на цей сайт (питаємо в момент кліку)
async function ensureImageAccess() {
  const p = st.picked;
  if (!p || p.file) return;
  let origin;
  try { origin = new URL(p.shown || p.img).origin + '/*'; } catch (_) { return; }
  if (!/^https?:/.test(origin)) return;
  if (await chrome.permissions.contains({ origins: [origin] })) return;
  await chrome.permissions.request({ origins: [origin] }).catch(() => false);
}

async function sendPost() {
  await ensureImageAccess();
  const caption = st.caption;
  if (!ready()) { toast('Спочатку налаштуй, куди публікувати: ⚙ Налаштування', { kind: 'err' }); openCfg(true); return; }
  if (textLen(caption) > (st.picked ? CAPTION_MAX : 4096)) { toast('Текст задовгий для Telegram', { kind: 'err' }); return; }
  st.sending = true; renderPreview();
  try {
    if (st.cfg.mode === 'user') {
      const tg = await userClient();
      let image = null;
      if (st.picked) {
        image = st.picked.file || null;
        if (!image) {
          const r = await fetch(st.picked.shown || st.picked.img).catch(() => null);
          if (r && r.ok) image = await r.blob();
        }
        if (!image) throw new Error('Не вдалося завантажити картинку — вибери інший постер або свій файл');
      }
      const r = await tg.post(st.cfg.target, { html: caption, image, silent: !!st.cfg.silent, pin: !!st.cfg.pin }).catch(e => { throw new Error(userErr(e)); });
      st.sent = { url: r.url, at: Date.now(), pinErr: r.pinErr ? 'Не вдалося закріпити: ' + userErr(r.pinErr) : '' };
      await saveCfg({ time: st.time, link: st.link, type: st.type, links: [...new Set([normLink(st.link), ...(st.cfg.links || [])].filter(Boolean))].slice(0, 8) });
      toast('Анонс опубліковано 🎉', { kind: 'ok', ms: 5000 });
      return;
    }
    const base = { chat_id: st.cfg.chat.trim(), parse_mode: 'HTML', disable_notification: st.cfg.silent || undefined };
    let msg;
    if (st.picked) {
      let blob = st.picked.file || null;   // бот: якщо картинку не взяти, Telegram сам завантажить її за посиланням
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
      on: { click: () => { st.type = id; st.tplId = tplForType(id).id; st.captionEdited = false; renderForm(); renderPreview(); if (st.searchedFor) search(); } }
    }, t.name)))),
    h('div.field', h('label', 'Шаблон'), h('div.types.tpl-chips',
      ...[...templates()].sort((a, b) => (b.type === st.type) - (a.type === st.type)).map(t => h('button.chip' + (curTpl().id === t.id ? '.sel' : ''), {
        title: 'Використати цей шаблон', on: { click: async () => { await useTpl(t.id); renderForm(); renderPreview(); } }
      }, t.name)),
      h('button.chip', { title: 'Редагувати шаблони', on: { click: () => { st.editTpl = curTpl().id; openCfg(true); $('#tpl-editor')?.scrollIntoView({ behavior: 'smooth' }); } } }, '✏ Змінити'),
      h('button.chip', { title: 'Новий шаблон на основі поточного', on: { click: async () => { const t = await newTpl(); st.editTpl = t.id; renderForm(); renderPreview(); openCfg(true); $('#tpl-editor')?.scrollIntoView({ behavior: 'smooth' }); } } }, '＋ Новий'))),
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
    if (u && /^https?:\/\//i.test(u.trim())) pick({ own: true, src: 'Посилання', title: '', img: u.trim(), year: st.picked?.year, about: st.picked?.about });
  };
  const tools = h('div.row', { style: { flexWrap: 'wrap', marginTop: '12px' } },
    h('button.btn', { on: { click: () => file.click() } }, '📁 Свій постер'), urlBtn,
    st.picked ? h('button.btn', { on: { click: () => { st.picked = null; renderResults(); renderPreview(); } } }, 'Без картинки') : null,
    h('span.hint', 'або перетягни картинку сюди чи встав Ctrl+V'), file);

  if (st.searching && !st.results.length) { fill(box, h('h3', 'Постери'), h('div.empty', h('span.spin'), 'Шукаю постери…'), tools); return; }
  if (!st.searchedFor) { fill(box, h('h3', 'Постери'), h('div.empty', 'Напиши назву і натисни «Знайти постер»: шукаю у Steam, Вікіпедії', st.cfg.tmdbKey ? ', TMDB' : '', ', Apple TV', sitesFor(st.type).length ? ' та на ' + sitesFor(st.type).map(x => x.name).join(', ') : '', '. Або просто перетягни картинку сюди.'), tools); return; }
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
      else { btn.remove(); st.results = st.results.filter(x => x !== it); if (st.picked === it) { if (st.results[0]) pick(st.results[0], { auto: true }); else { st.picked = null; renderPreview(); } } }
    };
    return btn;
  };
  fill(box, h('h3', `Постери для «${st.searchedFor}»`), h('div.posters', ...st.results.map(card)),
    st.searching ? h('div.hint', { style: { marginTop: '10px' } }, h('span.spin'), 'Ще шукаю на інших сайтах…') : null, tools);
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
  const dest = st.cfg.mode === 'user'
    ? (st.cfg.target ? `Опублікувати в «${st.cfg.target.title}»` : '')
    : (st.cfg.chat.trim() ? `Надіслати в ${st.cfg.chat.trim()}` : '');

  fill($('#preview'),
    h('h3', 'Так виглядатиме пост'),
    h('div.tg-post', photo, text, h('div.meta', st.time || '')),
    h('div.cap-edit',
      h('div.row.between', h('label.lbl', 'Текст (можна правити)'),
        st.captionEdited ? h('button.mini', { title: 'Скинути до шаблону', on: { click: () => { st.captionEdited = false; renderPreview(); } } }, '↺ з шаблону') : null),
      ta, counter),
    h('div.send-opts', opt('без звуку', 'silent'), opt('закріпити', 'pin'), opt('додати опис', 'about')),
    h('button.btn.primary.send-btn', { disabled: st.sending || !ready(), on: { click: sendPost } },
      st.sending ? 'Надсилаю…' : ready() ? dest : 'Спочатку налаштуй ⚙'),
    st.cfg.mode === 'user' && st.cfg.me ? h('div.hint', { style: { textAlign: 'center', marginTop: '6px' } }, `від імені ${st.cfg.me.name}`) : null,
    st.sent ? h('div.sent', '✅ Опубліковано: ', h('a', { href: st.sent.url, target: '_blank' }, st.sent.url), st.sent.pinErr ? h('div.hint', st.sent.pinErr) : null) : null
  );
}

// ───────────────────────── Налаштування бота ─────────────────────────
function ready() {
  return st.cfg.mode === 'user' ? !!(st.cfg.me && st.cfg.target) : !!(st.cfg.token && st.cfg.chat.trim());
}
function openCfg(force) {
  const box = $('#cfg');
  box.hidden = force ? false : !box.hidden;
  if (!box.hidden) renderCfg();
}
function botSection(c) {
  const token = h('input.inp', { type: 'password', value: c.token, placeholder: '123456789:AA…', spellcheck: false, autocomplete: 'off' });
  token.onchange = () => { saveCfg({ token: token.value.trim() }); renderPreview(); };
  const chat = h('input.inp', { value: c.chat, placeholder: '@мій_канал або -100…', spellcheck: false });
  chat.onchange = () => { saveCfg({ chat: chat.value.trim() }); renderPreview(); };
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

  return [
    h('h3', 'Бот і канал'),
    h('ol.hint', { style: { margin: '0 0 12px', paddingLeft: '18px' } },
      h('li', 'У Telegram відкрий ', h('a', { href: 'https://t.me/BotFather', target: '_blank' }, '@BotFather'), ' → /newbot → придумай ім’я → скопіюй токен сюди.'),
      h('li', 'У своєму каналі: Керування каналом → Адміністратори → Додати адміністратора → знайди бота → «Публікувати повідомлення» (і «Редагувати», якщо хочеш закріплювати).'),
      h('li', 'Натисни «Знайти мої канали» або впиши @назву каналу.')),
    h('div.field', h('label', 'Токен бота'), token, h('div.hint', 'Зберігається лише в цьому браузері й не потрапляє в експорт налаштувань.')),
    h('div.field', h('label', 'Канал'), h('div.row', chat, h('button.btn', { on: { click: findChats } }, 'Знайти мої канали'), h('button.btn', { on: { click: check } }, 'Перевірити'))),
    out];
}

function templateEditor() {
  const t = tplById(st.editTpl) || curTpl();
  st.editTpl = t.id;
  const name = h('input.inp', { value: t.name, maxlength: 40 });
  name.onchange = async () => { await saveTpl(t.id, { name: name.value.trim() || t.name }); renderForm(); renderCfg(); };
  const type = h('select.inp', ...[['any', 'Будь-який'], ...Object.entries(TYPES).map(([k, v]) => [k, v.name])].map(([k, l]) => h('option', { value: k }, l)));
  type.value = t.type || 'any';
  type.onchange = async () => { await saveTpl(t.id, { type: type.value }); renderForm(); };
  const tpl = h('textarea.inp', { rows: 8, value: t.text, spellcheck: false, style: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: '13px' } });
  tpl.oninput = async () => { await saveTpl(t.id, { text: tpl.value }); if (curTpl().id === t.id) { st.captionEdited = false; renderPreview(); } };
  const builtin = BUILTIN_TPL.find(x => x.id === t.id);
  return h('div#tpl-editor',
    h('h3', { style: { marginTop: '18px' } }, 'Шаблони постів'),
    h('div.types', { style: { marginBottom: '10px' } }, ...templates().map(x => h('button.chip' + (x.id === t.id ? '.sel' : ''), { on: { click: () => { st.editTpl = x.id; renderCfg(); } } }, x.name)),
      h('button.chip', { on: { click: async () => { const n = await newTpl(); st.editTpl = n.id; renderForm(); renderPreview(); renderCfg(); } } }, '＋ Новий')),
    h('div.when', h('div.field', h('label', 'Назва'), name), h('div.field', h('label', 'Для якого типу'), type)),
    h('div.field', tpl,
      h('div.hint.vars', 'Змінні (клік — вставити): ', ...Object.entries(VARS).map(([k, d]) => h('code', { title: d, on: { click: () => {
        const v = `{${k}}`; const a = tpl.selectionStart ?? tpl.value.length;
        tpl.setRangeText(v, a, tpl.selectionEnd ?? a, 'end'); tpl.focus(); tpl.dispatchEvent(new Event('input'));
      } } }, `{${k}}`), ' ')),
      h('div.hint', 'Розмітка Telegram: <b>жирний</b>, <i>курсив</i>, <u>підкреслений</u>, <a href="…">посилання</a>, <tg-spoiler>спойлер</tg-spoiler>. Рядок зникає, якщо його змінна порожня.')),
    h('div.row', { style: { flexWrap: 'wrap' } },
      h('button.btn', { on: { click: async () => { await useTpl(t.id); renderForm(); renderPreview(); toast(`Шаблон «${t.name}» вибрано`); } } }, 'Використати'),
      h('button.btn', { on: { click: async () => { const n = await newTpl({ ...t }); st.editTpl = n.id; renderForm(); renderPreview(); renderCfg(); } } }, 'Копія'),
      builtin ? h('button.btn', { on: { click: async () => { await saveTpl(t.id, { name: builtin.name, text: builtin.text, type: builtin.type }); st.captionEdited = false; renderForm(); renderPreview(); renderCfg(); } } }, 'Скинути до початкового') : null,
      !t.builtin ? h('button.btn.danger', { on: { click: async () => { await dropTpl(t.id); st.editTpl = curTpl().id; renderForm(); renderPreview(); renderCfg(); } } }, 'Видалити') : null));
}

function sitesEditor() {
  const typeChip = (site, k) => h('button.chip' + ((site.types || []).includes(k) ? '.sel' : ''), {
    on: { click: async () => { const ty = new Set(site.types || []); ty.has(k) ? ty.delete(k) : ty.add(k); await saveSite(site.id, { types: [...ty] }); renderCfg(); } }
  }, TYPES[k].name);
  const saveSite = (id, patch) => saveCfg({ sites: st.cfg.sites.map(x => x.id === id ? { ...x, ...patch } : x) });
  const rows = st.cfg.sites.map(site => h('div.site-row',
    h('span.sw', h('input', { type: 'checkbox', checked: !!site.on, on: { change: async e => { await saveSite(site.id, { on: e.target.checked }); renderCfg(); } } }), h('i')),
    h('div.grow', h('b', site.name), h('div.hint', { style: { wordBreak: 'break-all' } }, site.url),
      h('div.types', { style: { marginTop: '4px' } }, ...Object.keys(TYPES).map(k => typeChip(site, k)))),
    site.builtin ? null : h('button.mini', { title: 'Прибрати сайт', on: { click: async () => { await saveCfg({ sites: st.cfg.sites.filter(x => x.id !== site.id) }); renderCfg(); } } }, '✕')));
  const name = h('input.inp', { placeholder: 'Назва, напр. MySite' });
  const url = h('input.inp', { placeholder: 'https://сайт/search?q={q}', spellcheck: false });
  const add = async () => {
    const u = url.value.trim();
    if (!/^https?:\/\//i.test(u) || !u.includes('{q}')) { toast('Потрібна адреса сторінки пошуку з {q} на місці назви', { kind: 'err', ms: 6000 }); return; }
    const host = new URL(u.replace('{q}', 'x')).hostname;
    const origin = new URL(u.replace('{q}', 'x')).origin + '/*';
    const ok = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
    if (!ok) { toast('Без дозволу на цей сайт SideDeck не зможе на ньому шукати', { kind: 'err' }); return; }
    await saveCfg({ sites: [...st.cfg.sites, { id: 's' + Date.now().toString(36), name: name.value.trim() || host, url: u, types: [st.type === 'game' ? 'game' : st.type], on: true }] });
    toast(`Сайт ${host} додано`, { kind: 'ok' });
    renderCfg();
  };
  return h('div',
    h('h3', { style: { marginTop: '18px' } }, 'Сайти для пошуку постерів'),
    h('p.hint', 'Крім Steam, Вікіпедії й TMDB, SideDeck шукає постери на цих сайтах для вибраних типів. Якщо сайт ховається за перевіркою Cloudflare, пошук іде через фонову вкладку; коли сайт попросить натиснути «Я людина», вкладка з’явиться — натисни, і пошук продовжиться.'),
    ...rows,
    h('div.field', { style: { marginTop: '10px' } }, h('label', 'Додати свій сайт'),
      h('div.when', name, url),
      h('div.hint', 'Відкрий пошук на сайті, знайди будь-що, скопіюй адресу сторінки результатів і заміни слово пошуку на {q}.'),
      h('div.row', { style: { marginTop: '6px' } }, h('button.btn', { on: { click: add } }, 'Додати сайт'))));
}

function commonSection(c) {
  const tmdbKey = h('input.inp', { type: 'password', value: c.tmdbKey, placeholder: 'необов’язково', spellcheck: false });
  tmdbKey.onchange = () => saveCfg({ tmdbKey: tmdbKey.value.trim() });
  return [
    templateEditor(),
    sitesEditor(),
    h('h3', { style: { marginTop: '18px' } }, 'Кращі постери фільмів (необов’язково)'),
    h('div.field', tmdbKey, h('div.hint', 'Безкоштовний ключ TMDB дає постери й описи фільмів і серіалів українською: ',
      h('a', { href: 'https://www.themoviedb.org/settings/api', target: '_blank' }, 'themoviedb.org → Settings → API'), '. Без ключа шукаю у Вікіпедії.'))
  ];
}

// вхід у свій акаунт: кроки чекають, поки людина впише номер, код і (якщо є) пароль
const auth = { step: '', hint: '', err: '', resolve: null, busy: false, targets: null };
const askStep = (step, hint = '') => new Promise((res) => { Object.assign(auth, { step, hint, resolve: res }); renderCfg(); });

async function startLogin(phone) {
  const c = st.cfg;
  if (!/^\d{3,10}$/.test(String(c.apiId).trim()) || String(c.apiHash).trim().length < 20) { toast('Встав api_id (число) і api_hash з my.telegram.org', { kind: 'err' }); return; }
  if (!/^\+?\d{9,15}$/.test(phone.replace(/[\s()-]/g, ''))) { toast('Номер у форматі +380…', { kind: 'err' }); return; }
  Object.assign(auth, { busy: true, err: '', step: 'wait' });
  renderCfg();
  try {
    await loadTG();
    const r = await TGUser.login({ apiId: String(c.apiId).trim(), apiHash: String(c.apiHash).trim() }, {
      phone: async () => phone.replace(/[\s()-]/g, ''),
      code: () => askStep('code'),
      password: (hint) => askStep('password', hint),
      onError: async (e) => { auth.err = userErr(e); renderCfg(); return FATAL.test(String(e?.errorMessage || e?.message)); }
    });
    await chrome.storage.local.set({ [SESSION_KEY]: r.session });
    await saveCfg({ me: r.me });
    toast(`Привіт, ${r.me.name}! Тепер вибери канал.`, { kind: 'ok', ms: 5000 });
    auth.step = ''; auth.err = '';
    loadTargets();
  } catch (e) {
    auth.step = '';
    if (!auth.err) auth.err = userErr(e);
  } finally { auth.busy = false; renderCfg(); renderPreview(); }
}

async function loadTargets() {
  auth.targets = 'loading'; renderCfg();
  try { auth.targets = await (await userClient()).postTargets(); }
  catch (e) { auth.targets = null; auth.err = userErr(e); }
  renderCfg();
}

async function userLogout() {
  try { await loadTG(); await TGUser.logout(); } catch (_) {}
  await chrome.storage.local.remove(SESSION_KEY);
  await saveCfg({ me: null, target: null });
  auth.targets = null;
  toast('Вийшла з акаунту Telegram у SideDeck');
  renderCfg(); renderPreview();
}

function userSection(c) {
  const apiId = h('input.inp', { value: c.apiId, placeholder: 'api_id (число)', spellcheck: false, autocomplete: 'off' });
  apiId.onchange = () => saveCfg({ apiId: apiId.value.trim() });
  const apiHash = h('input.inp', { type: 'password', value: c.apiHash, placeholder: 'api_hash', spellcheck: false, autocomplete: 'off' });
  apiHash.onchange = () => saveCfg({ apiHash: apiHash.value.trim() });
  const err = auth.err ? h('div.md-note.warn', auth.err) : null;

  if (c.me) {
    const t = auth.targets;
    return [
      h('h3', 'Мій акаунт Telegram'),
      h('div.acc', h('div.grow', 'Увійшла як ', h('b', c.me.name), c.me.username ? ` (@${c.me.username})` : ''),
        h('button.btn', { on: { click: userLogout } }, 'Вийти')),
      err,
      h('div.field', { style: { marginTop: '10px' } }, h('label', 'Куди публікувати'),
        c.target ? h('div.row', h('b.grow', (c.target.broadcast ? '📢 ' : '👥 ') + c.target.title + (c.target.username ? ` · @${c.target.username}` : '')),
          h('button.btn', { on: { click: loadTargets } }, 'Змінити')) : h('button.btn.primary', { on: { click: loadTargets } }, 'Вибрати канал')),
      t === 'loading' ? h('div.hint', h('span.spin'), 'Завантажую твої канали…') : null,
      Array.isArray(t) ? (t.length ? h('div.chatlist', ...t.map(x => h('button.btn' + (c.target && c.target.id === x.id ? '.primary' : ''), {
        on: { click: () => { saveCfg({ target: x }); auth.targets = null; renderCfg(); renderPreview(); } }
      }, (x.broadcast ? '📢 ' : '👥 ') + x.title + (x.username ? ` · @${x.username}` : ''))))
        : h('div.hint', 'Не знайшов каналів, де ти можеш публікувати.')) : null,
      h('p.hint', 'Пост іде від твого імені, як із Telegram Desktop. Ця сесія — повний доступ до акаунту: вона зберігається лише в цьому браузері. Завершити її можна тут або в Telegram → Налаштування → Пристрої («SideDeck»).')
    ];
  }

  const phone = h('input.inp', { type: 'tel', placeholder: '+380…', autocomplete: 'off' });
  const stepBox = (() => {
    if (auth.step === 'code' || auth.step === 'password') {
      const inp = h('input.inp', { type: auth.step === 'password' ? 'password' : 'text', placeholder: auth.step === 'code' ? 'Код із Telegram' : 'Пароль двоетапної перевірки' + (auth.hint ? ` (підказка: ${auth.hint})` : ''), autocomplete: 'one-time-code' });
      const go = () => { if (!inp.value.trim()) return; const r = auth.resolve; auth.resolve = null; auth.step = 'wait'; auth.err = ''; renderCfg(); r(inp.value.trim()); };
      inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      setTimeout(() => inp.focus(), 0);
      return h('div.field', h('label', auth.step === 'code' ? 'Код (прийшов у застосунок Telegram)' : 'Хмарний пароль'),
        h('div.row', inp, h('button.btn.primary', { on: { click: go } }, 'Далі')));
    }
    if (auth.step === 'wait') return h('div.hint', h('span.spin'), 'Зв’язуюсь із Telegram…');
    return h('div.field', h('label', 'Номер телефону акаунту'), h('div.row', phone,
      h('button.btn.primary', { on: { click: () => startLogin(phone.value) } }, 'Увійти')));
  })();
  phone.onkeydown = (e) => { if (e.key === 'Enter') startLogin(phone.value); };

  return [
    h('h3', 'Мій акаунт Telegram'),
    h('ol.hint', { style: { margin: '0 0 12px', paddingLeft: '18px' } },
      h('li', 'Відкрий ', h('a', { href: 'https://my.telegram.org/apps', target: '_blank' }, 'my.telegram.org'), ', увійди своїм номером → API development tools.'),
      h('li', 'Створи застосунок: будь-яка назва (наприклад, SideDeck), платформа Desktop. Скопіюй сюди api_id і api_hash.'),
      h('li', 'Впиши номер і натисни «Увійти» — код прийде в Telegram, як при вході на новому пристрої.')),
    h('div.when', h('div.field', h('label', 'api_id'), apiId), h('div.field', h('label', 'api_hash'), apiHash)),
    err,
    stepBox,
    h('p.hint', 'Номер, код і пароль ідуть напряму в Telegram. SideDeck зберігає лише сесію — у цьому браузері.')
  ];
}

function renderCfg() {
  const c = st.cfg;
  const modes = h('div.field', h('label', 'Від кого публікувати'), h('div.types',
    ...[['user', '👤 Від мого акаунту'], ['bot', '🤖 Через бота']].map(([id, l]) => h('button.chip' + (c.mode === id ? '.sel' : ''), {
      on: { click: () => { saveCfg({ mode: id }); renderCfg(); renderPreview(); } }
    }, l))));
  fill($('#cfg'), modes, ...(c.mode === 'user' ? userSection(c) : botSection(c)), ...commonSection(c));
}

async function init() {
  st.settings = await SD.loadSettings();
  applyTheme(st.settings);
  const o = await chrome.storage.local.get([KEY, 'twitchAuth']);
  st.cfg = migrateSites(migrateTemplates({ ...CFG_DEFAULTS, ...(o[KEY] || {}) }));
  await chrome.storage.local.set({ [KEY]: st.cfg });
  st.login = o.twitchAuth?.login || '';
  st.type = st.cfg.type || 'game';
  st.tplId = tplForType(st.type).id;
  st.time = st.cfg.time || '20:00';
  st.link = st.cfg.link || suggestLinks()[0] || '';
  $('#cfg-btn').onclick = () => openCfg();
  renderForm();
  renderResults();
  renderPreview();
  if (!ready()) openCfg(true);
  $('#title').focus();
}
init();
