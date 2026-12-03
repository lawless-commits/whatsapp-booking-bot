// The simplest calendar: bookings kept in a JSON file. Any other calendar (Booksy, Google Calendar, Fresha, …)
// only needs these two calls to plug in.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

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
      if (file) writeFileSync(file, JSON.stringify(all, null, 1));
      return booking;
    },
  };
}
