import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handle, freeTimes, oneAtATime, checkConfig } from '../src/flow.js';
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

test('ignores messages that are not about booking (a common question gets its answer instead)', async () => {
  const { replies, state } = await chat(['Hi! How was your weekend?']);
  assert.deepEqual(replies, []);
  assert.equal(state, null);
  const hours = await chat(['Hi! Are you open on Monday?']);
  assert.match(hours.replies[0], /^Our opening hours:/);
  assert.equal(hours.state, null, 'no booking started');
});

test('books a full appointment and tells the client and the owner', async () => {
  // book -> City Centre -> Blow dry -> first day (Fri 4 Dec) -> first time -> name
  const { replies, owner, calendar, state } = await chat(['Can I book please', '1', '2', '1', '1', 'Thandi M']);
  assert.equal(state, null);
  assert.equal(replies.at(-1), 'You’re booked! ✅\n\nBlow dry at Example Hair Studio City Centre\nFriday 4 Dec at 10:30\nName: Thandi M\n\nTo change or cancel, call 010 000 0000.');
  assert.match(owner, /New booking: Thandi M/);
  const [{ id, ...saved }] = calendar.all;
  assert.match(id, /^[0-9a-f-]{36}$/, 'each booking has its own id');
  assert.deepEqual(saved, { location: 'city', service: 'Blow dry', minutes: 40, date: '2026-12-04', start: '10:30', name: 'Thandi M',
    phone: from, chat: '', bookedAt: +NOW, status: 'booked' });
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

test('every open time is offered, including the afternoon', async () => {
  // Blow dry on Tuesday 8 Dec: 08:00 to 16:20 fits before 17:00 closing, every 30 minutes = 17 times.
  const { replies } = await chat(['book', '1', '2', '3']);
  assert.match(replies.at(-1), /^Tuesday 8 Dec\. What time\?\n1\. 08:00\n/);
  assert.match(replies.at(-1), /\n17\. 16:00$/);
});

test('a day split around lunch offers both parts', async () => {
  const split = structuredClone(config);
  split.locations.city.hours = [
    // Afternoon listed first, so the order check below really tests the sorting.
    { days: ['Saturday'], opens: '13:00', closes: '17:00' },
    { days: ['Saturday'], opens: '08:00', closes: '12:00' },
  ];
  const times = await freeTimes(split, jsonCalendar(), 'city', blowDry, '2026-12-05', NOW);
  assert.ok(times.includes('11:00') && times.includes('13:00') && times.includes('16:00'), times.join(' '));
  assert.ok(!times.includes('12:00') && !times.includes('12:30'), 'nothing in the lunch break');
  assert.deepEqual(times, [...times].sort(), 'in time order');
});

test('trigger words with spaces around them still match', async () => {
  const cfg = { ...config, triggers: [' book ', 'appointment '] };
  assert.equal((await chat(['can I book'], { cfg })).replies.length, 1);
  assert.equal((await chat(['an appointment now please'], { cfg })).replies.length, 1);
});

test('trigger words work in any script, as whole words only', async () => {
  const cfg = { ...config, triggers: ['записаться', 'حجز', 'book'] };
  assert.equal((await chat(['Хочу записаться'], { cfg })).replies.length, 1, 'Cyrillic');
  assert.equal((await chat(['أريد حجز'], { cfg })).replies.length, 1, 'Arabic');
  assert.equal((await chat(['BOOK now'], { cfg })).replies.length, 1);
  assert.equal((await chat(['Saw you on Facebook'], { cfg })).replies.length, 0, 'not inside other words');
  assert.equal((await chat(['I booked last week'], { cfg })).replies.length, 0);
});

test('a day that just filled up is dropped, and is not a wrong answer', async () => {
  const calendar = jsonCalendar();
  let state = null;
  for (const text of ['book', '1', '4']) state = (await handle({ state, text, from, now: NOW, config, calendar })).state; // gel nails, 60 min
  const day = state.days[0];
  for (const start of ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'])
    await calendar.book({ location: 'city', service: 'Gel nails', minutes: 60, date: day, start });
  const r = await handle({ state, text: '1', from, now: NOW, config, calendar });
  assert.match(r.replies[0], /has just filled up\. Please pick another day/);
  assert.equal(r.state.step, 'day');
  assert.equal(r.state.wrong, 0, 'not counted against the customer');
  assert.ok(!r.state.days.includes(day), 'full day removed');
});

test('settings problems are found before the bot starts', () => {
  assert.deepEqual(checkConfig(config), [], 'the example is valid');
  const bad = structuredClone(config);
  bad.slot_minutes = 0;
  bad.time_zone = 'Mars/Base';
  bad.locations.city.hours[0].days = ['tuesday'];
  bad.locations.city.hours[1].opens = '18:00';
  bad.locations.north.services[0].minutes = 0;
  const problems = checkConfig(bad).join('\n');
  assert.match(problems, /"slot_minutes" must be a whole number above 0/);
  assert.match(problems, /"time_zone" "Mars\/Base" isn't a time zone/);
  assert.match(problems, /"tuesday" isn't a day; write it like "Tuesday"/);
  assert.match(problems, /opens "18:00" and closes "18:00"/);
  assert.match(problems, /location "north": every service needs a "name" and "minutes" above 0/);
});

test('reminder settings are checked', () => {
  const bad = { ...config, reminder_hours: [24, 'two'], quiet_hours: { from: '8pm' } };
  const problems = checkConfig(bad).join('\n');
  assert.match(problems, /"reminder_hours" must be a list of hours/);
  assert.match(problems, /"quiet_hours" needs "from" and "to" times/);
});

test('aliases must be lists of words', () => {
  const bad = structuredClone(config);
  bad.locations.city.aliases = 'town';
  bad.locations.city.services[0].aliases = ['cut', ''];
  const problems = checkConfig(bad).join('\n');
  assert.match(problems, /location "city": "aliases" must be a list of words/);
  assert.match(problems, /"aliases" of "Cut and blow dry" must be a list of words/);
});

test('one typed message never books on its own, whatever it says', async () => {
  for (const text of ['blow dry at city centre tomorrow at 10:30 my name is Thandi', 'book gel nails city centre saturday 9am name is Ann',
    'cut and blow dry today 2pm at city, my name is Lee', 'book', 'haircut friday']) {
    const { calendar } = await chat([text]);
    assert.equal(calendar.all.length, 0, text);
  }
});

test('settings that would break the bot silently are caught too', () => {
  for (const triggers of [[], [''], ['book', '  '], 'book', null]) {
    assert.match(checkConfig({ ...config, triggers }).join('\n'), /"triggers" needs a list of at least one word/, JSON.stringify(triggers));
  }
  const noDays = structuredClone(config);
  delete noDays.locations.city.hours[0].days;
  assert.match(checkConfig(noDays).join('\n'), /location "city": every hours entry needs "days"/);
  const noZone = { ...config };
  delete noZone.time_zone;
  assert.match(checkConfig(noZone).join('\n'), /"time_zone" is missing/);
});

test('0 stops; wrong answers are repeated, then handed to the owner', async () => {
  assert.match((await chat(['book', '0'])).replies.at(-1), /nothing was booked/);
  const { replies, owner, state } = await chat(['book', 'hello', 'nine', '7']);
  assert.match(replies[1], /Please reply with a number/);
  assert.match(replies.at(-1), /Someone from Example Hair Studio will message you/);
  assert.match(owner, /got stuck/);
  assert.equal(state, null);
});

test('asking to book again partway through starts over, without a wrong answer', async () => {
  const { replies, state } = await chat(['book', '1', 'Hi again, can I book a blow dry?']);
  assert.match(replies.at(-1), /^Hi! 👋 Let’s get you booked/);
  assert.equal(state.step, 'location');
  assert.equal(state.wrong, 0);
});

test('answering the name question with "Booking for…" books, it doesn\'t start over', async () => {
  const { replies, calendar } = await chat(['book', '1', '2', '1', '1', 'Booking for Thandi please']);
  assert.match(replies.at(-1), /^You’re booked!/);
  assert.equal(calendar.all.length, 1);
});

test('answers with words after the number count: "2 please", "2, book me in"', async () => {
  const { replies, calendar } = await chat(['book', '1 please', '2, book me in please', '1 thanks', '1', 'Thandi']);
  assert.match(replies.at(-1), /^You’re booked! ✅\n\nBlow dry at Example Hair Studio City Centre/);
  assert.equal(calendar.all.length, 1);
  const { state } = await chat(['book', 'one']);
  assert.equal(state.wrong, 1, 'a word alone is still not an answer');
});

test('a time or date typed out is used as said, never read as an option number', async () => {
  // Option 10 at this time question is 15:00 and option 4 at the day question is Wednesday 9 Dec: typed times and
  // dates must never land there.
  const atTime = ['book', '1', '2', '1']; const atDay = ['book', '1', '2'];
  for (const [steps, typed, field, want] of [
    [atTime, '10:30', 'time', '10:30'], [atTime, '2pm', 'time', '14:00'], [atTime, '2 pm', 'time', '14:00'],
    [atTime, '12 noon', 'time', '12:00'], [atTime, '2 in the afternoon', 'time', '14:00'], [atTime, '5 this evening', 'time', '17:00'],
    [atTime, "2 o'clock", 'time', '14:00'], [atTime, '2 a.m.', 'time', undefined], [atDay, '4 Dec', 'day', '2026-12-04'],
    [atDay, '4 december', 'day', '2026-12-04'], [atDay, '5th', 'day', '2026-12-05'], [atDay, '8 Tuesday', 'day', '2026-12-08'],
    [atDay, '3 tomorrow morning', 'day', '2026-12-05'], [atDay, '2 next week', 'day', undefined]]) {
    const { replies, state, calendar } = await chat([...steps, typed]);
    assert.equal(state[field], want, typed);
    if (want === undefined) assert.match(replies.at(-1), /^Please reply with a number/, typed);
    assert.equal(calendar.all.length, 0, 'nothing booked without the name and a check');
  }
});

test('ordinary words after the number are fine, even ones starting like a month or day', async () => {
  for (const reply of ['2 for my wedding please', '2, we just got married', '2 sunny day', '2 thanks']) {
    const { state } = await chat(['book', '1', reply]);
    assert.equal(state.step, 'day', reply);
  }
});

test('a typed request fills what it can and is checked before booking', async () => {
  const { replies, state, calendar } = await chat(['Hi, can I book a blow dry at city centre tomorrow at 10:30? My name is Thandi']);
  assert.equal(replies[0], 'Hi! 👋 Let’s get you booked at Example Hair Studio.\n\nCity Centre. Blow dry. Saturday 5 Dec. 10:30. Please check:\nBlow dry at Example Hair Studio City Centre\nSaturday 5 Dec at 10:30\nName: Thandi\n\nReply 1 to book or 2 to start again.');
  assert.equal(state.step, 'confirm');
  assert.equal(calendar.all.length, 0, 'not booked before the customer confirms');
  const yes = await handle({ state, text: 'yes book it', from, phone: from, now: NOW, config, calendar });
  assert.match(yes.replies[0], /^You’re booked! ✅\n\nBlow dry at Example Hair Studio City Centre\nSaturday 5 Dec at 10:30/);
  assert.deepEqual(calendar.all.map((b) => [b.date, b.start, b.name]), [['2026-12-05', '10:30', 'Thandi']]);
});

test('a service and a day start a booking without the word "book"; only the missing questions are asked', async () => {
  const { replies, state } = await chat(['blow dry friday morning at city centre']);
  // Friday 4 Dec from 10:30 (an hour's notice), morning only.
  assert.equal(replies[0], 'Hi! 👋 Let’s get you booked at Example Hair Studio.\n\nCity Centre. Blow dry. Friday 4 Dec. What time?\n1. 10:30\n2. 11:00\n3. 11:30');
  assert.equal(state.step, 'time');
});

test('chat that only mentions a service or a day is left alone', async () => {
  for (const text of ['my nails broke lol', 'see you friday', 'colour is gorgeous!']) {
    assert.deepEqual((await chat([text])).replies, [], text);
  }
});

test('"next Tuesday" is asked about, never guessed', async () => {
  const { replies, state } = await chat(['book a blow dry next tuesday at city centre']);
  assert.equal(state.step, 'day');
  assert.deepEqual(state.days, ['2026-12-08', '2026-12-15']);
  assert.match(replies[0], /Which day\?\n1\. Tuesday 8 Dec\n2\. Tuesday 15 Dec$/);
});

test('a taken time is never moved without asking: the nearest free times are offered', async () => {
  const calendar = jsonCalendar();
  await calendar.book({ location: 'city', service: 'Gel nails', minutes: 60, date: '2026-12-05', start: '10:00' });
  const { replies, state } = await chat(['blow dry at city centre on saturday at 10:00'], { calendar });
  assert.equal(state.step, 'time');
  assert.match(replies[0], /Sorry, 10:00 isn’t free\. The nearest times are:\n1\. 08:00\n2\. 08:30\n3\. 09:00\n4\. 11:00\n5\. 11:30\n6\. 12:00$/);
  assert.equal(calendar.all.length, 1, 'nothing booked');
});

test('a service the location does not offer is said, and the list is asked', async () => {
  const { replies, state } = await chat(['book gel nails at northside tomorrow']);
  assert.match(replies[0], /Northside\. Sorry, Northside doesn’t offer Gel nails\. What would you like\?\n1\. Cut\n2\. Beard trim/);
  assert.equal(state.step, 'service');
});

test('two services that fit equally are asked about', async () => {
  const two = structuredClone(config);
  two.locations.city.services[2].aliases.push('nails'); // "nails" now fits Colour and Gel nails
  const { replies, state } = await chat(['book nails at city centre tomorrow'], { cfg: two });
  assert.deepEqual(state.choices, [2, 3]);
  assert.match(replies[0], /What would you like\?\n1\. Colour\n2\. Gel nails/);
});

test('a change request at the check is not a yes', async () => {
  const { replies, state, calendar } = await chat(['blow dry at city centre tomorrow at 10:30 my name is Thandi', 'ok but can we make it 11:30 instead?']);
  assert.equal(calendar.all.length, 0, 'nothing booked');
  assert.equal(state.step, 'confirm');
  assert.equal(replies.at(-1), 'Please reply 1 to book or 2 to start again.');
  for (const no of ['yes but at 11:30', 'ok, can it be later?', '1 or 2?']) {
    const r = await handle({ state, text: no, from, phone: from, now: NOW, config, calendar });
    assert.equal(calendar.all.length, 0, no);
    assert.equal(r.state?.step, 'confirm', no);
  }
});

test('a very long reply at the check is answered at once', async () => {
  const { state, calendar } = await chat(['blow dry at city centre tomorrow at 10:30 my name is Thandi']);
  const start = Date.now();
  const r = await handle({ state, text: `${'ok '.repeat(1000)}but`, from, phone: from, now: NOW, config, calendar });
  assert.ok(Date.now() - start < 200, `took ${Date.now() - start} ms`);
  assert.equal(r.state.step, 'confirm');
  const yes = await handle({ state, text: 'Yes, book it please!', from, phone: from, now: NOW, config, calendar });
  assert.match(yes.replies[0], /^You’re booked!/);
});

test('a newer typed detail wins over an older one', async () => {
  const { state } = await chat(['blow dry at 10 at city centre', 'saturday at 11']);
  assert.equal(state.day, '2026-12-05');
  assert.equal(state.time, '11:00');
});

test('2 at the check starts again from the beginning', async () => {
  const { replies, state } = await chat(['blow dry at city centre tomorrow at 10:30 my name is Thandi', '2']);
  assert.match(replies.at(-1), /^No problem, let’s start again\.\n\nWhich salon\?/);
  assert.equal(state.step, 'location');
  assert.equal(state.typed, undefined);
});

test('typed answers at a step also fill the later questions', async () => {
  // At "What would you like?": "blow dry saturday at 11am" picks the service, the day and the time at once.
  const { replies, state } = await chat(['book', '1', 'blow dry saturday at 11am']);
  assert.equal(state.step, 'name');
  assert.equal(state.day, '2026-12-05');
  assert.equal(state.time, '11:00');
  assert.match(replies.at(-1), /^Blow dry\. Saturday 5 Dec\. 11:00\. Last step/);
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
  assert.deepEqual(checkConfig(own), []);
});
