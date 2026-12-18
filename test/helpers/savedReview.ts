import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const legacyReview = () => readFile(new URL('../fixtures/legacy-line-review.json', import.meta.url), 'utf8');

export async function saveReview(dataDir: string, repo: string, raw: string) {
  const digest = createHash('sha1').update(`${repo}|uncommitted`).digest('hex').slice(0, 20);
  const file = join(dataDir, 'repos', `${digest}.json`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, raw);
  return file;
}
