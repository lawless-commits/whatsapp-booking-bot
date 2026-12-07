// The owner's morning message: today's bookings per location. Pure: main.js sends it and remembers the day.
import { label, localNow, hoursOn } from './flow.js';

const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Today's date (YYYY-MM-DD) if the summary is due now: after summary_time (default 07:00, null = off), not sent
 *  today yet, and on a day at least one location is open. Otherwise undefined. */
export function summaryDue(config, now, lastSent) {
  const time = config.summary_time === undefined ? '07:00' : config.summary_time;
  if (!time) return undefined;
  const here = localNow(now, config.time_zone);
  if (lastSent === here.iso || here.min < toMin(time)) return undefined;
  return Object.values(config.locations).some((l) => hoursOn(l, here.iso).length) ? here.iso : undefined;
}

export function summaryText(bookings, config, iso) {
  const today = bookings.filter((b) => b.date === iso && b.status !== 'cancelled');
  const head = `📅 Today, ${label(iso)}`;
  if (!today.length) return `${head}\nNo bookings yet today.`;
  const lines = Object.entries(config.locations).map(([key, loc]) => {
    const here = today.filter((b) => b.location === key).sort((a, b) => a.start.localeCompare(b.start));
    return `${loc.name}: ${here.map((b) => `${b.start} ${b.service} (${b.name})${b.status === 'confirmed' ? ' ✓ confirmed' : ''}`).join(' · ') || 'none'}`;
  });
  return `${head}\n${lines.join('\n')}`;
}
