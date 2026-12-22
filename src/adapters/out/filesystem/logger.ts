import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_LOG_BYTES = 1_048_576;

export const logFilePath = (dataDir: string) => join(dataDir, 'prless.log');

/** Append a single line to prless.log, rotating to prless.log.1 once it exceeds MAX_LOG_BYTES.
 *  Never log repository source code, comment bodies or auth tokens. */
export function appendLog(dataDir: string, level: 'INFO' | 'WARN' | 'ERROR', message: string, now = () => new Date().toISOString()): void {
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = logFilePath(dataDir);
    if (existsSync(file) && statSync(file).size >= MAX_LOG_BYTES) {
      renameSync(file, `${file}.1`);
    }
    const clean = message.replace(/[\r\n]+/g, ' ').trim();
    appendFileSync(file, `${now()} [${level}] ${clean}\n`, { mode: 0o600 });
  } catch {
    /* logging must never crash the CLI or server */
  }
}

/** Return the last `count` lines from prless.log, or an empty array when no log exists yet. */
export function readRecentLogs(dataDir: string, count = 50): string[] {
  const file = logFilePath(dataDir);
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, 'utf8').trimEnd();
  if (!raw) return [];
  return raw.split('\n').slice(-count);
}
