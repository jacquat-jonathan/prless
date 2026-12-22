import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Checkpoints, ReviewKey } from '../../../application/review';
import { isRecord } from '../../../contracts/review-value';
import { writePrivateFile } from '../filesystem/agent-store';
import { storedReviewId } from '../filesystem/store';
import { parseDiff } from './parse';
import { diffSnapshots, snapshotTarget } from './snapshot';

type Saved = { tree: string; at: string };

/** Snapshots of what a classic review showed when the reviewer last marked it, one per review, in the data folder. */
export function createCheckpoints(dataDir: string): Checkpoints {
  const folder = (repo: string, key: ReviewKey) => join(dataDir, 'review-snapshots', storedReviewId(repo, key));
  async function read(repo: string, key: ReviewKey): Promise<Saved | null> {
    try {
      const value: unknown = JSON.parse(await readFile(join(folder(repo, key), 'checkpoint.json'), 'utf8'));
      return isRecord(value) && typeof value.tree === 'string' && typeof value.at === 'string' ? value as Saved : null;
    } catch {
      return null;
    }
  }
  return {
    markedAt: async (repo, key) => (await read(repo, key))?.at ?? null,
    async mark(repo, key, at) {
      const dir = folder(repo, key);
      const tree = await snapshotTarget(repo, dir, key);
      await writePrivateFile(join(dir, 'checkpoint.json'), { tree, at });
    },
    async since(repo, key) {
      const saved = await read(repo, key);
      if (!saved) return null;
      const dir = folder(repo, key);
      const now = await snapshotTarget(repo, dir, key);
      return { at: saved.at, files: parseDiff(await diffSnapshots(repo, dir, saved.tree, now)) };
    },
  };
}
