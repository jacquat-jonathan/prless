import { describe, expect, it } from 'vitest';
import { buildFileTree, collectFolderPaths } from '../../src/adapters/in/preact/fileTree';
import type { FileDiff } from '../../src/domain/types';

const f = (path: string): FileDiff => ({
  path, hash: 'h', status: 'modified', added: 1, removed: 0, hunks: [], collapsedByDefault: false,
});

describe('buildFileTree', () => {
  it('compacts single-child folder chains and aggregates viewed/comment counts', () => {
    const items = [
      { f: f('src/adapters/in/preact/App.tsx'), i: 0, isViewed: true },
      { f: f('src/adapters/in/preact/theme.css'), i: 1, isViewed: false },
      { f: f('README.md'), i: 2, isViewed: true },
    ];
    const tree = buildFileTree(items, { 'src/adapters/in/preact/App.tsx': 2 });
    expect(tree).toHaveLength(2);
    const folder = tree[0];
    expect(folder.kind).toBe('folder');
    if (folder.kind === 'folder') {
      expect(folder.name).toBe('src/adapters/in/preact');
      expect(folder.path).toBe('src/adapters/in/preact');
      expect(folder.fileCount).toBe(2);
      expect(folder.viewedCount).toBe(1);
      expect(folder.commentCount).toBe(2);
      expect(folder.children.map((c) => c.name)).toEqual(['App.tsx', 'theme.css']);
    }
    expect(tree[1]).toMatchObject({ kind: 'file', name: 'README.md' });
  });

  it('keeps sibling folders separate and collects nested folder paths', () => {
    const items = [
      { f: f('src/domain/a.ts'), i: 0, isViewed: false },
      { f: f('src/app/b.ts'), i: 1, isViewed: true },
    ];
    const tree = buildFileTree(items);
    expect(collectFolderPaths(tree)).toEqual(['src', 'src/domain', 'src/app']);
  });
});

describe('tree order', () => {
  it('lists files and folders in the order of the diff, and keeps a lone top folder', () => {
    const tree = buildFileTree([
      { f: f('README.md'), i: 0, isViewed: false },
      { f: f('src/a.ts'), i: 1, isViewed: false },
      { f: f('vite.config.ts'), i: 2, isViewed: false },
    ]);
    expect(tree.map((n) => n.name)).toEqual(['README.md', 'src', 'vite.config.ts']);
    const lone = buildFileTree([{ f: f('src/a/b.ts'), i: 0, isViewed: false }]);
    expect(lone).toMatchObject([{ kind: 'folder', name: 'src/a', children: [{ kind: 'file', name: 'b.ts' }] }]);
  });
});
