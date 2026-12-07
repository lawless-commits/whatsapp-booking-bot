// Operations helpers for Phase 6: reconnect backoff, health heartbeat, owner alerts, daily state backups.
// Pure where it can be: pass `now` and paths in so tests don't need a real clock or WhatsApp.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { saveJson } from './calendar-json.js';

const DEFAULT_BASE_MS = 5_000;
const DEFAULT_MAX_MS = 5 * 60_000; // 5 minutes
const DEFAULT_DOWN_MS = 10 * 60_000;
const DEFAULT_KEEP_BACKUPS = 7;
const STATE_FILES = ['bookings.json', 'chats.json', 'summary.json'];

/** Milliseconds to wait before reconnect attempt `n` (0 = first retry): 5s, 10s, 20s… capped. */
export function reconnectDelayMs(attempt, { base = DEFAULT_BASE_MS, max = DEFAULT_MAX_MS } = {}) {
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  return Math.min(max, base * 2 ** n);
}

/** Writes `state/health.json`. Call on connect, disconnect, each minute tick, and after handling a message. */
export function writeHealth(file, now, patch = {}) {
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const next = {
    ...prev,
    ...patch,
    at: new Date(now).toISOString(),
  };
  saveJson(file, next);
  return next;
}

/** True when the last health tick is older than `minutes` (default 10). Missing health counts as stale. */
export function healthStale(health, now, { minutes = 10 } = {}) {
  if (!health?.at) return true;
  const at = Date.parse(health.at);
  if (!Number.isFinite(at)) return true;
  return +now - at > minutes * 60_000;
}

/**
 * Whether to send a one-shot owner note for this incident.
 * `alerts` is `{ loggedOut?: string, down?: string }` (ISO times of last alert per kind).
 * Returns `{ send: boolean, alerts }` with updated alerts when send is true.
 */
export function alertOnce(kind, alerts, now) {
  const next = { ...(alerts ?? {}) };
  if (next[kind]) return { send: false, alerts: next };
  next[kind] = new Date(now).toISOString();
  return { send: true, alerts: next };
}

/** Clear an alert kind after recovery (e.g. reconnected) so a later outage can alert again. */
export function clearAlert(kind, alerts) {
  const next = { ...(alerts ?? {}) };
  delete next[kind];
  return next;
}

/**
 * After a disconnect lasting at least `downMs`, the next successful reconnect should warn the owner once.
 * `disconnectedAt` is a Date or ms; returns the note text, or undefined if too short / unknown.
 */
export function downAlertText(disconnectedAt, now, { downMs = DEFAULT_DOWN_MS } = {}) {
  if (disconnectedAt == null) return undefined;
  const from = +disconnectedAt;
  if (!Number.isFinite(from)) return undefined;
  const ms = +now - from;
  if (ms < downMs) return undefined;
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return `The booking bot was offline for about ${minutes} minute${minutes === 1 ? '' : 's'}. It’s back now.`;
}

export function loggedOutAlertText(authDir = 'auth') {
  return `The booking bot’s WhatsApp link was logged out. Delete ${authDir}/ on the server and pair again (pairing code appears in the logs). Bookings already saved are fine.`;
}

/** YYYY-MM-DD in `timeZone` for `now`, used as the backup day key. */
export function localDay(now, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** Returns today's day string if a backup is due (not yet done today); else undefined. */
export function backupDue(lastBackupDay, now, timeZone) {
  const day = localDay(now, timeZone);
  return lastBackupDay === day ? undefined : day;
}

/**
 * Copies bookings/chats/summary into `stateDir/backups/<day>/` and deletes older backup folders
 * beyond `keep` (default 7). Missing source files are skipped. Returns the backup folder path.
 */
export function runBackup(stateDir, day, { keep = DEFAULT_KEEP_BACKUPS } = {}) {
  const root = join(stateDir, 'backups');
  const dest = join(root, day);
  mkdirSync(dest, { recursive: true });
  for (const name of STATE_FILES) {
    const src = join(stateDir, name);
    if (existsSync(src)) copyFileSync(src, join(dest, name));
  }
  const dirs = readdirSync(root)
    .filter((name) => {
      try {
        return statSync(join(root, name)).isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(name);
      } catch {
        return false;
      }
    })
    .sort();
  while (dirs.length > keep) {
    const old = dirs.shift();
    rmSync(join(root, old), { recursive: true, force: true });
  }
  return dest;
}

export function loadJson(file, fallback = {}) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
