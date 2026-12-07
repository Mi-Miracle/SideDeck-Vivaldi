// Пошук постерів на звичайних сайтах (uakino, kino-teatr.ua і будь-який доданий):
// беремо сторінку результатів пошуку і витягаємо картинки, що стоять у посиланнях.
// Працює і над завантаженим HTML (DOMParser на сторінці анонсу), і прямо у вкладці сайту.
(function () {
  const SKIP = /logo|avatar|icon|sprite|banner|counter|pixel|placeholder|noimage|no-image|blank\.|\.svg(\?|$)|\.gif(\?|$)/i;
  const PREFIX = /^(фільм|серіал|мультфільм|мультсеріал|аніме|гра|film|movie|series)\s*[:\-–]?\s*/i;

  function pickSrc(img) {
    let src = img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('data-lazy-src') || img.getAttribute('data-lazy') || '';
    if (!src) {
      const ss = img.getAttribute('data-srcset') || img.getAttribute('srcset');
      if (ss) src = ss.split(',').pop().trim().split(/\s+/)[0];
    }
    if (!src) src = img.getAttribute('src') || '';
    return src.startsWith('data:') ? '' : src;
  }
  // посилання на картку: саме зображення в <a> або сусіднє посилання в тому ж блоці
  function linkFor(img) {
    const a = img.closest('a[href]');
    if (a) return a;
    let p = img.parentElement;
    for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
      const x = p.querySelector('a[href]');
      if (x) return x;
    }
    return null;
  }

  // doc — документ сторінки результатів, base — її адреса; linkMatch — regexp для потрібних посилань
  function parse(doc, base, { max = 10, linkMatch = '' } = {}) {
    doc = doc || document;
    base = base || location.href;
    const abs = (u) => { try { return new URL(u, base).href; } catch (_) { return ''; } };
    const re = linkMatch ? new RegExp(linkMatch, 'i') : null;
    const out = [];
    const seen = new Set();
    for (const img of doc.querySelectorAll('img')) {
      const a = linkFor(img);
      if (!a) continue;
      const href = abs(a.getAttribute('href'));
      if (!href || /^javascript:/i.test(href) || (re && !re.test(href))) continue;
      let src = pickSrc(img);
      if (!src) continue;
      src = abs(src);
      if (!/^https?:/i.test(src) || SKIP.test(src)) continue;
      const w = Number(img.getAttribute('width')) || img.naturalWidth || 0;
      const hh = Number(img.getAttribute('height')) || img.naturalHeight || 0;
      if ((w && w < 70) || (hh && hh < 90)) continue;
      let title = (img.getAttribute('alt') || img.getAttribute('title') || a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
      title = title.replace(PREFIX, '').replace(/^[«"„“](.*)[»"“”]$/, '$1').trim();
      if (title.length < 2 || seen.has(src)) continue;
      seen.add(src);
      out.push({ img: src, title: title.slice(0, 120), href });
      if (out.length >= max) break;
    }
    return out;
  }

  // сторінка-заглушка Cloudflare чи іншої перевірки «чи ти людина»
  const isChallenge = (html) => /Just a moment\.\.\.|cf-chl|challenge-platform|cf_chl_opt|ddos-guard|Checking your browser/i.test(html || '');

  // Відомі українські сайти. {q} — місце для назви.
  const PRESETS = [
    { id: 'kinoteatr', name: 'kino-teatr.ua', url: 'https://kino-teatr.ua/uk/main/search/keyword/{q}.phtml', types: ['movie', 'series'], linkMatch: '/(film|serial)/' },
    { id: 'uakino', name: 'uakino.best', url: 'https://uakino.best/index.php?do=search&subaction=search&story={q}', types: ['movie', 'series'] }
  ];

  globalThis.SDSites = { parse, isChallenge, PRESETS };
})();
