import { describe, expect, it } from 'vitest';
import { changedRanges, markRanges, wordHighlights } from '../../src/adapters/in/preact/wordDiff';
import type { Hunk } from '../../src/domain/types';

const pick = (s: string, ranges: [number, number][]) => ranges.map(([a, b]) => s.slice(a, b));

describe('changedRanges', () => {
  it('finds the words that differ between two versions of a line', () => {
    const a = 'export function join(items: string[], sep = 0): string {';
    const b = 'export function join(items: string[], separator = 1): string {';
    const r = changedRanges(a, b)!;
    expect(pick(a, r.old)).toEqual(['sep', '0']);
    expect(pick(b, r.new)).toEqual(['separator', '1']);
  });

  it('marks an added word and leaves the old line untouched', () => {
    const r = changedRanges('const x = 1;', 'const x = 1 + y;')!;
    expect(r.old).toEqual([]);
    expect(pick('const x = 1 + y;', r.new)).toEqual([' + y']);
  });

  it('joins neighbouring changed tokens into one range', () => {
    const r = changedRanges('call(a)', 'call(a, b)')!;
    expect(pick('call(a, b)', r.new)).toEqual([', b']);
  });

  it('gives up when the lines are mostly different, where word marks would only add noise', () => {
    expect(changedRanges('return users.length;', 'throw new Error("no users");')).toBeNull();
  });

  it('gives up on very long lines rather than spending time on them', () => {
    const long = Array.from({ length: 400 }, (_, i) => `w${i}`).join(' ');
    expect(changedRanges(long, long + ' x')).toBeNull();
  });

  it('finds nothing for identical lines', () => {
    expect(changedRanges('same', 'same')).toEqual({ old: [], new: [] });
  });
});

describe('markRanges', () => {
  it('wraps the ranges in marks, closing them around the highlighter\'s tags', () => {
    const html = '<span class="hljs-keyword">const</span> x = <span class="hljs-string">&quot;a&quot;</span>;';
    // text: const x = "a";  → mark "x = "a"" (6..13)
    expect(markRanges(html, [[6, 13]])).toBe(
      '<span class="hljs-keyword">const</span> <mark class="wd">x = </mark><span class="hljs-string"><mark class="wd">&quot;a&quot;</mark></span>;',
    );
  });

  it('counts an HTML entity as the one character it stands for', () => {
    expect(markRanges('a &lt; b', [[2, 3]])).toBe('a <mark class="wd">&lt;</mark> b');
  });

  it('closes a mark that reaches the end of the line and leaves html alone without ranges', () => {
    expect(markRanges('abc', [[1, 3]])).toBe('a<mark class="wd">bc</mark>');
    expect(markRanges('<b>x</b>', [])).toBe('<b>x</b>');
  });

  it('handles several ranges in one line', () => {
    expect(markRanges('a b c', [[0, 1], [4, 5]])).toBe('<mark class="wd">a</mark> b <mark class="wd">c</mark>');
  });
});

describe('wordHighlights', () => {
  it('pairs each removed line with the added line in the same position of its run', () => {
    const hunk: Hunk = {
      header: '@@',
      lines: [
        { kind: 'context', oldNo: 1, newNo: 1, text: 'keep' },
        { kind: 'del', oldNo: 2, text: 'let a = 1;' },
        { kind: 'del', oldNo: 3, text: 'let b = 2;\r' },
        { kind: 'add', newNo: 2, text: 'let a = 10;' },
        { kind: 'add', newNo: 3, text: 'let b = 20;\r' },
        { kind: 'add', newNo: 4, text: 'let c = 3;' },
      ],
    };
    const marks = wordHighlights(hunk);
    expect(pick('let a = 1;', marks.get(hunk.lines[1])!)).toEqual(['1']);
    expect(pick('let a = 10;', marks.get(hunk.lines[3])!)).toEqual(['10']);
    expect(pick('let b = 20;', marks.get(hunk.lines[4])!)).toEqual(['20']);
    expect(marks.has(hunk.lines[0])).toBe(false);
    expect(marks.has(hunk.lines[5])).toBe(false); // no removed partner
  });

  it('aligns shifted lines when new lines are inserted at the top of a block', () => {
    const hunk: Hunk = {
      header: '@@',
      lines: [
        { kind: 'del', oldNo: 1, text: '  var x = Builder' },
        { kind: 'del', oldNo: 2, text: '    .mobile(true).origin(OLD_ORIGIN).build()' },
        { kind: 'del', oldNo: 3, text: '    .apply(req.getPlatform())' },
        { kind: 'del', oldNo: 4, text: '    .basketTag(req.getBasketTag())' },
        { kind: 'add', newNo: 1, text: '  return Mono.defer(() -> {' },
        { kind: 'add', newNo: 2, text: '    var origin = resolve();' },
        { kind: 'add', newNo: 3, text: '    var x = Builder' },
        { kind: 'add', newNo: 4, text: '      .mobile(true).origin(origin).build()' },
        { kind: 'add', newNo: 5, text: '      .apply(req.getPlatform())' },
        { kind: 'add', newNo: 6, text: '      .basketTag(req.getBasketTag())' },
      ],
    };
    const marks = wordHighlights(hunk);
    expect(marks.has(hunk.lines[4])).toBe(false);
    expect(marks.has(hunk.lines[5])).toBe(false);
    expect(pick(hunk.lines[1].text, marks.get(hunk.lines[1])!)).toEqual(['    ', 'OLD_ORIGIN']);
    expect(pick(hunk.lines[7].text, marks.get(hunk.lines[7])!)).toEqual(['      ', 'origin']);
    expect(pick(hunk.lines[3].text, marks.get(hunk.lines[3])!)).toEqual(['    ']);
  });
});
