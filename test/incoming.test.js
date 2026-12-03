import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnswer, OWNER_QUIET_MS } from '../src/incoming.js';

const text = (key, body = 'book') => ({ key, message: { conversation: body } });
const PN = '27821234567@s.whatsapp.net';

test('answers a private text message, with the sender’s number', () => {
  assert.deepEqual(toAnswer(text({ remoteJid: PN })), { jid: PN, text: 'book', phone: '+27821234567', who: '+27821234567' });
  const reply = { key: { remoteJid: PN }, message: { extendedTextMessage: { text: 'book please' } } };
  assert.equal(toAnswer(reply).text, 'book please');
});

test('never answers groups, status updates, channels, its own messages or non-text', () => {
  assert.equal(toAnswer(text({ remoteJid: '120363000000000000@g.us', participant: PN })), null, 'group');
  assert.equal(toAnswer(text({ remoteJid: 'status@broadcast', participant: PN })), null, 'status');
  assert.equal(toAnswer(text({ remoteJid: '120363000000000000@newsletter' })), null, 'channel');
  assert.equal(toAnswer(text({ remoteJid: PN, fromMe: true })), null, 'own message');
  assert.equal(toAnswer({ key: { remoteJid: PN }, message: { imageMessage: {} } }), null, 'photo');
});

test('a LID chat uses the real number behind it', () => {
  const lid = { remoteJid: '123456789012345@lid', remoteJidAlt: PN };
  assert.deepEqual(toAnswer(text(lid)), { jid: '123456789012345@lid', text: 'book', phone: '+27821234567', who: '+27821234567' });
  // No real number behind it: answered (replies go to the LID chat), but the hidden ID is never shown as a phone number.
  const hidden = toAnswer({ ...text({ remoteJid: '123456789012345@lid' }), pushName: 'Thandi' });
  assert.equal(hidden.phone, '');
  assert.equal(hidden.who, 'Thandi (number hidden by WhatsApp)', 'named so the owner can find the chat');
  assert.equal(toAnswer(text({ remoteJid: '123456789012345@lid' })).who, 'A customer (number hidden by WhatsApp)');
});

test('while testing, only the listed numbers are answered', () => {
  const opts = { onlyFrom: ['27821234567'] };
  assert.ok(toAnswer(text({ remoteJid: PN }), opts));
  assert.equal(toAnswer(text({ remoteJid: '27839999999@s.whatsapp.net' }), opts), null, 'real customer left alone');
  assert.ok(toAnswer(text({ remoteJid: '123456789012345@lid', remoteJidAlt: PN }), opts), 'tester behind a LID');
  assert.equal(toAnswer(text({ remoteJid: '123456789012345@lid' }), opts), null, 'unknown LID while testing');
});

test('disappearing messages (wrapped text) are answered too', () => {
  const msg = { key: { remoteJid: PN }, message: { ephemeralMessage: { message: { extendedTextMessage: { text: 'book please' } } } } };
  assert.equal(toAnswer(msg)?.text, 'book please');
});

test('after the owner writes in a chat, the bot stays out of it for two hours', () => {
  const ownerAt = new Map(); const now = 1_000_000_000_000;
  assert.equal(toAnswer(text({ remoteJid: PN, fromMe: true, id: 'from-phone' }), { ownerAt, now }), null);
  assert.equal(toAnswer(text({ remoteJid: PN }), { ownerAt, now: now + 60e3 }), null, 'customer replies to the owner');
  assert.ok(toAnswer(text({ remoteJid: PN }), { ownerAt, now: now + OWNER_QUIET_MS }), 'bot back after two hours');
  // The owner wrote in the chat by its phone number; the customer's message comes in by their hidden ID.
  const lid = '123456789012345@lid';
  const ownerAt2 = new Map();
  toAnswer(text({ remoteJid: PN, fromMe: true, id: 'x' }), { ownerAt: ownerAt2, now });
  assert.equal(toAnswer(text({ remoteJid: lid, remoteJidAlt: PN }), { ownerAt: ownerAt2, now }), null, 'same chat by another ID');
});

test("the bot's own replies don't count as the owner writing", () => {
  const ownerAt = new Map(); const botSent = new Set(['bot-1']); const now = 1_000_000_000_000;
  toAnswer(text({ remoteJid: PN, fromMe: true, id: 'bot-1' }), { ownerAt, botSent, now });
  assert.ok(toAnswer(text({ remoteJid: PN }), { ownerAt, botSent, now: now + 1000 }));
});
