// Reminders, with a fake clock: sent once, never late, never in quiet hours, never for cancelled bookings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dueReminders } from '../src/reminders.js';
import { handle } from '../src/flow.js';
import { jsonCalendar } from '../src/calendar-json.js';

const config = { ...JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url))), reminder_hours: [24, 2], quiet_hours: { from: '20:00', to: '07:00' } };
const at = (sast) => new Date(`${sast}+02:00`); // a moment in Johannesburg time
const booking = (extra = {}) => ({ id: 'b1', location: 'city', service: 'Blow dry', minutes: 40, date: '2026-12-05', start: '10:30',
  name: 'Thandi', phone: '+27821234567', chat: '27821234567@s.whatsapp.net', bookedAt: +at('2026-12-01T09:00'), status: 'booked', ...extra });

test('the 24-hour reminder is due from 24 hours before, with the details and how to reply', () => {
  assert.deepEqual(dueReminders([booking()], config, at('2026-12-04T10:29')), [], 'not yet');
  const [due] = dueReminders([booking()], config, at('2026-12-04T10:30'));
  assert.deepEqual(due.hours, [24]);
  assert.equal(due.text, 'Hi Thandi 👋 Just a reminder of your Blow dry at Example Hair Studio City Centre tomorrow, Saturday 5 Dec at 10:30.\nReply 1 to confirm, 2 to cancel or 3 to change.');
});

test('a reminder already sent is never due again (also after a restart)', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'wbb-rem-')), 'bookings.json');
  const cal = jsonCalendar(file);
  await cal.book(booking());
  const now = at('2026-12-04T10:30');
  for (const { booking: b, hours } of dueReminders(await cal.list(), config, now)) await cal.update(b.id, { reminders: [...(b.reminders ?? []), ...hours] });
  assert.deepEqual(dueReminders(await cal.list(), config, now), []);
  assert.deepEqual(dueReminders(await jsonCalendar(file).list(), config, at('2026-12-04T11:00')), [], 'restarted: still sent once');
  const [two] = dueReminders(await jsonCalendar(file).list(), config, at('2026-12-05T08:30'));
  assert.deepEqual(two.hours, [2]);
  assert.match(two.text, /your Blow dry at Example Hair Studio City Centre today at 10:30\./);
});

test('quiet hours: a reminder due at night waits until morning, or is skipped if the visit is too close', () => {
  const early = booking({ start: '08:00' }); // the 2-hour reminder is due at 06:00, inside 20:00-07:00
  assert.deepEqual(dueReminders([early], config, at('2026-12-05T06:00')).map((d) => d.hours), [], 'waits');
  assert.deepEqual(dueReminders([early], config, at('2026-12-05T07:00')).map((d) => d.hours), [[24, 2]], 'sent at 07:00, once');
  const tooClose = booking({ start: '07:15' });
  assert.deepEqual(dueReminders([tooClose], config, at('2026-12-05T07:00')), [], 'less than 30 minutes left: skipped');
});

test('no reminders for cancelled, past, unknown-chat or late-made bookings, or when switched off', () => {
  const now = at('2026-12-05T09:00');
  assert.deepEqual(dueReminders([booking({ status: 'cancelled' })], config, now), []);
  assert.deepEqual(dueReminders([booking({ date: '2026-12-04' })], config, now), [], 'already happened');
  assert.deepEqual(dueReminders([booking({ chat: undefined })], config, now), [], 'not booked through the bot');
  // Booked at 09:00 for 10:30: both reminder times have passed, so nothing is sent right after booking.
  assert.deepEqual(dueReminders([booking({ bookedAt: +now })], config, now), []);
  assert.deepEqual(dueReminders([booking()], { ...config, reminder_hours: undefined }, now), [], 'off unless set');
});

test('replying 1 confirms and 2 cancels, freeing the slot; other chat is not touched', async () => {
  const NOW = at('2026-12-04T11:00');
  const run = async (text, b = booking({ reminders: [24] })) => {
    const calendar = jsonCalendar();
    await calendar.book(b);
    const r = await handle({ state: null, text, from: '+27821234567', phone: '+27821234567', chat: b.chat, now: NOW, config, calendar });
    return { r, calendar };
  };
  const yes = await run('1');
  assert.deepEqual(yes.r.replies, ['Thanks, see you then! 😊']);
  assert.equal(yes.calendar.all[0].status, 'confirmed');

  const no = await run('2');
  assert.match(no.r.replies[0], /^Your Blow dry on Saturday 5 Dec at 10:30 is cancelled\./);
  assert.equal(no.calendar.all[0].status, 'cancelled');
  assert.match(no.r.owner, /Thandi \(\+27821234567\) cancelled Blow dry at City Centre, Saturday 5 Dec 10:30/);
  assert.deepEqual(await no.calendar.bookings('city', '2026-12-05'), [], 'the slot is free again');

  assert.deepEqual((await run('1', booking())).r.replies, [], 'no reminder sent: "1" alone is not a booking reply');
  assert.deepEqual((await run('thanks!')).r.replies, [], 'chat after a reminder is left for the owner');
});

test('a reply is about the upcoming visit, never one that already happened today', async () => {
  const calendar = jsonCalendar();
  const chat = booking().chat;
  await calendar.book(booking({ id: 'this-morning', date: '2026-12-05', start: '08:00', reminders: [24, 2] }));
  await calendar.book(booking({ id: 'tomorrow', date: '2026-12-06', start: '10:00', reminders: [24] }));
  const r = await handle({ state: null, text: '2', from: '+27821234567', phone: '+27821234567', chat, now: at('2026-12-05T10:00'), config, calendar });
  assert.match(r.replies[0], /^Your Blow dry on Sunday 6 Dec at 10:00 is cancelled/);
  assert.deepEqual(calendar.all.map((b) => [b.id, b.status]), [['this-morning', 'booked'], ['tomorrow', 'cancelled']]);
});
