import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  reconnectDelayMs,
  writeHealth,
  healthStale,
  alertOnce,
  clearAlert,
  downAlertText,
  loggedOutAlertText,
  backupDue,
  runBackup,
  localDay,
} from '../src/ops.js';

test('reconnect delay doubles and caps', () => {
  assert.equal(reconnectDelayMs(0), 5_000);
  assert.equal(reconnectDelayMs(1), 10_000);
  assert.equal(reconnectDelayMs(2), 20_000);
  assert.equal(reconnectDelayMs(10), 5 * 60_000);
  assert.equal(reconnectDelayMs(0, { base: 1000, max: 3500 }), 1000);
  assert.equal(reconnectDelayMs(3, { base: 1000, max: 3500 }), 3500);
});

test('health is written and goes stale after 10 minutes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wbb-health-'));
  const file = join(dir, 'health.json');
  const now = new Date('2026-12-07T10:00:00+02:00');
  const h = writeHealth(file, now, { connected: true, lastTickAt: now.toISOString() });
  assert.equal(h.connected, true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).connected, true);
  assert.equal(healthStale(h, now), false);
  assert.equal(healthStale(h, new Date(+now + 9 * 60_000)), false);
  assert.equal(healthStale(h, new Date(+now + 11 * 60_000)), true);
  assert.equal(healthStale(null, now), true);
});

test('owner alerts fire once per incident, then again after clear', () => {
  const now = new Date('2026-12-07T10:00:00+02:00');
  const first = alertOnce('down', {}, now);
  assert.equal(first.send, true);
  assert.ok(first.alerts.down);
  const second = alertOnce('down', first.alerts, new Date(+now + 60_000));
  assert.equal(second.send, false);
  const cleared = clearAlert('down', second.alerts);
  const third = alertOnce('down', cleared, new Date(+now + 120_000));
  assert.equal(third.send, true);
  assert.match(loggedOutAlertText('auth'), /logged out/);
});

test('down alert text only after 10 minutes offline', () => {
  const disconnectedAt = new Date('2026-12-07T10:00:00+02:00');
  assert.equal(downAlertText(disconnectedAt, new Date(+disconnectedAt + 9 * 60_000)), undefined);
  assert.match(downAlertText(disconnectedAt, new Date(+disconnectedAt + 10 * 60_000)), /about 10 minutes/);
  assert.match(downAlertText(disconnectedAt, new Date(+disconnectedAt + 65 * 60_000)), /about 65 minutes/);
});

test('daily backup copies state files and keeps only the last 7 days', () => {
  const state = mkdtempSync(join(tmpdir(), 'wbb-bak-'));
  writeFileSync(join(state, 'bookings.json'), '[]');
  writeFileSync(join(state, 'chats.json'), '{}');
  const tz = 'Africa/Johannesburg';
  const day = localDay(new Date('2026-12-07T09:00:00+02:00'), tz);
  assert.equal(backupDue(undefined, new Date('2026-12-07T09:00:00+02:00'), tz), day);
  assert.equal(backupDue(day, new Date('2026-12-07T18:00:00+02:00'), tz), undefined);

  const dest = runBackup(state, day, { keep: 7 });
  assert.equal(dest, join(state, 'backups', day));
  assert.equal(readFileSync(join(dest, 'bookings.json'), 'utf8'), '[]');
  assert.ok(existsSync(join(dest, 'chats.json')));
  assert.equal(existsSync(join(dest, 'summary.json')), false);

  for (let i = 1; i <= 8; i++) {
    const d = `2026-11-${String(i).padStart(2, '0')}`;
    mkdirSync(join(state, 'backups', d), { recursive: true });
    writeFileSync(join(state, 'backups', d, 'bookings.json'), '[]');
  }
  runBackup(state, '2026-12-07', { keep: 7 });
  const left = readdirSync(join(state, 'backups')).sort();
  assert.equal(left.length, 7);
  assert.ok(left.includes('2026-12-07'));
  assert.equal(left.includes('2026-11-01'), false);
});
