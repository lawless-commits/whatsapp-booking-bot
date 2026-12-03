// Only one copy of the bot may run on the same state: two would answer every customer twice and could book the
// same time twice (the booking queue only works inside one copy).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const running = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

/** Claims the lock file for this process. Returns the other copy's process number if one is running, else 0.
 *  A lock left by a crash or power cut is taken over, because its process is gone.
 *  shortcut: after a reboot an unrelated process could reuse the old number; delete the file if that ever happens. */
export function claimLock(file) {
  const other = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
  if (other && other !== process.pid && running(other)) return other;
  writeFileSync(file, String(process.pid));
  return 0;
}
