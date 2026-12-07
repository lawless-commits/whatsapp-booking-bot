// Answers to common questions, the owner's morning summary, and the bookings export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle } from '../src/flow.js';
import { jsonCalendar } from '../src/calendar-json.js';
import { summaryDue, summaryText } from '../src/summary.js';

const config = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url)));
const at = (sast) => new Date(`${sast}+02:00`);
const NOW = at('2026-12-04T09:10'); // Friday
const ask = async (text, cfg = config) => (await handle({ state: null, text, from: '+27820000000', chat: 'c', now: NOW, config: cfg, calendar: jsonCalendar() }));

test('opening hours are answered from the settings', async () => {
  const r = await ask('What time are you open on Saturday?');
  assert.equal(r.replies[0], 'Our opening hours:\nCity Centre: Tuesday, Wednesday, Thursday 08:00 to 17:00 · Friday 08:00 to 18:00 · Saturday 08:00 to 14:00\nNorthside: Monday, Tuesday, Wednesday, Thursday, Friday 09:00 to 17:00\nWe’re closed on the other days.');
  assert.equal(r.state, null);
});

test('the address is answered from the settings', async () => {
  assert.equal((await ask('whats your address?')).replies[0], 'Where to find us:\nCity Centre: 12 Example Street, City Centre (010 000 0000)\nNorthside: 5 Sample Road, Northside');
});

test('the owner\'s own questions and answers, and several at once', async () => {
  assert.equal((await ask('how much is a blowout?')).replies[0], 'Our prices are on our website, or reply “book” to see what’s free.');
  assert.equal((await ask('how much does a colour cost?')).replies[0], 'Our prices are on our website, or reply “book” to see what’s free.');
  const both = (await ask('is there parking, and what are your prices?')).replies[0];
  assert.match(both, /^Our prices are on our website.*\n\nThere’s free parking right outside\.$/s);
});

test('a booking request wins over a question in the same message', async () => {
  const r = await ask('Are you open Saturday? Can I book a blow dry?');
  assert.match(r.replies[0], /^Hi! 👋 Let’s get you booked/);
});

test('only a keyword gets an answer; everything else stays with the owner', async () => {
  for (const text of [
    'Hi Natalie, how are you?',
    'thanks so much!',
    'can you open the gate for my mom',
    'I parked outside',
    'see you soon',
    'when you have a moment, can you close the account',
    'the cost of living is crazy',
    'how much do I owe you',
  ]) {
    assert.deepEqual((await ask(text)).replies, [], text);
  }
});

test('hours phrases still match when open/close is a few words after when', async () => {
  assert.match((await ask('When do you guys close on Fridays?')).replies[0], /^Our opening hours:/);
  assert.match((await ask('what time do you open tomorrow')).replies[0], /^Our opening hours:/);
  assert.match((await ask('hoe laat is julle oop')).replies[0], /^Our opening hours:/);
});

test('a salon with no addresses or Q&As still answers hours, and nothing else', async () => {
  const bare = structuredClone(config);
  delete bare.faq;
  for (const loc of Object.values(bare.locations)) delete loc.address;
  assert.match((await ask('when do you close?', bare)).replies[0], /^Our opening hours:/);
  assert.deepEqual((await ask('what is your address?', bare)).replies, []);
});

test('the morning summary lists today\'s bookings per location, once a day, on open days', () => {
  const bookings = [
    { location: 'city', service: 'Gel nails', date: '2026-12-05', start: '10:00', name: 'Ann', status: 'confirmed' },
    { location: 'city', service: 'Blow dry', date: '2026-12-05', start: '08:30', name: 'Thandi', status: 'booked' },
    { location: 'city', service: 'Colour', date: '2026-12-05', start: '11:00', name: 'Lee', status: 'cancelled' },
    { location: 'city', service: 'Cut', date: '2026-12-06', start: '09:00', name: 'Sam', status: 'booked' },
  ];
  assert.equal(summaryText(bookings, config, '2026-12-05'),
    '📅 Today, Saturday 5 Dec\nCity Centre: 08:30 Blow dry (Thandi) · 10:00 Gel nails (Ann) ✓ confirmed\nNorthside: none');
  assert.equal(summaryText([], config, '2026-12-05'), '📅 Today, Saturday 5 Dec\nNo bookings yet today.');
  assert.equal(summaryDue(config, at('2026-12-05T06:59'), undefined), undefined, 'not before 07:00');
  assert.equal(summaryDue(config, at('2026-12-05T07:00'), undefined), '2026-12-05');
  assert.equal(summaryDue(config, at('2026-12-05T09:00'), '2026-12-05'), undefined, 'once a day, also after a restart');
  assert.equal(summaryDue(config, at('2026-12-06T07:00'), '2026-12-05'), undefined, 'Sunday: every location is closed');
});

test('npm run bookings: upcoming bookings as a spreadsheet file, safe to open in Excel', () => {
  const state = mkdtempSync(join(tmpdir(), 'wbb-csv-'));
  writeFileSync(join(state, 'bookings.json'), JSON.stringify([
    { location: 'city', service: 'Blow dry', date: '2099-12-05', start: '08:30', name: 'Thandi, M', phone: '+27821234567', status: 'booked' },
    { location: 'city', service: 'Colour', date: '2099-12-05', start: '10:00', name: '=HYPERLINK("http://x")', phone: '', status: 'confirmed' },
    { location: 'city', service: 'Cut', date: '2020-01-01', start: '09:00', name: 'Old', phone: '', status: 'booked' },
  ]));
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const run = spawnSync(process.execPath, [join(repo, 'src/export.js')], { env: { ...process.env, STATE_DIR: state, CONFIG: join(repo, 'config.example.json') }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'date,time,location,service,name,phone,status\n'
    + '2099-12-05,08:30,City Centre,Blow dry,"Thandi, M",\'+27821234567,booked\n'
    + '2099-12-05,10:00,City Centre,Colour,"\'=HYPERLINK(""http://x"")",,confirmed\n');
});
