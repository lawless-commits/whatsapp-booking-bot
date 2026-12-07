// npm run bookings > bookings.csv: upcoming bookings as a spreadsheet file (CSV) for Excel or LibreOffice.
// Reads CONFIG and STATE_DIR like the bot.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { localNow } from './flow.js';

const config = JSON.parse(readFileSync(process.env.CONFIG ?? 'config.json', 'utf8'));
const file = join(process.env.STATE_DIR || 'state', 'bookings.json');
const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
const today = localNow(new Date(), config.time_zone).iso;

// Names come from customers: a cell starting with = + - or @ would run as a formula in Excel, so it gets a ' first.
const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rows = all.filter((b) => b.date >= today)
  .sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`))
  .map((b) => [b.date, b.start, config.locations[b.location]?.name ?? b.location, b.service, b.name, b.phone, b.status ?? 'booked']);
process.stdout.write([['date', 'time', 'location', 'service', 'name', 'phone', 'status'], ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n');
