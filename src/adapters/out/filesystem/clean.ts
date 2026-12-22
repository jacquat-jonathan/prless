import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createAgentReviewStorage } from './agent-store';
import { decodeReview } from './review-json';

/** Something stored that is no longer needed, with the files that hold it. */
export type Leftover = { kind: 'closed-review' | 'classic-review' | 'orphan'; label: string; paths: string[]; bytes: number };

const DAY_MS = 86_400_000;
const REVIEW_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

async function names(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** The bytes under a path and its latest change; nothing for a path that is not there. Links are not followed. */
async function measure(path: string): Promise<{ bytes: number; changed: number } | null> {
  try {
    const stat = await lstat(path);
    let { size: bytes, mtimeMs: changed } = stat;
    if (stat.isDirectory()) {
      bytes = 0;
      for (const name of await readdir(path)) {
        const inside = await measure(join(path, name));
        bytes += inside?.bytes ?? 0;
        changed = Math.max(changed, inside?.changed ?? 0);
      }
    }
    return { bytes, changed };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** What `prless clean` would delete: agent reviews closed and untouched for `days`, classic reviews as old without an
 *  unresolved comment, and as old files of agent reviews that no longer exist. Unreadable reviews are never listed. */
export async function findLeftovers(dataDir: string, days: number, now = Date.now()): Promise<Leftover[]> {
  const found: Leftover[] = [];
  const old = (changed: number) => now - changed >= days * DAY_MS;
  async function add(kind: Leftover['kind'], label: string, candidates: string[]) {
    const measured = await Promise.all(candidates.map(async path => ({ path, size: await measure(path) })));
    const present = measured.filter(({ size }) => size !== null);
    if (!present.length || !present.every(({ size }) => old(size!.changed))) return;
    found.push({ kind, label, paths: present.map(({ path }) => path), bytes: present.reduce((sum, { size }) => sum + size!.bytes, 0) });
  }
  const filesOf = (id: string) => [
    join(dataDir, 'agent-snapshots', id), join(dataDir, 'agent-feedback', id), join(dataDir, 'agent-bindings', `${id}.json`),
  ];

  for (const review of await createAgentReviewStorage(dataDir).list()) {
    if (!review.closure) continue;
    await add('closed-review', `${review.repoPath} (${review.id})`, [join(dataDir, 'agent-reviews', `${review.id}.json`), ...filesOf(review.id)]);
  }

  const known = new Set((await names(join(dataDir, 'agent-reviews'))).map(name => name.replace(/\.json$/, '')));
  const mentioned = [
    ...await names(join(dataDir, 'agent-snapshots')), ...await names(join(dataDir, 'agent-feedback')),
    ...(await names(join(dataDir, 'agent-bindings'))).map(name => name.replace(/\.json$/, '')),
  ];
  for (const id of new Set(mentioned)) {
    if (REVIEW_ID.test(id) && !known.has(id)) await add('orphan', `files of deleted review ${id}`, filesOf(id));
  }

  for (const name of await names(join(dataDir, 'repos'))) {
    const id = /^([a-f0-9]{20})\.json$/.exec(name)?.[1];
    if (!id) continue;
    const file = join(dataDir, 'repos', name);
    try {
      const { comments } = decodeReview(await readFile(file, 'utf8'));
      if (comments.some(comment => comment.status !== 'resolved')) continue;
    } catch {
      continue;
    }
    const about = join(dataDir, 'repos', `${id}.about.json`);
    await add('classic-review', `classic review ${id}`, [file, about, join(dataDir, 'review-snapshots', id)]);
  }
  return found;
}

export async function deleteLeftovers(leftovers: Leftover[]): Promise<void> {
  for (const { paths } of leftovers) {
    for (const path of paths) await rm(path, { recursive: true, force: true });
  }
}
