import { describe, expect, it } from 'vitest';
import { fenced, suggestedLines, suggestionOf } from '../../src/domain/suggestion';

describe('suggestedLines', () => {
  it.each([
    ['one block', 'Please:\n```suggestion\na\n  b\n```\nThanks', ['a', '  b']],
    ['Windows line ends', '```suggestion\r\na\r\n```\r\n', ['a']],
    ['an empty block, which deletes', '```suggestion\n```', []],
    ['only the first block', '```suggestion\na\n```\n```suggestion\nb\n```', ['a']],
    ['a longer fence around a fence', '````suggestion\n```\ncode\n```\n````', ['```', 'code', '```']],
    ['a fence closed by a longer one', '```suggestion\na\n`````  ', ['a']],
    ['up to three spaces before', '   ```suggestion\na\n   ```', ['a']],
    ['no block', 'plain text', undefined],
    ['another language', '```ts\na\n```', undefined],
    ['a block that never ends', '```suggestion\na', undefined],
    ['an indented block', '    ```suggestion\na\n```', undefined],
    ['a word before the fence', 'x ```suggestion\na\n```', undefined],
  ])('reads %s', (_name, text, expected) => {
    expect(suggestedLines(text)).toEqual(expected);
  });
});

it('fences code with more backticks than it holds, and reads it back', () => {
  expect(fenced(['a'], 'ts')).toBe('```ts\na\n```');
  expect(fenced([])).toBe('```\n```');
  const code = ['a ```` b', '`'];
  expect(fenced(code, 'suggestion')).toBe('`````suggestion\na ```` b\n`\n`````');
  expect(suggestedLines(fenced(code, 'suggestion'))).toEqual(code);
});

it('gives the exact change only for lines that exist now', () => {
  const anchor = { path: 'a.ts', side: 'new' as const, startLine: 3, endLine: 4, code: ['x', 'y'] };
  const text = fenced(['z'], 'suggestion');
  expect(suggestionOf({ anchor, text })).toEqual({ path: 'a.ts', startLine: 3, endLine: 4, original: ['x', 'y'], replacement: ['z'] });
  expect(suggestionOf({ anchor: { ...anchor, side: 'old' }, text })).toBeUndefined();
  expect(suggestionOf({ anchor, text: 'no change' })).toBeUndefined();
  expect(suggestionOf({ text })).toBeUndefined();
});
