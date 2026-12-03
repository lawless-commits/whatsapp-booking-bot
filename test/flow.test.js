import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle, freeTimes, oneAtATime } from '../src/flow.js';
import { jsonCalendar } from '../src/calendar-json.js';

const config = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url)));
const city = config.locations.city;
const [cut, blowDry, , gel] = city.services;
// Friday 4 Dec 2026, 09:10 in Johannesburg (UTC+2).
const NOW = new Date('2026-12-04T07:10:00Z');
const from = '+27820000000';

// Plays a whole conversation; returns every reply, the last owner note and the final state.
async function chat(messages, { calendar = jsonCalendar(), cfg = config, now = NOW } = {}) {
  let state = null; const replies = []; let owner;
  for (const text of messages) {
    const r = await handle({ state, text, from, phone: from, now, config: cfg, calendar });
    state = r.state; replies.push(...r.replies); owner = r.owner ?? owner;
  }
  return { replies, owner, state, calendar };
}

test('ignores messages that are not about booking', async () => {
  const { replies, state } = await chat(['Hi! Are you open on Monday?']);
  assert.deepEqual(replies, []);
  assert.equal(state, null);
});

test('books a full appointment and tells the client and the owner', async () => {
  // book -> City Centre -> Blow dry -> first day (Fri 4 Dec) -> first time -> name
  const { replies, owner, calendar, state } = await chat(['Can I book please', '1', '2', '1', '1', 'Thandi M']);
  assert.equal(state, null);
  assert.equal(replies.at(-1), 'You’re booked! ✅\n\nBlow dry at Example Hair Studio City Centre\nFriday 4 Dec at 10:30\nName: Thandi M\n\nTo change or cancel, call 010 000 0000.');
  assert.match(owner, /New booking: Thandi M/);
  assert.deepEqual(calendar.all, [{ location: 'city', service: 'Blow dry', minutes: 40, date: '2026-12-04', start: '10:30', name: 'Thandi M', phone: from }]);
});

test('a hidden number: the note names the customer, the booking has no fake phone number', async () => {
  const calendar = jsonCalendar();
  let state = null; let r;
  for (const text of ['book', '1', '2', '1', '1', 'Thandi M']) {
    r = await handle({ state, text, from: 'Thandi (number hidden by WhatsApp)', phone: '', now: NOW, config, calendar });
    state = r.state;
  }
  assert.match(r.owner, /New booking: Thandi M \(Thandi \(number hidden by WhatsApp\)\)/);
  assert.equal(calendar.all[0].phone, '');
});

test('one location skips the location question', async () => {
  const single = { ...config, locations: { city } };
  const { replies } = await chat(['book'], { cfg: single });
  assert.match(replies[0], /What would you like\?\n1\. Cut and blow dry/);
});

test('custom trigger words', async () => {
  const afrikaans = { ...config, triggers: ['bespreek'] };
  assert.equal((await chat(['Kan ek asseblief bespreek?'], { cfg: afrikaans })).replies.length, 1);
  assert.equal((await chat(['Can I book?'], { cfg: afrikaans })).replies.length, 0);
});

test('a taken time is not offered, except for services that may overlap', async () => {
  const calendar = jsonCalendar();
  await calendar.book({ location: 'city', service: 'Gel nails', minutes: 60, date: '2026-12-05', start: '10:00' });
  const free = await freeTimes(config, calendar, 'city', blowDry, '2026-12-05', NOW);
  assert.ok(!free.includes('09:30') && !free.includes('10:00') && !free.includes('10:30'), 'clashes are hidden');
  assert.ok(free.includes('09:00') && free.includes('11:00'));
  assert.ok((await freeTimes(config, calendar, 'city', cut, '2026-12-05', NOW)).includes('10:00'), 'cuts may overlap');
});

test('closed days, past days, closing time and the time zone', async () => {
  const calendar = jsonCalendar();
  assert.deepEqual(await freeTimes(config, calendar, 'city', gel, '2026-12-06', NOW), [], 'Sunday closed');
  assert.deepEqual(await freeTimes(config, calendar, 'city', gel, '2026-12-03', NOW), [], 'yesterday');
  assert.equal((await freeTimes(config, calendar, 'city', gel, '2026-12-05', NOW)).at(-1), '13:00', 'ends by 14:00 closing');
  // 23:30 UTC on Thursday is already Friday 01:30 in Johannesburg: Friday is "today", from 08:00.
  const lateThursday = new Date('2026-12-03T23:30:00Z');
  assert.equal((await freeTimes(config, calendar, 'city', gel, '2026-12-04', lateThursday))[0], '08:00');
});

test('if someone takes the time while choosing, asks for another time', async () => {
  const calendar = jsonCalendar();
  let state = null;
  for (const text of ['book', '1', '2', '1', '1']) state = (await handle({ state, text, from, now: NOW, config, calendar })).state;
  await calendar.book({ location: 'city', service: 'Blow dry', minutes: 40, date: '2026-12-04', start: '10:30' });
  const r = await handle({ state, text: 'Thandi', from, now: NOW, config, calendar });
  assert.match(r.replies[0], /10:30 was just booked by someone else. Can you come at another time\?/);
  assert.equal(r.state.step, 'time');
  assert.equal(calendar.all.length, 1, 'nothing double-booked');
});

test('two customers finishing at the same moment never get the same time', async () => {
  // A slow calendar, like a real booking API: each call takes a few milliseconds.
  const store = jsonCalendar();
  const slow = (fn) => async (...a) => { await new Promise((r) => setTimeout(r, 5)); return fn(...a); };
  const calendar = { all: store.all, bookings: slow(store.bookings), book: slow(store.book) };
  const atName = async () => {
    let state = null;
    for (const text of ['book', '1', '2', '1', '1']) state = (await handle({ state, text, from, now: NOW, config, calendar })).state;
    return state;
  };
  const [a, b] = await Promise.all([atName(), atName()]);
  const inTurn = oneAtATime();
  const results = await Promise.all([a, b].map((state, i) =>
    inTurn(() => handle({ state, text: `Client ${i}`, from, now: NOW, config, calendar }))));
  assert.equal(store.all.length, 1, 'only one booking at 10:30');
  assert.equal(results.filter((r) => /You’re booked/.test(r.replies[0])).length, 1);
  assert.match(results.find((r) => !/You’re booked/.test(r.replies[0])).replies[0], /was just booked by someone else/);
});

test('bookings are saved all-or-nothing and load again', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'wbb-')), 'bookings.json');
  await jsonCalendar(file).book({ location: 'city', service: 'Cut', minutes: 30, date: '2026-12-05', start: '09:00' });
  assert.ok(!existsSync(`${file}.tmp`), 'no temporary file left behind');
  assert.equal((await jsonCalendar(file).bookings('city', '2026-12-05')).length, 1);
});

test('0 stops; wrong answers are repeated, then handed to the owner', async () => {
  assert.match((await chat(['book', '0'])).replies.at(-1), /nothing was booked/);
  const { replies, owner, state } = await chat(['book', 'hello', 'nine', '7']);
  assert.match(replies[1], /Please reply with a number/);
  assert.match(replies.at(-1), /Someone from Example Hair Studio will message you/);
  assert.match(owner, /got stuck/);
  assert.equal(state, null);
});

test('a half-finished booking older than 30 minutes starts over', async () => {
  const calendar = jsonCalendar();
  const { state } = await handle({ state: null, text: 'book', from, now: NOW, config, calendar });
  const r = await handle({ state, text: '1', from, now: new Date(+NOW + 31 * 60e3), config, calendar });
  assert.deepEqual(r.replies, [], '"1" on its own is not a booking request');
});

test('your own config.json (if present) is valid', async (t) => {
  let own;
  try { own = JSON.parse(readFileSync(new URL('../config.json', import.meta.url))); } catch { return t.skip('no config.json'); }
  for (const loc of Object.values(own.locations)) {
    assert.ok(loc.name && loc.hours.length && loc.services.length);
    for (const s of loc.services) assert.ok(s.name && s.minutes > 0);
  }
});
