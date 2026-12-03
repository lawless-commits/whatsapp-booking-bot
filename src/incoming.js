// Decides which WhatsApp messages the bot answers, kept apart from the connection so it can be tested.
const digits = (s) => (s ?? '').replace(/\D/g, '');

/** A new message the bot should answer, as { jid, text, phone, who }, or null to leave it alone.
 *  phone is "+27…" or '' when WhatsApp hides it; who names the customer for the owner's notes.
 *  Private chats only (never groups, status updates, channels or your own messages), text only, and with
 *  onlyFrom set (testing) only those numbers. WhatsApp may hide a sender behind a LID ("…@lid"); the real
 *  number is then in remoteJidAlt. */
export function toAnswer(msg, onlyFrom = []) {
  const jid = msg.key?.remoteJid;
  if (msg.key?.fromMe || !jid || !/@(s\.whatsapp\.net|lid)$/.test(jid)) return null;
  const text = msg.message?.conversation ?? msg.message?.extendedTextMessage?.text;
  if (!text) return null;
  const alt = msg.key.remoteJidAlt ?? msg.key.senderPn;
  const pn = jid.endsWith('@s.whatsapp.net') ? jid : alt?.endsWith('@s.whatsapp.net') ? alt : null;
  const phone = digits(pn?.split('@')[0]);
  // No real number (a LID with nothing behind it): never answer while testing, since it can't match onlyFrom.
  if (onlyFrom.length && !onlyFrom.includes(phone)) return null;
  // A hidden number still has the name the customer set in WhatsApp, which the owner's chat list shows too.
  const who = phone ? `+${phone}` : `${msg.pushName || 'A customer'} (number hidden by WhatsApp)`;
  return { jid, text, phone: phone && `+${phone}`, who };
}
