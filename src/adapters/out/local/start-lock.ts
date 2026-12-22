import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Longer than any start may take: a lock this old was left behind. */
export const STALE_LOCK_MS = 30_000;

export const startLockFile = (dataDir: string) => join(dataDir, 'agent-start.lock');

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Not allowed to signal it: it exists.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Whether a start lock was left by a process that died: its owner is gone, or it is older than any start. */
export async function isStaleLock(file: string, now = Date.now()): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(file);
    if (now - mtimeMs > STALE_LOCK_MS) return true;
    const pid = Number(await readFile(file, 'utf8'));
    return Number.isInteger(pid) && pid > 0 && !processExists(pid);
  } catch {
    return false; // released meanwhile
  }
}

/** Takes the lock that lets one process start the server, clearing one left behind; null while another holds it. */
export async function takeStartLock(dataDir: string): Promise<{ release(): Promise<void> } | null> {
  const file = startLockFile(dataDir);
  if (await isStaleLock(file)) {
    // Moved aside first, so two processes that both saw it stale do not remove each other's new lock.
    const aside = `${file}.${randomUUID()}`;
    await rename(file, aside).catch(() => undefined);
    await rm(aside, { force: true });
  }
  try {
    const lock = await open(file, 'wx', 0o600);
    await lock.writeFile(String(process.pid));
    await lock.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null;
    throw error;
  }
  return { release: () => rm(file, { force: true }) };
}
