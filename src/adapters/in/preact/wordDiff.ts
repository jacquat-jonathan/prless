import type { Hunk, Line } from '../../../domain/types';

/** A [start, end) span of characters in a line. */
export type Range = [number, number];

const TOKEN = /\w+|\s+|[^\w\s]/g;
/** Lines with more tokens than this, multiplied, are not compared (the comparison grows with the product). */
const MAX_WORK = 40_000;
/** Below this share of characters in common, the lines are rewritten rather than edited: mark nothing. */
const MIN_SIMILARITY = 0.5;
/** Above this del×add product, fall back to positional pairing to keep alignment fast. */
const MAX_ALIGN = 2_500;

function tokenize(text: string): { text: string; start: number }[] {
  return [...text.matchAll(TOKEN)].map((m) => ({ text: m[0], start: m.index }));
}

/** Join ranges that touch, so a run of changed tokens is one mark. */
function merge(ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const r of ranges) {
    const last = out.at(-1);
    if (last && last[1] === r[0]) last[1] = r[1];
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** The characters that differ between two versions of a line, by word. Null when the lines are too long
 *  or too different for word marks to help. */
export function changedRanges(a: string, b: string): { old: Range[]; new: Range[] } | null {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length * tb.length > MAX_WORK) return null;
  // Longest common subsequence of tokens, filled from the end so it can be read from the start.
  const lcs = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1));
  for (let i = ta.length - 1; i >= 0; i--)
    for (let j = tb.length - 1; j >= 0; j--)
      lcs[i][j] = ta[i].text === tb[j].text ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const oldRanges: Range[] = [];
  const newRanges: Range[] = [];
  let common = 0;
  let i = 0;
  let j = 0;
  const span = (t: { text: string; start: number }): Range => [t.start, t.start + t.text.length];
  while (i < ta.length || j < tb.length) {
    if (i < ta.length && j < tb.length && ta[i].text === tb[j].text) {
      common += ta[i].text.length;
      i++;
      j++;
    } else if (j < tb.length && (i === ta.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
      newRanges.push(span(tb[j++]));
    } else {
      oldRanges.push(span(ta[i++]));
    }
  }
  if (a.length + b.length > 0 && (2 * common) / (a.length + b.length) < MIN_SIMILARITY) return null;
  return { old: merge(oldRanges), new: merge(newRanges) };
}

/** Wrap the given character ranges of a highlighted line in <mark> elements. A mark never crosses one of the
 *  highlighter's tags: it closes before the tag and opens again after it. An entity counts as one character. */
export function markRanges(html: string, ranges: Range[]): string {
  if (!ranges.length) return html;
  let out = '';
  let pos = 0;
  let r = 0;
  let open = false;
  let i = 0;
  while (i < html.length) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i) + 1;
      if (open) out += '</mark>';
      open = false;
      out += html.slice(i, end);
      i = end;
      continue;
    }
    const end = html[i] === '&' ? html.indexOf(';', i) + 1 : i + 1;
    while (r < ranges.length && ranges[r][1] <= pos) r++;
    const marked = r < ranges.length && ranges[r][0] <= pos;
    if (marked !== open) out += marked ? '<mark class="wd">' : '</mark>';
    open = marked;
    out += html.slice(i, end);
    i = end;
    pos++;
  }
  return open ? `${out}</mark>` : out;
}

const clean = (l: Line) => l.text.replace(/\r$/, '');

/** Fast character-bigram Dice similarity on trimmed text, used to align shifted del/add runs. */
function lineSimilarity(a: string, b: string): number {
  const ta = a.trim();
  const tb = b.trim();
  if (!ta || !tb) return 0;
  if (ta === tb) return 1;
  if (ta.length < 2 || tb.length < 2) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < ta.length - 1; i++) {
    const bg = ta.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < tb.length - 1; i++) {
    const bg = tb.slice(i, i + 2);
    const n = counts.get(bg) ?? 0;
    if (n > 0) {
      shared++;
      counts.set(bg, n - 1);
    }
  }
  return (2 * shared) / (ta.length - 1 + tb.length - 1);
}

/** Order-preserving alignment of a removed run and an added run by line similarity. */
function alignRun(dels: Line[], adds: Line[]): [Line, Line][] {
  const m = dels.length;
  const n = adds.length;
  if (m === 0 || n === 0) return [];
  if (m * n > MAX_ALIGN) {
    const pairs: [Line, Line][] = [];
    for (let k = 0; k < Math.min(m, n); k++) pairs.push([dels[k], adds[k]]);
    return pairs;
  }
  const scores = Array.from({ length: m }, (_, i) =>
    Float64Array.from({ length: n }, (_, j) => {
      const s = lineSimilarity(clean(dels[i]), clean(adds[j]));
      return s >= MIN_SIMILARITY ? s : 0;
    }),
  );
  const dp = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const skip = Math.max(dp[i + 1][j], dp[i][j + 1]);
      dp[i][j] = scores[i][j] > 0 ? Math.max(skip, scores[i][j] + dp[i + 1][j + 1]) : skip;
    }
  }
  const pairs: [Line, Line][] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (scores[i][j] > 0 && dp[i][j] === scores[i][j] + dp[i + 1][j + 1]) {
      pairs.push([dels[i], adds[j]]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

export type InlineSegment = { kind: 'same' | 'del' | 'add'; text: string };
export type InlineRow =
  | { kind: 'line'; line: Line }
  | { kind: 'mod'; del: Line; add: Line; segments: InlineSegment[] };

/** Interleaved same/del/add segments for two versions of a line, or null when too long / too different. */
export function inlineSegments(a: string, b: string): InlineSegment[] | null {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length * tb.length > MAX_WORK) return null;
  const lcs = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1));
  for (let i = ta.length - 1; i >= 0; i--)
    for (let j = tb.length - 1; j >= 0; j--)
      lcs[i][j] = ta[i].text === tb[j].text ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: InlineSegment[] = [];
  const push = (kind: InlineSegment['kind'], text: string) => {
    const last = out.at(-1);
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let common = 0;
  let i = 0;
  let j = 0;
  while (i < ta.length || j < tb.length) {
    if (i < ta.length && j < tb.length && ta[i].text === tb[j].text) {
      common += ta[i].text.length;
      push('same', ta[i].text);
      i++;
      j++;
    } else if (i < ta.length && (j === tb.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      push('del', ta[i++].text);
    } else {
      push('add', tb[j++].text);
    }
  }
  if (a.length + b.length > 0 && (2 * common) / (a.length + b.length) < MIN_SIMILARITY) return null;
  return out;
}

/** Merge aligned del/add pairs in a hunk into single inline word-diff rows. */
export function inlineHunkRows(hunk: Hunk): InlineRow[] {
  const rows: InlineRow[] = [];
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'context') {
      rows.push({ kind: 'line', line: lines[i++] });
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
    const matched = new Map<Line, { add: Line; segments: InlineSegment[] }>();
    const usedAdds = new Set<Line>();
    for (const [del, add] of alignRun(dels, adds)) {
      const segments = inlineSegments(clean(del), clean(add));
      if (!segments) continue;
      matched.set(del, { add, segments });
      usedAdds.add(add);
    }
    let di = 0;
    let ai = 0;
    while (di < dels.length || ai < adds.length) {
      if (di < dels.length && !matched.has(dels[di])) {
        rows.push({ kind: 'line', line: dels[di++] });
      } else if (ai < adds.length && !usedAdds.has(adds[ai])) {
        rows.push({ kind: 'line', line: adds[ai++] });
      } else if (di < dels.length) {
        const del = dels[di++];
        const pair = matched.get(del)!;
        rows.push({ kind: 'mod', del, add: pair.add, segments: pair.segments });
        while (ai < adds.length && usedAdds.has(adds[ai]) && adds[ai] !== pair.add) ai++;
        if (adds[ai] === pair.add) ai++;
      } else {
        ai++;
      }
    }
  }
  return rows;
}

/** The changed words of each removed line and the added line it aligns with in its hunk run. */
export function wordHighlights(hunk: Hunk): Map<Line, Range[]> {
  const marks = new Map<Line, Range[]>();
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind === 'context') {
      i++;
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
    for (const [left, right] of alignRun(dels, adds)) {
      const ranges = changedRanges(clean(left), clean(right));
      if (!ranges) continue;
      marks.set(left, ranges.old);
      marks.set(right, ranges.new);
    }
  }
  return marks;
}
