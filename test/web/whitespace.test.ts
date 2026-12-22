import { expect, it } from 'vitest';
import { ignoreWhitespace } from '../../src/adapters/in/preact/whitespace';
import type { Comment, FileDiff, Line } from '../../src/domain/types';

/** A hunk from lines written as `-old`, `+new` and ` same`. */
function hunk(...rows: string[]) {
  let oldNo = 1;
  let newNo = 1;
  const lines = rows.map((row): Line => {
    const text = row.slice(1);
    if (row[0] === '-') return { kind: 'del', oldNo: oldNo++, text };
    if (row[0] === '+') return { kind: 'add', newNo: newNo++, text };
    return { kind: 'context', oldNo: oldNo++, newNo: newNo++, text };
  });
  return { header: '@@', lines };
}
const file = (patch: Partial<FileDiff> = {}, ...hunks: FileDiff['hunks']): FileDiff =>
  ({ path: 'a.ts', status: 'modified', added: 9, removed: 9, collapsedByDefault: false, hash: 'h', hunks, ...patch });
const rows = ([shown]: FileDiff[]) => shown.hunks.flatMap(({ lines }) => lines.map((line) => `${{ add: '+', del: '-', context: ' ' }[line.kind]}${line.text}`));

it('shows re-indented lines as unchanged and keeps the real changes around them', () => {
  const shown = ignoreWhitespace([file({}, hunk(' if', '-run();', '-old();', '+  run();', '+extra();', '+new();', ' end'))], []);
  expect(rows(shown)).toEqual([' if', '   run();', '-old();', '+extra();', '+new();', ' end']);
  expect(shown[0]).toMatchObject({ added: 2, removed: 1, hash: 'h' });
  expect(shown[0].hunks[0].lines[1]).toEqual({ kind: 'context', oldNo: 2, newNo: 2, text: '  run();' });
  expect(rows(ignoreWhitespace([file({}, hunk('-a', '-b', '+x', '+ b'))], []))).toEqual(['-a', '+x', '  b']);
});

it('leaves out hunks of nothing but whitespace, unless a comment is on them', () => {
  const quiet = hunk('-a b', '+a  b');
  const files = [file({}, quiet, hunk('-x', '+y'))];
  expect(ignoreWhitespace(files, [])[0].hunks).toHaveLength(1);
  const at = (path: string, side: 'old' | 'new') => ({ anchor: { path, side, startLine: 1, endLine: 1, code: [''] } }) as Comment;
  expect(ignoreWhitespace([file({}, quiet)], [at('a.ts', 'new')])[0].hunks).toHaveLength(1);
  expect(ignoreWhitespace([file({}, quiet)], [at('a.ts', 'old')])[0].hunks).toHaveLength(1);
  expect(ignoreWhitespace([file({}, quiet)], [at('b.ts', 'old'), {} as Comment])[0].hunks).toHaveLength(0);
});

it('never pairs blank lines, and leaves added and deleted files alone', () => {
  expect(rows(ignoreWhitespace([file({}, hunk('-', '+  '))], []))).toEqual(['-', '+  ']);
  const added = file({ status: 'added' }, hunk('+a'));
  expect(ignoreWhitespace([added], [])[0]).toBe(added);
});

it('compares very long runs line by line', () => {
  const long = Array.from({ length: 201 }, (_, i) => `v${i}`);
  const shown = ignoreWhitespace([file({}, hunk(...long.map((line) => `-${line}`), ...long.map((line, i) => (i === 7 ? '+other' : `+ ${line}`))))], []);
  expect(shown[0]).toMatchObject({ added: 1, removed: 1 });
});
