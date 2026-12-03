// Links to a WhatsApp number as a device (like WhatsApp Web) and runs the booking menu in its private chats.
// Env: WA_NUMBER = the business's number in international form (27821234567) for the pairing code;
// OWNER_NUMBER = where booking notes go (default WA_NUMBER: its "message yourself" chat);
// ONLY_FROM = comma-separated numbers the bot may answer (for testing, so real customers are left alone);
// CONFIG = settings file (default config.json).
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from '@whiskeysockets/baileys';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { handle, oneAtATime } from './flow.js';
import { jsonCalendar, saveJson } from './calendar-json.js';

const config = JSON.parse(readFileSync(process.env.CONFIG ?? 'config.json', 'utf8'));
const digits = (s) => (s ?? '').replace(/\D/g, '');
const WA_NUMBER = digits(process.env.WA_NUMBER);
const OWNER = digits(process.env.OWNER_NUMBER) || WA_NUMBER;
const ONLY_FROM = (process.env.ONLY_FROM ?? '').split(',').map(digits).filter(Boolean);

mkdirSync('state', { recursive: true });
const calendar = jsonCalendar('state/bookings.json');
const STATES = 'state/chats.json';
const chats = existsSync(STATES) ? JSON.parse(readFileSync(STATES, 'utf8')) : {};
const inTurn = oneAtATime();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function start() {
  const { state: auth, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({ auth, markOnlineOnConnect: false });
  sock.ev.on('creds.update', saveCreds);

  if (!auth.creds.registered) {
    if (!WA_NUMBER) throw new Error('Set WA_NUMBER to the WhatsApp number to link, e.g. WA_NUMBER=27821234567');
    await pause(3000);
    const code = await sock.requestPairingCode(WA_NUMBER);
    console.log(`Pairing code: ${code}\nOn the phone: WhatsApp > Linked devices > Link a device > Link with phone number instead.`);
  }

  sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
    if (connection === 'open') console.log('Connected to WhatsApp.');
    if (connection === 'close') {
      const loggedOut = lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut;
      console.log(loggedOut ? 'Logged out: delete auth/ and pair again.' : 'Connection closed, reconnecting…');
      if (!loggedOut) setTimeout(start, 5000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return; // only new messages, not history being synced
    for (const msg of messages) {
      const jid = msg.key.remoteJid;
      // Private chats only: never groups, status updates, channels, or the salon's own messages.
      if (msg.key.fromMe || !jid || !/@(s\.whatsapp\.net|lid)$/.test(jid)) continue;
      const text = msg.message?.conversation ?? msg.message?.extendedTextMessage?.text;
      if (!text) continue;
      const phone = digits(msg.key.senderPn ?? msg.key.remoteJidAlt ?? jid);
      if (ONLY_FROM.length && !ONLY_FROM.includes(phone)) continue;

      // Replies to one chat go out in order; the conversation step itself runs one at a time across all chats.
      queues[jid] = (queues[jid] ?? Promise.resolve()).then(() => reply(sock, msg, jid, text, phone));
    }
  });
}

const queues = {};
async function reply(sock, msg, jid, text, phone) {
  try {
    const r = await inTurn(async () => {
      const r = await handle({ state: chats[jid] ?? null, text, from: `+${phone}`, now: new Date(), config, calendar });
      if (r.state) chats[jid] = r.state; else delete chats[jid];
      saveJson(STATES, chats);
      return r;
    });
    for (const line of r.replies) {
      // Reply at a person's pace, with "typing…", so it reads like the salon and not a spam bot.
      await sock.readMessages([msg.key]);
      await sock.sendPresenceUpdate('composing', jid);
      await pause(1200 + Math.min(line.length * 25, 3000));
      await sock.sendMessage(jid, { text: line });
    }
    if (r.owner && OWNER) await sock.sendMessage(`${OWNER}@s.whatsapp.net`, { text: `📅 Booking bot: ${r.owner}` });
  } catch (err) {
    console.error('Could not handle a message:', err);
  }
}

start();
