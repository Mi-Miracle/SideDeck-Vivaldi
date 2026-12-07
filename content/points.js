// Автозбір бонусних балів каналу на twitch.tv (працює, поки відкрита вкладка зі стрімом).
(() => {
  let enabled = true;
  let lastClick = 0;

  const ask = () => chrome.runtime.sendMessage({ type: 'autoClaimEnabled' }, (r) => {
    if (!chrome.runtime.lastError && r && r.ok) enabled = !!r.data;
  });
  ask();
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) ask(); });

  function findBonus() {
    const icon = document.querySelector('.claimable-bonus__icon');
    if (icon) return icon.closest('button');
    return document.querySelector('[data-test-selector="community-points-summary"] button[aria-label*="onus" i]');
  }

  function tick() {
    if (!enabled || Date.now() - lastClick < 5000) return;
    const btn = findBonus();
    if (!btn) return;
    lastClick = Date.now();
    btn.click();
    chrome.runtime.sendMessage({ type: 'pointsClaimed' }, () => void chrome.runtime.lastError);
  }

  setInterval(tick, 2000);
})();

// Автозбір Twitch Drops: коли відкрита сторінка інвентарю (twitch.tv/drops/inventory),
// натискає «Отримати» на всіх готових дропах і оновлює сторінку раз на 15 хв, щоб підтягувати прогрес.
(() => {
  let on = true;
  const ask = () => chrome.storage.local.get('settings').then(r => { on = r.settings?.twitch?.autoDrops !== false; }).catch(() => {});
  ask();
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) ask(); });
  const CLAIM = /^(claim( now)?|отримати( зараз)?|забрать( сейчас)?|получить|odbierz|reclamar|abholen|réclamer|riscatta)$/i;
  const isInv = () => /^\/(drops\/)?inventory/.test(location.pathname);
  let busy = false;
  let loadedAt = Date.now();

  async function tick() {
    if (!on || !isInv() || busy) return;
    const btns = [...document.querySelectorAll('button')].filter(b => !b.disabled && CLAIM.test((b.innerText || '').trim()));
    if (!btns.length) {
      // сторінку не видно і давно не оновлювали — оновлюємо, щоб Twitch показав нові готові дропи
      if (document.hidden && Date.now() - loadedAt > 15 * 60 * 1000) location.reload();
      return;
    }
    busy = true;
    for (const b of btns) {
      const card = b.closest('[class*="inventory"], [class*="drop"], div');
      const name = (card?.querySelector('p, h3, h4')?.innerText || '').trim().slice(0, 60);
      b.click();
      chrome.runtime.sendMessage({ type: 'dropClaimed', name }, () => void chrome.runtime.lastError);
      await new Promise(r => setTimeout(r, 1500 + Math.random() * 1000));
    }
    busy = false;
  }
  setInterval(tick, 5000);
})();
