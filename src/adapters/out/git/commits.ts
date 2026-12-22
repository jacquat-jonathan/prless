import type { Commit, Query } from '../../../application/review-model';
import { run } from './git';

const MAX_COMMITS = 200;
/** Uncommitted changes have no commits of their own; the latest ones of the branch are listed instead. */
const RECENT_COMMITS = 30;

/** The commits a review can be narrowed to, newest first: those of the branch or layer above its base, or the latest. */
export async function listCommits(repo: string, { mode, base, head }: Query): Promise<Commit[]> {
  for (const ref of [base, head]) if (ref?.startsWith('-')) return [];
  const tip = (mode === 'branch' && head) || 'HEAD';
  const range = mode === 'branch' && base ? [`-${MAX_COMMITS}`, `${base}..${tip}`] : [`-${RECENT_COMMITS}`, tip];
  // Unborn, or a ref that is gone: nothing to list, and the diff itself says what is wrong.
  const { stdout } = await run(repo, ['log', '--no-show-signature', '--first-parent', '--format=%H%x00%P%x00%aI%x00%an%x00%s%x00', '-z', ...range, '--'], [0, 128]);
  const fields = stdout.split('\0');
  const commits: Commit[] = [];
  // Five fields per commit, then the empty one that -z adds between commits.
  for (let i = 0; i + 4 < fields.length; i += 6) {
    const [sha, parents, at, author, subject] = fields.slice(i, i + 5);
    commits.push({ sha, parent: parents.split(' ')[0] || null, at, author, subject });
  }
  return commits;
}
