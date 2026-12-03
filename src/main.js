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
const chats = existsSync(STATES) ? JSON.parse(readFileSync(STATES, 'utf8')) : {};
const inTurn = oneAtATime();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// shortcut: kept in memory, so a restart forgets who the owner was talking to; fine for a 2-hour pause.
const ownerAt = new Map();
const botSent = new Set();

// Sends with an id chosen first, so the bot can tell its own messages from the owner's.
async function send(sock, to, text) {
  const messageId = generateMessageIDV2(sock.user?.id);
  botSent.add(messageId);
  if (botSent.size > 1000) botSent.delete(botSent.values().next().value);
  await sock.sendMessage(to, { text }, { messageId });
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

  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') { live = sock; console.log('Connected to WhatsApp.'); }
    if (connection === 'close') {
      live = undefined;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.connectionReplaced) {
        // Another copy (or WhatsApp Web with this link) took over: reconnecting would just kick it off in turn, forever.
        console.error('Another copy of the bot took over this WhatsApp link. Stopping this one.');
        process.exit(1);
      }
      const loggedOut = code === DisconnectReason.loggedOut;
      console.log(loggedOut ? `Logged out: delete ${AUTH_DIR} and pair again.` : 'Connection closed, reconnecting…');
      if (!loggedOut) setTimeout(start, 5000);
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
let live; // the WhatsApp connection while it's open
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
setInterval(() => remind().catch((err) => console.error('Reminder check failed:', err)), 60e3);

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
setInterval(() => summarise().catch((err) => console.error('Morning summary failed:', err)), 60e3);

start().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
