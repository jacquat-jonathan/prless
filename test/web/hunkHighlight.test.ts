import { expect, it } from 'vitest';
import { highlightHunk, langFor, splitHighlighted } from '../../src/adapters/in/preact/highlight';
import type { Hunk } from '../../src/domain/types';

it('colours every line of a comment that spans lines, on each side by itself', () => {
  const hunk: Hunk = { header: '@@', lines: [
    { kind: 'context', oldNo: 1, newNo: 1, text: '/* first' }, { kind: 'del', oldNo: 2, text: 'old */ const a = 1;\r' },
    { kind: 'add', newNo: 2, text: 'still <b>' }, { kind: 'add', newNo: 3, text: 'end */' },
  ] };
  const code = highlightHunk('a.ts', hunk);
  const [first, old, still, end] = hunk.lines.map((line) => code.get(line)!);
  for (const line of [first, still, end]) expect(line).toMatch(/^<span class="hljs-comment">.*<\/span>$/);
  expect(still).toContain('&lt;b&gt;');
  expect(old).toContain('hljs-keyword');
  expect(old).not.toContain('\r');
  expect(highlightHunk('a.ts', hunk)).toBe(code);
});

it('closes and opens nested spans at each line end', () => {
  expect(splitHighlighted('<span class="a">x<span class="b">y\nz</span>\n</span>w')).toEqual([
    '<span class="a">x<span class="b">y</span></span>', '<span class="a"><span class="b">z</span></span>', '<span class="a"></span>w',
  ]);
  expect(splitHighlighted('')).toEqual(['']);
});

it('knows more languages, also by file name', () => {
  for (const [path, language] of [
    ['a.c', 'c'], ['a.hpp', 'cpp'], ['A.cs', 'csharp'], ['x/a.rb', 'ruby'], ['a.php', 'php'], ['Makefile', 'makefile'], ['Gemfile', 'ruby'], ['a.proto', 'protobuf'], ['a.vue', 'xml'],
  ]) expect(langFor(path), path).toBe(language);
  expect(langFor('constructor')).toBeNull();
  expect(langFor('a.constructor')).toBeNull();
});
