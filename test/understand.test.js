// understand(): what a typed message says about the booking. It may fill fields; it must never invent one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { understand } from '../src/understand.js';

const config = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url)));
// Friday 4 Dec 2026, 09:10 in Johannesburg.
const NOW = new Date('2026-12-04T07:10:00Z');
const u = (text) => understand(text, config, NOW);

// [message, what must be understood]. Fields not listed must be absent: understanding never guesses.
const CASES = [
  // services, with typos, aliases, joined words and the most specific name winning
  ['blow dry please', { service: ['Blow dry'] }],
  ['can i get a blowdry', { service: ['Blow dry'] }],
  ['blow-dry tomorow?', { service: ['Blow dry'] }],
  ['blwo dry', { service: ['Blow dry'] }],
  ['cut and blow dry', { service: ['Cut and blow dry'] }],
  ['a blow dry and cut', { service: ['Cut and blow dry'] }],
  ['need my nails done', { service: ['Gel nails'] }],
  ['gel manicure', { service: ['Gel nails'] }],
  ['color', { service: ['Colour'] }],
  ['COLOUR!!', { service: ['Colour'] }],
  ['beard trim', { service: ['Beard trim'] }],
  ['haircut', { service: ['Cut', 'Cut and blow dry'] }], // two businesses' services: asked once the location is known
  // locations
  ['blow dry at city centre', { service: ['Blow dry'], location: 'city' }],
  ['northside please', { location: 'north' }],
  ['nortside', { location: 'north' }],
  ['in town', { location: 'city' }],
  ['city or north', { locationOptions: ['city', 'north'] }],
  // days
  ['today', { date: '2026-12-04' }],
  ['vandag asseblief', { date: '2026-12-04' }],
  ['tomorrow', { date: '2026-12-05' }],
  ['môre oggend', { date: '2026-12-05', window: [0, 720] }],
  ['saturday', { date: '2026-12-05' }],
  ['Vrydag', { date: '2026-12-04' }],
  ['tues', { date: '2026-12-08' }],
  ['next tuesday', { dateOptions: ['2026-12-08', '2026-12-15'] }],
  ['this weekend', { dateOptions: ['2026-12-05', '2026-12-06'] }],
  ['5 Dec', { date: '2026-12-05' }],
  ['december 10', { date: '2026-12-10' }],
  ['the 8th', { date: '2026-12-08' }],
  ['9/12', { date: '2026-12-09' }],
  ['3 Jan', { date: '2027-01-03' }],
  ['5 desember', { date: '2026-12-05' }],
  ['wednesday 9 dec', { date: '2026-12-09' }],
  ['tuesday 9 dec', { dateOptions: ['2026-12-08', '2026-12-09'] }], // day and date disagree: ask
  // times
  ['at 2pm', { time: '14:00' }],
  ['14:00', { time: '14:00' }],
  ['14h30', { time: '14:30' }],
  ['half past 10', {}], // not understood: the menu asks
  ['at 2', { time: '14:00' }],
  ['at 10', { time: '10:00' }],
  ['12 noon', { time: '12:00' }],
  ["3 o'clock", { time: '15:00' }],
  ['after 2', { window: [840, 1440] }],
  ['before 11', { window: [0, 660] }],
  ['in the morning', { window: [0, 720] }],
  ['afternoon', { window: [720, 1020] }],
  ['middag', { window: [720, 1020] }],
  ['2 in the afternoon', { time: '14:00' }],
  ['5 this evening', { time: '17:00' }],
  ['10 this morning', { time: '10:00' }],
  // everything at once
  ['blow dry friday morning at city centre', { service: ['Blow dry'], location: 'city', date: '2026-12-04', window: [0, 720] }],
  ['Hi, can I book gel nails at northside tomorrow at 10:30? My name is Thandi', { service: ['Gel nails'], location: 'north', date: '2026-12-05', time: '10:30', name: 'Thandi' }],
  ['kan ek n blow dry kry vir Saterdag 10:00', { service: ['Blow dry'], date: '2026-12-05', time: '10:00' }],
  // nothing to understand: never invent
  ['Hi Natalie, how are you?', {}],
  ['thanks so much!!', {}],
  ['see you then', {}],
  ['2', {}],
  ['can I have more volume', {}], // "more" is English here, not Afrikaans "môre"
  ['1/2 head colour please', { service: ['Colour'] }], // a salon fraction, not 1 Feb
  ['3/4 leg', {}],
  ['is the sun out?', {}], // not Sunday
  ["c'mon, tomorrow then", { date: '2026-12-05' }], // not Monday
  ['sat in traffic, sorry', {}],
];

for (const [text, expected] of CASES) {
  test(`understands: ${text}`, () => {
    const got = u(text);
    const fields = ['service', 'location', 'locationOptions', 'date', 'dateOptions', 'time', 'window', 'name'];
    const shown = Object.fromEntries(fields.filter((f) => got[f] !== undefined).map((f) => [f, got[f]]));
    assert.deepEqual(shown, expected);
  });
}

test('at least 40 messages are covered', () => assert.ok(CASES.length >= 40));

test('a word close to two services is not chosen', () => {
  // "cut" (an alias of both "Cut and blow dry" and north's "Cut") with no location: both offered, nothing picked.
  assert.deepEqual(u('cut').service, ['Cut', 'Cut and blow dry']);
});

test('a huge message is read quickly (every chat waits while it runs)', () => {
  for (const text of ['a'.repeat(50000), 'blow dry tomorrow at 2 '.repeat(3000)]) {
    const start = Date.now();
    u(text);
    assert.ok(Date.now() - start < 100, `took ${Date.now() - start} ms`);
  }
});
