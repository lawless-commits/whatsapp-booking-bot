// Several businesses on one computer: each copy uses only its own config, WhatsApp link and state folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const temp = () => mkdtempSync(join(tmpdir(), 'wbb-clients-'));

test('new-client.sh sets up a private folder per business', () => {
  const clients = temp();
  const run = (name) => spawnSync('bash', [join(repo, 'scripts/new-client.sh'), name], { env: { ...process.env, CLIENTS_DIR: clients }, encoding: 'utf8' });
  const ok = run('city-barber');
  assert.equal(ok.status, 0, ok.stderr);
  const dir = join(clients, 'city-barber');
  assert.deepEqual(readdirSync(dir).sort(), ['auth', 'config.json', 'env', 'state']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'))), JSON.parse(readFileSync(join(repo, 'config.example.json'))));
  assert.equal(statSync(dir).mode & 0o777, 0o700, 'only the bot user can read it');
  assert.equal(statSync(join(dir, 'env')).mode & 0o777, 0o600);
  const env = readFileSync(join(dir, 'env'), 'utf8');
  assert.match(env, /^WA_NUMBER=$/m);
  assert.match(env, /^ONLY_FROM=0$/m, 'a new business answers nobody until a test number is set');
  assert.notEqual(run('city-barber').status, 0, 'never overwrites an existing business');
  for (const bad of ['', 'City Barber', '../etc', '-x']) assert.notEqual(run(bad).status, 0, JSON.stringify(bad));
});

test('two businesses run side by side, each with its own link, bookings and lock', async () => {
  const cwd = temp();
  const start = (name) => {
    const dir = join(cwd, name);
    const env = { ...process.env, CONFIG: join(repo, 'config.example.json'), AUTH_DIR: join(dir, 'auth'), STATE_DIR: join(dir, 'state') };
    delete env.WA_NUMBER; // not linked yet: the bot stops before connecting, after claiming its folders
    const child = spawn(process.execPath, [join(repo, 'src/main.js')], { cwd, env });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    return new Promise((resolve) => child.on('exit', (code) => resolve({ code, err, pid: child.pid, dir })));
  };
  const [a, b] = await Promise.all([start('salon-a'), start('salon-b')]);
  for (const r of [a, b]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /Set WA_NUMBER/, 'not "already running": the two locks are separate');
    assert.equal(readFileSync(join(r.dir, 'state', 'bot.lock'), 'utf8'), String(r.pid), 'its own lock');
    assert.ok(existsSync(join(r.dir, 'auth')), 'its own WhatsApp link folder');
  }
  assert.ok(!existsSync(join(cwd, 'state')) && !existsSync(join(cwd, 'auth')), 'nothing in the shared default folders');
});
