// The simplest calendar: bookings kept in a JSON file. Any other calendar (Booksy, Google Calendar, Fresha, …)
// only needs these two calls to plug in.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';

/** Saves JSON all-or-nothing: a power cut mid-save leaves the old file, never a half-written one. */
export function saveJson(file, data) {
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1));
  renameSync(`${file}.tmp`, file);
}

/** @param {string} [file] where bookings are saved; omit to keep them in memory (tests). */
export function jsonCalendar(file) {
  const all = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  return {
    all,
    /** Bookings at a location on a date (YYYY-MM-DD): [{ start: "HH:MM", minutes, ... }] */
    async bookings(location, date) {
      return all.filter((b) => b.location === location && b.date === date);
    },
    /** Saves a booking: { location, service, minutes, date, start, name, phone } */
    async book(booking) {
      all.push(booking);
      if (file) saveJson(file, all);
      return booking;
    },
  };
}
