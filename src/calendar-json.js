// The simplest calendar: bookings kept in a JSON file. Any other calendar (Booksy, Google Calendar, Fresha, …)
// plugs in with the same four calls: bookings, book, and for reminders list and update.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';

/** Saves JSON all-or-nothing: a power cut mid-save leaves the old file, never a half-written one. */
export function saveJson(file, data) {
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1));
  renameSync(`${file}.tmp`, file);
}

/** @param {string} [file] where bookings are saved; omit to keep them in memory (tests). */
export function jsonCalendar(file) {
  const all = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const save = () => { if (file) saveJson(file, all); };
  return {
    all,
    /** Bookings that take up time at a location on a date (YYYY-MM-DD): [{ start: "HH:MM", minutes, ... }].
     *  Cancelled ones are kept for the owner's numbers but free their slot. */
    async bookings(location, date) {
      return all.filter((b) => b.location === location && b.date === date && b.status !== 'cancelled');
    },
    /** Saves a booking: { id, location, service, minutes, date, start, name, phone, chat, bookedAt, status } */
    async book(booking) {
      all.push(booking);
      save();
      return booking;
    },
    /** Every booking, cancelled ones included (reminders and replies to them). */
    async list() {
      return all;
    },
    /** Changes some fields of one booking, e.g. { status: 'confirmed' } or { reminders: [24] }. */
    async update(id, changes) {
      const b = all.find((x) => x.id === id);
      if (b) Object.assign(b, changes);
      save();
      return b;
    },
  };
}
