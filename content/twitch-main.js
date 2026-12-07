// SideDeck · працює в контексті сторінки Twitch (world: MAIN).
// Читає з React-даних рядка чату id повідомлення, id і нік автора, стан (видалено / бан / тайм-аут)
// і записує їх у data-атрибути рядка, щоб основний скрипт розширення міг їх використати.
(() => {
  if (window.__sdTwitchMain) return;
  window.__sdTwitchMain = true;

  const LINE = '.chat-line__message, [data-a-target="chat-line-message"], .vod-message';

  function fiberOf(el) {
    for (const k in el) if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) return el[k];
    return null;
  }

  function findMessage(el) {
    let f = fiberOf(el);
    for (let i = 0; f && i < 45; i++, f = f.return) {
      const p = f.memoizedProps;
      const m = p && (p.message || p.chatMessage);
      if (m && typeof m === 'object' && (m.id || m.messageId) && (m.user || m.sender || m.author)) return { m, f };
    }
    return null;
  }

  function partText(p) {
    const c = p && p.content;
    if (typeof c === 'string') return c;
    if (!c) return '';
    if (typeof c.alt === 'string') return c.alt;
    if (typeof c.text === 'string') return c.text;
    if (typeof c.recipient === 'string') return '@' + c.recipient;
    if (typeof c.url === 'string') return c.url;
    return '';
  }

  function stamp(el) {
    const r = findMessage(el);
    if (!r) return;
    const m = r.m;
    const u = m.user || m.sender || m.author || {};
    const set = (k, v) => { v = v == null ? '' : String(v); if (el.dataset[k] !== v) el.dataset[k] = v; };
    set('sdId', m.id || m.messageId);
    set('sdUid', u.userID || u.id || '');
    set('sdLogin', (u.userLogin || u.login || '').toLowerCase());
    set('sdName', u.userDisplayName || u.displayName || u.userLogin || u.login || '');
    const state = (m.deleted || m.isDeleted) ? 'deleted' : (m.banned || m.isBanned) ? 'banned' : (m.timedOut || m.isTimedOut) ? 'timeout' : '';
    set('sdState', state);
    if (!el.dataset.sdText) {
      let text = typeof m.messageBody === 'string' ? m.messageBody : typeof m.body === 'string' ? m.body : '';
      if (!text && Array.isArray(m.messageParts)) text = m.messageParts.map(partText).join('');
      if (text) el.dataset.sdText = text;
    }
  }

  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches(LINE)) stamp(root);
    root.querySelectorAll(LINE).forEach(stamp);
  }

  let pending = new Set();
  let timer = null;
  const flush = () => { timer = null; const list = pending; pending = new Set(); list.forEach(stamp); };
  new MutationObserver((muts) => {
    for (const mu of muts) {
      const t = mu.target.nodeType === 1 ? mu.target : mu.target.parentElement;
      const line = t && t.closest && t.closest(LINE);
      if (line) pending.add(line);
      for (const n of mu.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(LINE)) pending.add(n);
        else if (n.querySelector) n.querySelectorAll(LINE).forEach(x => pending.add(x));
      }
    }
    if (pending.size && !timer) timer = setTimeout(flush, 30);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  scan(document.body);

  // Відповідь на повідомлення через власний механізм Twitch (якщо знайдемо його в React-даних).
  window.addEventListener('sd-reply', (e) => {
    const id = typeof e.detail === 'string' ? e.detail : (e.detail && e.detail.id) || '';
    const el = document.querySelector(`[data-sd-id="${CSS.escape(id)}"]`);
    let ok = false;
    if (el) {
      const r = findMessage(el);
      let f = r && r.f;
      for (let i = 0; f && i < 45 && !ok; i++, f = f.return) {
        const p = f.memoizedProps || {};
        for (const k of Object.keys(p)) {
          if (typeof p[k] === 'function' && /^(onReply|onReplyClick|setReplyContext|onReplyButtonClick|handleReply)/i.test(k)) {
            try { p[k](r.m); ok = true; break; } catch (_) {}
          }
        }
      }
    }
    window.dispatchEvent(new CustomEvent('sd-reply-result', { detail: JSON.stringify({ id, ok }) }));
  });
})();
