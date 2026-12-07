// Обгортка над GramJS для SideDeck: вхід у свій акаунт Telegram і публікація від свого імені.
import { TelegramClient, Api } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { CustomFile } from 'telegram/client/uploads.js';
import { Buffer } from 'buffer';
import bigInt from 'big-integer';

let client = null;
let creds = null;

async function connect({ apiId, apiHash, session = '' }) {
  if (client && creds && creds.apiId === apiId && creds.apiHash === apiHash && client.connected) return client;
  if (client) { try { await client.disconnect(); } catch (_) {} }
  creds = { apiId, apiHash };
  client = new TelegramClient(new StringSession(session), Number(apiId), String(apiHash), {
    connectionRetries: 3, useWSS: true, deviceModel: 'SideDeck (Vivaldi)', appVersion: 'SideDeck', systemVersion: 'Windows', langCode: 'uk'
  });
  client.setLogLevel('error');
  await client.connect();
  return client;
}

// ask: { phone(), code(), password(hint) } — повертають проміси з тим, що ввела людина
async function login(opts, ask) {
  const c = await connect(opts);
  await c.start({
    phoneNumber: ask.phone,
    phoneCode: ask.code,
    password: ask.password,
    onError: ask.onError || ((e) => { throw e; })
  });
  return { session: c.session.save(), me: await whoami() };
}

async function whoami() {
  if (!client || !(await client.checkAuthorization())) return null;
  const me = await client.getMe();
  return { id: String(me.id), name: [me.firstName, me.lastName].filter(Boolean).join(' '), username: me.username || '' };
}

// канали й групи, де можна публікувати
async function postTargets() {
  const out = [];
  for (const d of await client.getDialogs({ limit: 300 })) {
    const e = d.entity;
    if (!e || !(e instanceof Api.Channel)) continue;
    const canPost = e.creator || (e.broadcast ? e.adminRights?.postMessages : !(e.defaultBannedRights?.sendMessages) || e.adminRights);
    if (!canPost) continue;
    out.push({ id: String(e.id), hash: String(e.accessHash), title: e.title, username: e.username || '', broadcast: !!e.broadcast });
  }
  return out;
}

const peerOf = (t) => new Api.InputPeerChannel({ channelId: bigInt(t.id), accessHash: bigInt(t.hash) });

async function post(target, { html, image, silent = false, pin = false }) {
  const peer = peerOf(target);
  let msg;
  if (image) {
    const buf = Buffer.from(await image.arrayBuffer());
    const file = new CustomFile(image.name || 'poster.jpg', buf.length, '', buf);
    msg = await client.sendFile(peer, { file, caption: html, parseMode: 'html', silent, forceDocument: false });
  } else {
    msg = await client.sendMessage(peer, { message: html, parseMode: 'html', silent, linkPreview: false });
  }
  let pinErr = '';
  if (pin) { try { await client.pinMessage(peer, msg.id, { notify: false }); } catch (e) { pinErr = e.errorMessage || e.message; } }
  const url = target.username ? `https://t.me/${target.username}/${msg.id}` : `https://t.me/c/${target.id}/${msg.id}`;
  return { id: msg.id, url, pinErr };
}

async function logout() {
  if (client) { try { await client.invoke(new Api.auth.LogOut()); } catch (_) {} try { await client.disconnect(); } catch (_) {} }
  client = null; creds = null;
}

globalThis.TGUser = { connect, login, whoami, postTargets, post, logout };
