import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DEFAULT_PREFERENCES, type Preferences } from '../../../application/review-model';
import { isRecord } from '../../../contracts/review-value';

/** The user's choices that the server acts on, unlike the page's own settings, which stay in the browser.
 *  A file that cannot be read counts as the defaults and is replaced by the next change. */
export function createPreferences(dataDir: string) {
  const file = join(dataDir, 'preferences.json');
  function read(): Preferences {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (isRecord(value) && typeof value.agentNotes === 'boolean') return { agentNotes: value.agentNotes };
    } catch { /* none saved yet, or not readable */ }
    return DEFAULT_PREFERENCES;
  }
  return {
    read,
    write(preferences: Preferences): Preferences {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const temporary = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(preferences, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, file);
      return preferences;
    },
  };
}
