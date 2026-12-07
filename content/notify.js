// SideDeck: передає сигнал «сайт показав сповіщення» у фон, а той грає звук, вибраний для цього сайту.
(() => {
  if (globalThis.__sdNotifyRelay) return;
  globalThis.__sdNotifyRelay = true;
  document.addEventListener('sd-site-notify', () => {
    try { chrome.runtime.sendMessage({ type: 'siteNotify', src: 'api' }).catch(() => {}); } catch (_) {}
  });
})();
