import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { claimLock } from '../src/lock.js';

const lockFile = () => join(mkdtempSync(join(tmpdir(), 'wbb-lock-')), 'bot.lock');

test('the first copy gets the lock', () => {
  const file = lockFile();
  assert.equal(claimLock(file), 0);
  assert.equal(readFileSync(file, 'utf8'), String(process.pid));
  assert.equal(claimLock(file), 0, 'the same copy again is fine');
});

test('a second copy is refused while the first is running', async () => {
  const file = lockFile();
  const first = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  try {
    writeFileSync(file, String(first.pid));
    assert.equal(claimLock(file), first.pid);
  } finally { first.kill(); }
});

test('a lock left by a crash is taken over', async () => {
  const file = lockFile();
  const gone = spawn(process.execPath, ['-e', '']);
  await new Promise((r) => gone.on('exit', r));
  writeFileSync(file, String(gone.pid));
  assert.equal(claimLock(file), 0);
  assert.equal(readFileSync(file, 'utf8'), String(process.pid));
});
