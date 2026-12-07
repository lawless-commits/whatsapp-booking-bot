// Links to a WhatsApp number as a device (like WhatsApp Web) and runs the booking menu in its private chats.
// Env: WA_NUMBER = the business's number in international form (27821234567) for the pairing code;
// OWNER_NUMBER = where booking notes go (default WA_NUMBER: its "message yourself" chat);
// ONLY_FROM = comma-separated numbers the bot may answer (for testing, so real customers are left alone);
// CONFIG = settings file (default config.json); AUTH_DIR = the WhatsApp link (default auth);
// STATE_DIR = bookings, chats and the lock (default state). Give each business its own three to run several on one computer.
import makeWASocket, { DisconnectReason, generateMessageIDV2, useMultiFileAuthState } from '@whiskeysockets/baileys';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { handle, oneAtATime, checkConfig } from './flow.js';
import { jsonCalendar, saveJson } from './calendar-json.js';
import { toAnswer, digits } from './incoming.js';
import { claimLock } from './lock.js';
import { dueReminders } from './reminders.js';
import { summaryDue, summaryText } from './summary.js';
import {
  reconnectDelayMs,
  writeHealth,
  alertOnce,
  clearAlert,
  downAlertText,
  loggedOutAlertText,
  backupDue,
  runBackup,
  loadJson,
} from './ops.js';

const config = JSON.parse(readFileSync(process.env.CONFIG ?? 'config.json', 'utf8'));
const problems = checkConfig(config);
if (problems.length) {
  console.error(`Please fix ${process.env.CONFIG ?? 'config.json'}:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
const WA_NUMBER = digits(process.env.WA_NUMBER);
const OWNER = digits(process.env.OWNER_NUMBER) || WA_NUMBER;
const ONLY_FROM = (process.env.ONLY_FROM ?? '').split(',').map(digits).filter(Boolean);
const AUTH_DIR = process.env.AUTH_DIR || 'auth';
const STATE_DIR = process.env.STATE_DIR || 'state';

mkdirSync(STATE_DIR, { recursive: true });
const other = claimLock(join(STATE_DIR, 'bot.lock'));
if (other) {
  console.error(`The bot is already running (process ${other}). Stop that one first: two copies would answer everyone twice.`);
  process.exit(1);
}
const calendar = jsonCalendar(join(STATE_DIR, 'bookings.json'));
const STATES = join(STATE_DIR, 'chats.json');
const HEALTH = join(STATE_DIR, 'health.json');
const ALERTS = join(STATE_DIR, 'alerts.json');
const BACKUP = join(STATE_DIR, 'backup.json');
const chats = existsSync(STATES) ? JSON.parse(readFileSync(STATES, 'utf8')) : {};
const inTurn = oneAtATime();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// shortcut: kept in memory, so a restart forgets who the owner was talking to; fine for a 2-hour pause.
const ownerAt = new Map();
const botSent = new Set();

let live; // the WhatsApp connection while it's open
let reconnectAttempt = 0;
let disconnectedAt; // when the current outage started
let reconnectTimer;
let loggedDownConsole; // so a long outage is printed once while still reconnecting

// Sends with an id chosen first, so the bot can tell its own messages from the owner's.
async function send(sock, to, text) {
  const messageId = generateMessageIDV2(sock.user?.id);
  botSent.add(messageId);
  if (botSent.size > 1000) botSent.delete(botSent.values().next().value);
  await sock.sendMessage(to, { text }, { messageId });
}

async function noteOwner(text) {
  if (!OWNER || !live || !text) return;
  try {
    await send(live, `${OWNER}@s.whatsapp.net`, `📅 Booking bot: ${text}`);
  } catch (err) {
    console.error('Could not message the owner:', err);
  }
}

function tickHealth(patch = {}) {
  const now = new Date();
  writeHealth(HEALTH, now, { lastTickAt: now.toISOString(), connected: Boolean(live), ...patch });
}

async function start() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  // Checked before connecting, so a missing number fails at once instead of after a WhatsApp handshake.
  if (!auth.creds.registered && !WA_NUMBER) throw new Error('Set WA_NUMBER to the WhatsApp number to link, e.g. WA_NUMBER=27821234567');
  const sock = makeWASocket({ auth, markOnlineOnConnect: false });
  sock.ev.on('creds.update', saveCreds);

  if (!auth.creds.registered) {
    await pause(3000);
    const code = await sock.requestPairingCode(WA_NUMBER);
    console.log(`Pairing code: ${code}\nOn the phone: WhatsApp > Linked devices > Link a device > Link with phone number instead.`);
  }

  sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
    if (connection === 'open') {
      live = sock;
      const now = new Date();
      const outageNote = downAlertText(disconnectedAt, now);
      disconnectedAt = undefined;
      loggedDownConsole = false;
      reconnectAttempt = 0;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      tickHealth({ connected: true, lastConnectedAt: now.toISOString() });
      console.log('Connected to WhatsApp.');
      {
        let alerts = clearAlert('loggedOut', loadJson(ALERTS, {}));
        if (outageNote) {
          const once = alertOnce('down', alerts, now);
          alerts = once.alerts;
          saveJson(ALERTS, alerts);
          if (once.send) await noteOwner(outageNote);
        } else {
          saveJson(ALERTS, clearAlert('down', alerts));
        }
      }
    }
    if (connection === 'close') {
      live = undefined;
      const now = new Date();
      if (disconnectedAt == null) disconnectedAt = now;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.connectionReplaced) {
        // Another copy (or WhatsApp Web with this link) took over: reconnecting would just kick it off in turn, forever.
        console.error('Another copy of the bot took over this WhatsApp link. Stopping this one.');
        tickHealth({ connected: false, stoppedReason: 'connectionReplaced' });
        process.exit(1);
      }
      const loggedOut = code === DisconnectReason.loggedOut;
      tickHealth({
        connected: false,
        lastDisconnectedAt: now.toISOString(),
        ...(loggedOut ? { loggedOutAt: now.toISOString() } : {}),
      });
      console.log(loggedOut ? `Logged out: delete ${AUTH_DIR} and pair again.` : 'Connection closed, reconnecting…');
      if (loggedOut) {
        const alerts = loadJson(ALERTS, {});
        const { send: doSend, alerts: next } = alertOnce('loggedOut', alerts, now);
        saveJson(ALERTS, next);
        // Socket is usually dead here; the note is best-effort if anything is still open.
        if (doSend) {
          console.error(loggedOutAlertText(AUTH_DIR));
          try {
            await noteOwner(loggedOutAlertText(AUTH_DIR));
          } catch {
            /* ignore */
          }
        }
        return;
      }
      const delay = reconnectDelayMs(reconnectAttempt++);
      reconnectTimer = setTimeout(() => {
        start().catch((err) => {
          console.error(err.message);
          const next = reconnectDelayMs(reconnectAttempt++);
          reconnectTimer = setTimeout(() => start().catch((e) => console.error(e.message)), next);
        });
      }, delay);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return; // only new messages, not history being synced
    for (const msg of messages) {
      const incoming = toAnswer(msg, { onlyFrom: ONLY_FROM, ownerAt, botSent });
      if (!incoming) continue;
      const { jid } = incoming;

      // Replies to one chat go out in order; the conversation step itself runs one at a time across all chats.
      queues[jid] = (queues[jid] ?? Promise.resolve()).then(() => reply(sock, msg, incoming));
    }
  });
}

const queues = {};
async function reply(sock, msg, { jid, text, phone, who }) {
  try {
    const r = await inTurn(async () => {
      const r = await handle({ state: chats[jid] ?? null, text, from: who, phone, chat: jid, now: new Date(), config, calendar });
      if (r.state) chats[jid] = r.state; else delete chats[jid];
      saveJson(STATES, chats);
      return r;
    });
    tickHealth({ lastMessageAt: new Date().toISOString() });
    if (r.replies.length) await sock.readMessages([msg.key]);
    for (const line of r.replies) {
      // Reply at a person's pace, with "typing…", so it reads like the salon and not a spam bot.
      await sock.sendPresenceUpdate('composing', jid);
      await pause(1200 + Math.min(line.length * 25, 3000));
      await send(sock, jid, line);
    }
    if (r.owner && OWNER) await send(sock, `${OWNER}@s.whatsapp.net`, `📅 Booking bot: ${r.owner}`);
  } catch (err) {
    console.error('Could not handle a message:', err);
  }
}

// Reminders: every minute, in the same queue as bookings so a reminder and a reply can't change a booking at once.
async function remind() {
  if (!live) return;
  const due = await inTurn(async () => {
    const list = dueReminders(await calendar.list(), config, new Date());
    // Marked sent before sending: a crash at the wrong moment can skip a reminder, but never send one twice.
    for (const d of list) await calendar.update(d.booking.id, { reminders: [...(d.booking.reminders ?? []), ...d.hours] });
    return list;
  });
  for (const d of due) {
    try {
      await send(live, d.booking.chat, d.text);
      await pause(3000); // a few seconds apart, not a burst
    } catch (err) {
      console.error('Could not send a reminder:', err);
    }
  }
}

// The owner's morning summary, once a day: the day is saved before sending, so a restart can't send it twice.
const SUMMARY = join(STATE_DIR, 'summary.json');
async function summarise() {
  if (!live || !OWNER) return;
  const lastSent = existsSync(SUMMARY) ? JSON.parse(readFileSync(SUMMARY, 'utf8')).lastSent : undefined;
  const day = summaryDue(config, new Date(), lastSent);
  if (!day) return;
  saveJson(SUMMARY, { lastSent: day });
  await send(live, `${OWNER}@s.whatsapp.net`, summaryText(await calendar.list(), config, day));
}

/** Heartbeat, daily backup, and a one-line log while still reconnecting after 10 minutes. */
async function opsTick() {
  const now = new Date();
  tickHealth();

  // WhatsApp notes wait until reconnect (no socket while down). Log once so journald still shows it.
  if (!live && !loggedDownConsole && disconnectedAt && downAlertText(disconnectedAt, now)) {
    loggedDownConsole = true;
    console.error(downAlertText(disconnectedAt, now));
  }

  const meta = loadJson(BACKUP, {});
  const day = backupDue(meta.lastBackupDay, now, config.time_zone);
  if (day) {
    runBackup(STATE_DIR, day);
    saveJson(BACKUP, { lastBackupDay: day, at: now.toISOString() });
    console.log(`State backup saved under ${STATE_DIR}/backups/${day}/`);
  }
}

setInterval(() => remind().catch((err) => console.error('Reminder check failed:', err)), 60e3);
setInterval(() => summarise().catch((err) => console.error('Morning summary failed:', err)), 60e3);
setInterval(() => opsTick().catch((err) => console.error('Ops tick failed:', err)), 60e3);

start().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
