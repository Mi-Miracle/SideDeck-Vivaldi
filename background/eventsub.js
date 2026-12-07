// Twitch EventSub через WebSocket: нові фоловери і дії модераторів у реальному часі
// для каналів, відкритих у вкладках twitch.tv.
/* global SD, helixReq */

const ES = (() => {
  const URL0 = 'wss://eventsub.wss.twitch.tv/ws?keepalive_timeout_seconds=20';
  const watched = new Map();   // tabId -> login
  const idCache = {};          // login -> broadcaster id
  let ws = null;
  let key = '';
  let lastMsg = 0;
  let syncT = null;
  let errors = {};             // login -> текст помилки підписки

  async function feedPush(item) {
    const { modFeed = [] } = await chrome.storage.session.get('modFeed');
    modFeed.unshift(item);
    await chrome.storage.session.set({ modFeed: modFeed.slice(0, 120) });
    const tabs = await chrome.tabs.query({ url: ['https://www.twitch.tv/*', 'https://dashboard.twitch.tv/*'] });
    for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'sdEvent', item }).catch(() => {});
  }

  async function onEvent(type, ev) {
    if (type === 'channel.follow') {
      const item = { kind: 'follow', ch: ev.broadcaster_user_login, bid: ev.broadcaster_user_id, login: ev.user_login, name: ev.user_name, uid: ev.user_id, at: Date.parse(ev.followed_at) || Date.now() };
      await feedPush(item);
      if (typeof petEvent === 'function') petEvent('follow', `Новий фоловер у #${item.ch}: ${item.name} 👀`);
      if (typeof sfx === 'function') sfx('notify');
      const s = await SD.loadSettings();
      if (s.twitch.followNotify) {
        let age = '';
        try {
          const u = await helixReq({ path: 'users', query: { id: ev.user_id } });
          const c = Date.parse(u?.data?.[0]?.created_at);
          if (c) { const d = Math.floor((Date.now() - c) / 864e5); age = d < 1 ? 'акаунт створено сьогодні' : `акаунту ${d} дн.`; }
        } catch (_) {}
        chrome.notifications.create(`follow|${item.bid}|${item.uid}|${item.login}`, {
          type: 'basic', iconUrl: 'icons/128.png',
          title: `Новий фоловер у #${item.ch}`,
          message: `${item.name}${age ? ' · ' + age : ''}`,
          buttons: [{ title: '⛔ Бан: бот' }, { title: '⚠ Попередити (Warn)' }],
          requireInteraction: false, silent: true
        });
      }
    } else if (type === 'channel.moderate') {
      const a = ev.action;
      const obj = ev[a] || ev[a?.replace(/^shared_chat_/, '')] || {};
      await feedPush({
        kind: 'mod', ch: ev.broadcaster_user_login, at: Date.now(),
        mod: ev.moderator_user_login, action: a,
        target: obj.user_login || '', reason: obj.reason || '',
        until: obj.expires_at ? Date.parse(obj.expires_at) : null,
        body: obj.message_body || ''
      });
    }
  }

  async function subscribeAll(sessionId, logins) {
    const { twitchAuth: a } = await chrome.storage.local.get('twitchAuth');
    if (!a) return;
    errors = {};
    for (const login of logins) {
      const bid = idCache[login];
      if (!bid) continue;
      for (const type of ['channel.follow', 'channel.moderate']) {
        try {
          await helixReq({ method: 'POST', path: 'eventsub/subscriptions', body: {
            type, version: '2',
            condition: { broadcaster_user_id: bid, moderator_user_id: a.userId },
            transport: { method: 'websocket', session_id: sessionId }
          } });
        } catch (e) { errors[login] = e.message; }
      }
    }
    await chrome.storage.session.set({ esErrors: errors });
  }

  function close() {
    if (ws) { const o = ws; ws = null; try { o.close(); } catch (_) {} }
    key = '';
  }

  async function sync() {
    const { twitchAuth: a } = await chrome.storage.local.get('twitchAuth');
    const logins = [...new Set(watched.values())].filter(Boolean).slice(0, 5);
    if (!a || !logins.length) { close(); return; }
    for (const l of logins) {
      if (!idCache[l]) {
        try { idCache[l] = (await helixReq({ path: 'users', query: { login: l } }))?.data?.[0]?.id; } catch (_) {}
      }
    }
    const want = logins.filter(l => idCache[l]).sort().join(',');
    if (!want) { close(); return; }
    if (ws && key === want) return;
    close();
    key = want;
    const sock = new WebSocket(URL0);
    ws = sock;
    lastMsg = Date.now();
    sock.onmessage = (e) => {
      lastMsg = Date.now();
      let m; try { m = JSON.parse(e.data); } catch (_) { return; }
      const t = m.metadata?.message_type;
      if (t === 'session_welcome') subscribeAll(m.payload.session.id, want.split(','));
      else if (t === 'notification') onEvent(m.payload.subscription.type, m.payload.event);
      else if (t === 'session_reconnect') { close(); setTimeout(sync, 200); }
    };
    sock.onclose = () => { if (ws === sock) { ws = null; key = ''; setTimeout(sync, 5000); } };
  }
  function schedule() { clearTimeout(syncT); syncT = setTimeout(sync, 600); }

  // якщо зв'язок мовчить довше за keepalive — перепідключаємось
  setInterval(() => { if (ws && Date.now() - lastMsg > 50000) { close(); schedule(); } }, 15000);

  chrome.tabs.onRemoved.addListener((tabId) => { if (watched.delete(tabId)) schedule(); });
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.twitchAuth) { close(); schedule(); } });

  return {
    watch(tabId, login) { if (watched.get(tabId) !== login) { watched.set(tabId, login); schedule(); } },
    unwatch(tabId) { if (watched.delete(tabId)) schedule(); }
  };
})();

// клік по самому сповіщенню — профіль фоловера
chrome.notifications.onClicked.addListener((id) => {
  if (!id.startsWith('follow|')) return;
  chrome.tabs.create({ url: 'https://www.twitch.tv/' + id.split('|')[3] });
  chrome.notifications.clear(id);
});

chrome.notifications.onButtonClicked.addListener(async (id, idx) => {
  if (!id.startsWith('follow|')) return;
  const [, bid, uid, login] = id.split('|');
  chrome.notifications.clear(id);
  if (idx === 1) {
    try {
      const s = await SD.loadSettings();
      const reason = s.twitch.followWarnText || 'Підозра на бота';
      await helixReq({ method: 'POST', path: 'moderation/warnings', query: { broadcaster_id: bid, moderator_id: 'me' }, body: { data: { user_id: uid, reason } } });
      const { modHist = {} } = await chrome.storage.local.get('modHist');
      const { modFeed = [] } = await chrome.storage.session.get('modFeed');
      const ch = modFeed.find(x => x.bid === bid)?.ch || '';
      if (ch) {
        modHist[ch] = modHist[ch] || {};
        modHist[ch][login] = (modHist[ch][login] || []).concat({ t: Date.now(), k: 'warn', d: 0, r: reason }).slice(-30);
        await chrome.storage.local.set({ modHist });
      }
      chrome.notifications.create('warnok|' + login, { type: 'basic', iconUrl: 'icons/128.png', title: 'Попередження надіслано', message: `${login}: ${reason}`, silent: true });
    } catch (e) {
      chrome.notifications.create('warnerr|' + login, { type: 'basic', iconUrl: 'icons/128.png', title: 'Не вдалося попередити', message: e.message, silent: true });
    }
    return;
  }
  try {
    await helixReq({ method: 'POST', path: 'moderation/bans', query: { broadcaster_id: bid, moderator_id: 'me' }, body: { data: { user_id: uid, reason: 'бот' } } });
    const { modHist = {} } = await chrome.storage.local.get('modHist');
    const { modFeed = [] } = await chrome.storage.session.get('modFeed');
    const ch = modFeed.find(x => x.bid === bid)?.ch || '';
    if (ch) {
      modHist[ch] = modHist[ch] || {};
      modHist[ch][login] = (modHist[ch][login] || []).concat({ t: Date.now(), k: 'ban', d: 0, r: 'бот' }).slice(-30);
      await chrome.storage.local.set({ modHist });
    }
    chrome.notifications.create('banok|' + login, { type: 'basic', iconUrl: 'icons/128.png', title: 'Забанено', message: `${login} — причина: бот`, silent: true });
  } catch (e) {
    chrome.notifications.create('banerr|' + login, { type: 'basic', iconUrl: 'icons/128.png', title: 'Не вдалося забанити', message: e.message, silent: true });
  }
});
