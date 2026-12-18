import { describe, expect, it } from 'vitest';
import { getRawDiff, listBranches, readFileAtRef, ReviewerError } from '../src/adapters/out/git/git';
import { storeKey } from '../src/adapters/out/filesystem/store';
import { buildPrompt } from '../src/domain/prompt';
import { makeTmpRepo } from './helpers/tmpRepo';

describe('stacked PR support', () => {
  it('detects a 3-layer stack from tip or middle branch, diffs any layer, and reads files at ref', async () => {
    const repo = await makeTmpRepo({ 'base.txt': 'v0\n' });

    await repo.git('checkout', '-b', 'feat/1-types');
    await repo.write('types.ts', 'export type Id = string;\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'types');

    await repo.git('checkout', '-b', 'feat/2-api');
    await repo.write('api.ts', 'export const api = 1;\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'api');

    await repo.git('checkout', '-b', 'feat/3-ui');
    await repo.write('ui.tsx', 'export const ui = 2;\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'ui');

    // Checked out on tip
    const fromTip = await listBranches(repo.dir);
    expect(fromTip.stack).toEqual([
      { name: 'feat/1-types', base: 'main', commits: 1, current: false },
      { name: 'feat/2-api', base: 'feat/1-types', commits: 1, current: false },
      { name: 'feat/3-ui', base: 'feat/2-api', commits: 1, current: true },
    ]);

    // Diff a lower layer without checking it out
    const layerDiff = await getRawDiff(repo.dir, 'branch', 'feat/1-types', 'feat/2-api');
    expect(layerDiff).toContain('api.ts');
    expect(layerDiff).not.toContain('ui.tsx');

    // Read file at ref (and reject traversal / missing)
    expect(await readFileAtRef(repo.dir, 'api.ts', 'feat/2-api')).toEqual(['export const api = 1;']);
    await expect(readFileAtRef(repo.dir, '../secret', 'feat/2-api')).rejects.toThrow(ReviewerError);
    await expect(readFileAtRef(repo.dir, 'ui.tsx', 'feat/1-types')).rejects.toThrow(ReviewerError);

    // Checked out on middle layer
    await repo.git('checkout', 'feat/2-api');
    const fromMiddle = await listBranches(repo.dir);
    expect(fromMiddle.stack).toEqual([
      { name: 'feat/1-types', base: 'main', commits: 1, current: false },
      { name: 'feat/2-api', base: 'feat/1-types', commits: 1, current: true },
      { name: 'feat/3-ui', base: 'feat/2-api', commits: 1, current: false },
    ]);
  });

  it('leaves out branches merged in from the side and counts branches on one commit once', async () => {
    const repo = await makeTmpRepo({ 'base.txt': 'v0\n' });
    await repo.git('checkout', '-b', 'feat/1');
    await repo.write('one.ts', '1\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'one');
    await repo.git('branch', 'feat/1-alias');
    await repo.git('checkout', '-b', 'side', 'main');
    await repo.write('side.ts', 's\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'side');
    await repo.git('checkout', '-b', 'feat/2', 'feat/1');
    await repo.git('merge', '--no-ff', '-m', 'merge side', 'side');
    await repo.write('two.ts', '2\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'two');

    const { stack } = await listBranches(repo.dir);
    expect(stack?.map((l) => l.name)).toEqual(['feat/1', 'feat/2']);
  });

  it('compares uncommitted changes with a stack layer commit, including untracked files', async () => {
    const repo = await makeTmpRepo({ 'base.txt': 'v0\n' });
    await repo.git('checkout', '-b', 'feat/1-types');
    await repo.write('types.ts', 'export type Id = string;\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'types');
    await repo.git('checkout', '-b', 'feat/2-api');
    await repo.write('api.ts', 'export const api = 1;\n');
    await repo.git('add', '.');
    await repo.git('commit', '-m', 'api');

    // Uncommitted edit to a file and a new untracked file, on top of the tip layer
    await repo.write('api.ts', 'export const api = 2;\n');
    await repo.write('scratch.ts', 'export const scratch = 1;\n');

    const toTip = await getRawDiff(repo.dir, 'uncommitted', undefined, 'feat/2-api');
    expect(toTip).toContain('api.ts');
    expect(toTip).toContain('scratch.ts');
    expect(toTip).not.toContain('types.ts');

    // Against the lower layer, the later layer's commit appears too
    const toLower = await getRawDiff(repo.dir, 'uncommitted', undefined, 'feat/1-types');
    expect(toLower).toContain('api.ts');
    expect(toLower).toContain('scratch.ts');

    await expect(getRawDiff(repo.dir, 'uncommitted', undefined, 'no-such-layer')).rejects.toThrow(ReviewerError);
  });

  it('isolates storage keys per layer and includes layer context in prompts', () => {
    expect(storeKey({ mode: 'branch', branch: 'feat/3-ui', base: 'feat/1-types', head: 'feat/2-api' }))
      .toBe('range:feat/1-types:feat/2-api');
    // The same layer keeps its review whichever branch is checked out.
    expect(storeKey({ mode: 'branch', branch: 'feat/1-types', base: 'feat/1-types', head: 'feat/2-api' }))
      .toBe('range:feat/1-types:feat/2-api');
    expect(storeKey({ mode: 'branch', branch: 'feat/3-ui', base: 'main' }))
      .toBe('branch:feat/3-ui:main');

    const prompt = buildPrompt(
      { repoName: 'demo', mode: 'branch', base: 'feat/1-types', head: 'feat/2-api', branch: 'feat/3-ui' },
      [{ id: '1', scope: 'overall', text: 'Check error handling', status: 'open', outdated: false, createdAt: '2026-01-01' }],
    );
    expect(prompt).toContain('stack layer feat/2-api (base: feat/1-types)');

    const uncommittedPrompt = buildPrompt(
      { repoName: 'demo', mode: 'uncommitted', head: 'feat/2-api' },
      [{ id: '1', scope: 'overall', text: 'Check error handling', status: 'open', outdated: false, createdAt: '2026-01-01' }],
    );
    expect(uncommittedPrompt).toContain('working tree against stack layer feat/2-api (its uncommitted changes and every commit since that layer)');

    // Against a layer, the working tree review is kept apart from the one against HEAD.
    expect(storeKey({ mode: 'uncommitted', head: 'feat/2-api' })).toBe('uncommitted:feat/2-api');
    expect(storeKey({ mode: 'uncommitted' })).toBe('uncommitted');
  });
});
