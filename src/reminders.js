// Which bookings are due a reminder now, and what it says. Pure: main.js marks each one sent, then sends it.
import { label, localNow as local, moment } from './flow.js';

const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const TOO_CLOSE_MS = 30 * 60e3;

const inQuiet = (min, { from, to }) => (toMin(from) <= toMin(to) ? min >= toMin(from) && min < toMin(to) : min >= toMin(from) || min < toMin(to));

/** Reminders to send now: [{ booking, hours: [24, 2], text }]. One message per booking even if several reminder
 *  times have passed (the bot was off): all of them are marked sent with it. Reminders are off unless the settings
 *  have reminder_hours. */
export function dueReminders(bookings, config, now) {
  const hours = config.reminder_hours ?? [];
  const quiet = config.quiet_hours ?? { from: '20:00', to: '07:00' };
  const here = local(now, config.time_zone);
  if (!hours.length || inQuiet(here.min, quiet)) return [];
  const out = [];
  for (const b of bookings) {
    // Only bookings made through the bot (it has the customer's chat), still on, and not about to start.
    if (!b.chat || b.status === 'cancelled') continue;
    const start = moment(b.date, b.start, config.time_zone);
    if (+now > start - TOO_CLOSE_MS) continue;
    // Due, not sent yet, and not already past when the booking was made (no reminder straight after booking).
    const due = hours.filter((h) => start - h * 3600e3 <= +now && start - h * 3600e3 >= (b.bookedAt ?? 0) && !(b.reminders ?? []).includes(h));
    if (due.length) out.push({ booking: b, hours: due, text: reminderText(b, config, here.iso) });
  }
  return out;
}

function reminderText(b, config, today) {
  const loc = config.locations[b.location];
  const where = Object.keys(config.locations).length > 1 && loc ? ` ${loc.name}` : '';
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
  const when = b.date === today ? 'today' : b.date === tomorrow ? `tomorrow, ${label(b.date)}` : `on ${label(b.date)}`;
  return `Hi ${b.name} 👋 Just a reminder of your ${b.service} at ${config.business}${where} ${when} at ${b.start}.\nReply 1 to confirm, 2 to cancel or 3 to change.`;
}
