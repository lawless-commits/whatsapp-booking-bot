// Cancel and change: only your own bookings, from your own chat. The slot is free again at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handle } from '../src/flow.js';
import { jsonCalendar } from '../src/calendar-json.js';
import { dueReminders } from '../src/reminders.js';

const config = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url)));
const at = (sast) => new Date(`${sast}+02:00`);
const NOW = at('2026-12-04T09:10'); // Friday
const MINE = '27821234567@s.whatsapp.net';
const THEIRS = '27839999999@s.whatsapp.net';
const booking = (extra = {}) => ({ id: 'b1', location: 'city', service: 'Blow dry', minutes: 40, date: '2026-12-05', start: '10:30',
  name: 'Thandi', phone: '+27821234567', chat: MINE, bookedAt: +at('2026-12-01T09:00'), status: 'booked', ...extra });

async function chat(messages, { bookings = [booking()], from = MINE, now = NOW } = {}) {
  const calendar = jsonCalendar();
  for (const b of bookings) await calendar.book(structuredClone(b));
  let state = null; const replies = []; let owner;
  for (const text of messages) {
    const r = await handle({ state, text, from: '+' + from.split('@')[0], phone: '+' + from.split('@')[0], chat: from, now, config, calendar });
    state = r.state; replies.push(...r.replies); owner = r.owner ?? owner;
  }
  return { replies, owner, state, calendar };
}

test('"cancel" with one booking cancels it straight away and frees the slot', async () => {
  // Saturday 08:30 is under 24 hours away on Friday at 09:10, so the owner's note flags it.
  const { replies, owner, calendar } = await chat(['I need to cancel'], { bookings: [booking({ start: '08:30' })] });
  assert.equal(replies[0], 'Your Blow dry on Saturday 5 Dec at 08:30 is cancelled. Message us any time to book again.');
  assert.equal(calendar.all[0].status, 'cancelled');
  assert.match(owner, /^Thandi \(\+27821234567\) cancelled Blow dry at City Centre, Saturday 5 Dec 08:30\. Late cancellation \(under 24 hours\)\.$/);
  // The freed 08:30 is offered to the next customer.
  const next = await handle({ state: { location: 'city', service: 1, step: 'day', days: ['2026-12-05'], at: +NOW, wrong: 0 }, text: '1', from: 'x', now: NOW, config, calendar });
  assert.match(next.replies[0], /\n\d+\. 08:30\n/);
});

test('a cancellation more than a day ahead is not flagged as late', async () => {
  const { owner } = await chat(['cancel my booking please'], { bookings: [booking({ date: '2026-12-08' })] });
  assert.match(owner, /cancelled Blow dry at City Centre, Tuesday 8 Dec 10:30\.$/);
});

test('nobody can see or cancel another person\'s booking', async () => {
  const { replies, owner, calendar } = await chat(['cancel my appointment'], { from: THEIRS });
  assert.equal(calendar.all[0].status, 'booked', 'Thandi\'s booking is untouched');
  assert.equal(replies[0], 'I couldn’t find a booking from this chat. Someone from Example Hair Studio will help you.');
  assert.doesNotMatch(replies.join('\n'), /Blow dry|10:30|Thandi/, 'nothing about her booking is shown');
  assert.match(owner, /asked to cancel or change a booking, but none was made from this chat/);
});

test('ordinary chat with the word cancel or change is left alone', async () => {
  for (const text of ['I have to cancel our lunch on Friday, sorry', 'the weather is going to change this afternoon apparently']) {
    assert.deepEqual((await chat([text], { from: THEIRS })).replies, [], text);
  }
});

test('with several bookings the customer picks which one', async () => {
  const two = [booking(), booking({ id: 'b2', service: 'Gel nails', minutes: 60, date: '2026-12-08', start: '09:00' })];
  const { replies, state } = await chat(['cancel'], { bookings: two });
  assert.equal(replies[0], 'Which booking?\n1. Blow dry, Saturday 5 Dec at 10:30\n2. Gel nails, Tuesday 8 Dec at 09:00\n\nReply with a number (0 to stop at any time).');
  const r = await chat(['cancel', '2'], { bookings: two });
  assert.deepEqual(r.calendar.all.map((b) => b.status), ['booked', 'cancelled']);
});

test('change: pick a new time; the old booking is cancelled only when the new one is booked', async () => {
  const { replies, state, calendar } = await chat(['can I change my booking?', '1', '1']); // Friday 4 Dec, then 10:30
  assert.match(replies[0], /^Let’s find a new time for your Blow dry\. Which day\?\n1\. Friday 4 Dec\n2\. Saturday 5 Dec/);
  assert.equal(state.step, 'confirm');
  assert.match(replies.at(-1), /This replaces your booking on Saturday 5 Dec at 10:30\.\n\nReply 1 to book or 2 to start again\.$/);
  assert.deepEqual(calendar.all.map((b) => b.status), ['booked'], 'nothing changed before the confirm');
  const done = await handle({ state, text: '1', from: '+27821234567', chat: MINE, now: NOW, config, calendar });
  assert.match(done.replies[0], /^You’re booked! ✅\n\nBlow dry at Example Hair Studio City Centre\nFriday 4 Dec at 10:30/);
  assert.deepEqual(calendar.all.map((b) => [b.date, b.start, b.status]), [['2026-12-05', '10:30', 'cancelled'], ['2026-12-04', '10:30', 'booked']]);
  assert.match(done.owner, /^Thandi \(\+27821234567\) moved Blow dry from Saturday 5 Dec 10:30 to Friday 4 Dec 10:30\./);
});

test('change: the customer\'s own booking does not block a nearby new time', async () => {
  const { state } = await chat(['reschedule my blow dry', '2']); // Saturday 5 Dec, the same day
  assert.ok(state.times.includes('11:00') && state.times.includes('10:00'), 'next to the old 10:30 slot');
});

test('a reminder offers 3 to change, and 3 starts the change', async () => {
  const [due] = dueReminders([booking()], { ...config, reminder_hours: [24] }, at('2026-12-04T10:30'));
  assert.match(due.text, /Reply 1 to confirm, 2 to cancel or 3 to change\.$/);
  const { replies, state } = await chat(['3'], { bookings: [booking({ reminders: [24] })] });
  assert.match(replies[0], /^Let’s find a new time for your Blow dry\. Which day\?/);
  assert.equal(state.replacing, 'b1');
});

test('starting again during a change stays a change, so two bookings never exist at once', async () => {
  const { replies, state, calendar } = await chat(['change my booking', '1', '1', '2']);
  assert.match(replies.at(-1), /^Let’s find a new time for your Blow dry\. Which day\?/);
  assert.equal(state.replacing, 'b1');
  assert.deepEqual(calendar.all.map((b) => b.status), ['booked']);
});

test('"change" in a request for a new booking starts the booking, not a change', async () => {
  for (const text of ['Hi, I would like to book a colour, I want to change my look', 'can I book a cut, need a change']) {
    const { replies, owner } = await chat([text], { bookings: [], from: THEIRS });
    assert.match(replies[0], /^Hi! 👋 Let’s get you booked/, text);
    assert.equal(owner, undefined, text);
  }
  assert.deepEqual((await chat(['time for a change!'], { bookings: [], from: THEIRS })).replies, [], 'chat about style is left alone');
  // Still a change when it's about the booking.
  for (const text of ['change', 'can I change the time?', 'move my appointment please']) {
    assert.match((await chat([text])).replies[0], /^Let’s find a new time/, text);
  }
});

test('0 at "Which booking?" says nothing was changed', async () => {
  const two = [booking(), booking({ id: 'b2', service: 'Gel nails', minutes: 60, date: '2026-12-08', start: '09:00' })];
  const { replies, calendar } = await chat(['cancel', '0'], { bookings: two });
  assert.equal(replies.at(-1), 'No problem, nothing was changed.');
  assert.deepEqual(calendar.all.map((b) => b.status), ['booked', 'booked']);
});

test('a huge message is checked for cancel/change quickly (every chat waits while it runs)', async () => {
  for (const text of ['change' + ' '.repeat(60000) + 'x', 'change' + ' '.repeat(60000) + 'my x']) {
    const start = Date.now();
    await chat([text], { from: THEIRS });
    assert.ok(Date.now() - start < 500, `took ${Date.now() - start} ms`);
  }
});
