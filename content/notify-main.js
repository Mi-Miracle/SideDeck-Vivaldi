// SideDeck: помічає, коли сайт показує системне сповіщення (Notification / showNotification),
// і подає сигнал ізольованому скрипту content/notify.js. Вміст сповіщення не читається і нікуди не йде.
(() => {
  if (window.__sdNotifyHook) return;
  window.__sdNotifyHook = true;
  const ping = () => { try { document.dispatchEvent(new CustomEvent('sd-site-notify')); } catch (_) {} };
  const N = window.Notification;
  if (typeof N === 'function') {
    window.Notification = new Proxy(N, {
      construct(target, args, newTarget) {
        const n = Reflect.construct(target, args, newTarget);
        if (N.permission === 'granted') ping();
        return n;
      }
    });
  }
  const SR = window.ServiceWorkerRegistration;
  if (SR && SR.prototype && typeof SR.prototype.showNotification === 'function') {
    const orig = SR.prototype.showNotification;
    SR.prototype.showNotification = function (...a) {
      if (!N || N.permission === 'granted') ping();
      return orig.apply(this, a);
    };
  }
})();
