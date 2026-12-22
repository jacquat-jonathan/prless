import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The header that carries the key. */
export const KEY_HEADER = 'x-prless-key';

const isKey = (value: string) => /^[\w-]{43}$/.test(value);

/** The key that lets the user's own pages and commands use the prless server, created on first use. It is readable by
 *  the user alone, so other accounts on the machine, which can reach the port too, cannot read their repositories.
 *  It outlives the server, so a page left open keeps working after a restart; deleting the file makes a new one. */
export function serverKey(dataDir: string): string {
  const file = join(dataDir, 'server-key');
  const read = () => readFileSync(file, 'utf8').trim();
  try {
    const saved = read();
    if (isKey(saved)) return saved;
    throw new Error(`${file} does not hold a key. Delete it to make a new one.`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString('base64url');
  try {
    writeFileSync(file, key, { flag: 'wx', mode: 0o600 });
    return key;
  } catch (error) {
    // Another prless process made one first.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return read();
  }
}
