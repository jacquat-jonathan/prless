import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { cleanOptions, runClean } from '../src/adapters/in/cli/commands';
import { createAgentReviewStorage } from '../src/adapters/out/filesystem/agent-store';
import type { Closure } from '../src/domain/agent-review';

const OLD = new Date(Date.now() - 40 * 86_400_000);
const comment = (status: string) => ({ id: 'c', scope: 'overall', text: 'x', status, outdated: false, createdAt: '2026-01-01T00:00:00.000Z' });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-clean-'));
  const put = async (path: string, content = '{}', at = OLD) => {
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    await utimes(file, at, at);
    await utimes(dirname(file), at, at);
    return file;
  };
  const review = async (closure: Closure | null, at = OLD) => {
    const id = randomUUID();
    const revision = { id: randomUUID(), branch: 'main', patch: '', capturedAt: '2026-01-01T00:00:00.000Z', target: { mode: 'uncommitted' as const } };
    await createAgentReviewStorage(dir).save({
      id, repoId: 'repo', repoPath: '/repo', agentDigest: 'a'.repeat(64), reviewerDigests: ['b'.repeat(64)], closure,
      target: { mode: 'uncommitted' }, comments: [], versions: {}, viewed: {}, revisions: [revision], batches: [], replies: [],
    });
    const file = join(dir, 'agent-reviews', `${id}.json`);
    await utimes(file, at, at);
    return { id, files: [file, await put(`agent-bindings/${id}.json`, '{}', at), await put(`agent-snapshots/${id}/x`, 'abc', at)] };
  };
  const lines: string[] = [];
  const clean = (options = {}) => runClean(dir, options, (line) => lines.push(line));
  return { dir, put, review, lines, clean };
}
const closure: Closure = { by: 'agent', verdict: null, note: null, at: null };

it('lists finished old reviews, and deletes them only with --yes', async () => {
  const { put, review, lines, clean } = await setup();
  const closed = await review(closure);
  const recent = await review(closure, new Date());
  const open = await review(null);
  const orphan = await put(`agent-feedback/${randomUUID()}/x.json`);
  const resolved = await put(`repos/${'a'.repeat(20)}.json`, JSON.stringify({ version: 1, comments: [comment('resolved')], viewed: {} }));
  const kept = [
    await put(`repos/${'b'.repeat(20)}.json`, JSON.stringify({ version: 1, comments: [comment('sent')], viewed: {} })),
    await put(`repos/${'c'.repeat(20)}.json`, 'unreadable'),
    await put('agent-snapshots/not-a-review/x'), await put('registry.json', '[]'),
    ...open.files, ...recent.files,
  ];

  await clean();
  expect(lines).toHaveLength(4);
  expect(lines.at(-1)).toContain('3 finished reviews, 0.0 MB. Delete them with: prless clean --yes');
  expect([...closed.files, orphan, resolved, ...kept].filter((file) => !existsSync(file))).toEqual([]);

  await clean({ yes: true });
  expect(lines.at(-1)).toContain('Deleted 3 finished reviews');
  expect([...closed.files, orphan, resolved].filter(existsSync)).toEqual([]);
  expect(kept.filter((file) => !existsSync(file))).toEqual([]);

  await clean({ yes: true });
  expect(lines.at(-1)).toContain('Nothing to clean');
});

it('takes another age, and has nothing to do in an empty folder', async () => {
  const { review, lines, clean, dir } = await setup();
  await clean();
  await review(closure);
  await clean({ days: 60 });
  expect(lines).toEqual([expect.stringContaining('older than 30 days'), expect.stringContaining('older than 60 days')]);
  await clean({ days: 0 });
  expect(lines.at(-1)).toBe('1 finished review, 0.0 MB. Delete them with: prless clean --yes --days 0');
  expect(existsSync(dir)).toBe(true);
});

it('reads its options and refuses others, so a folder can still be named clean', () => {
  expect(cleanOptions([])).toEqual({});
  expect(cleanOptions(['--days', '7', '--yes'])).toEqual({ days: 7, yes: true });
  for (const bad of [['--days'], ['--days', '-1'], ['x']]) expect(cleanOptions(bad)).toBeNull();
});
