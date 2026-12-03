// Decides which WhatsApp messages the bot answers, kept apart from the connection so it can be tested.
import { normalizeMessageContent } from '@whiskeysockets/baileys';

export const digits = (s) => (s ?? '').replace(/\D/g, '');
// After the owner writes in a chat herself, the bot stays out of it for this long.
export const OWNER_QUIET_MS = 2 * 3600e3;

const isPrivate = (jid) => /@(s\.whatsapp\.net|lid)$/.test(jid ?? '');

/** A new message the bot should answer, as { jid, text, phone, who }, or null to leave it alone.
 *  phone is "+27…" or '' when WhatsApp hides it; who names the customer for the owner's notes.
 *  Private chats only (never groups, status updates or channels), text only, and with onlyFrom set (testing)
 *  only those numbers. WhatsApp may hide a sender behind a LID ("…@lid"); the real number is then in remoteJidAlt.
 *  ownerAt remembers when the owner last wrote in each chat (from her phone, not the bot's own replies, whose ids
 *  are in botSent): the bot then leaves that chat alone for OWNER_QUIET_MS. */
export function toAnswer(msg, { onlyFrom = [], ownerAt = new Map(), botSent = new Set(), now = Date.now() } = {}) {
  const jid = msg.key?.remoteJid;
  if (!isPrivate(jid)) return null;
  const alt = msg.key.remoteJidAlt ?? msg.key.senderPn;
  if (msg.key.fromMe) {
    if (!botSent.has(msg.key.id)) for (const id of [jid, alt]) if (id) ownerAt.set(id, now);
    return null;
  }
  if ([jid, alt].some((id) => id && now - (ownerAt.get(id) ?? -Infinity) < OWNER_QUIET_MS)) return null;
  // Disappearing messages and some other kinds wrap the text in an extra layer; Baileys unwraps them.
  const content = normalizeMessageContent(msg.message);
  const text = content?.conversation ?? content?.extendedTextMessage?.text;
  if (!text) return null;
  const pn = jid.endsWith('@s.whatsapp.net') ? jid : alt?.endsWith('@s.whatsapp.net') ? alt : null;
  const phone = digits(pn?.split('@')[0]);
  // No real number (a LID with nothing behind it): never answer while testing, since it can't match onlyFrom.
  if (onlyFrom.length && !onlyFrom.includes(phone)) return null;
  // A hidden number still has the name the customer set in WhatsApp, which the owner's chat list shows too.
  const who = phone ? `+${phone}` : `${msg.pushName || 'A customer'} (number hidden by WhatsApp)`;
  return { jid, text, phone: phone && `+${phone}`, who };
}
