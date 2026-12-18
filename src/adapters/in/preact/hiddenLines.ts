import type { FileDiff, Line } from '../../../domain/types';

/** Lines of the file that no hunk shows, just before hunk `before` (or after the last one when it equals
 *  the number of hunks). The count is null after the last hunk: the end of the file is not known yet. */
export type Gap = { before: number; oldStart: number; newStart: number; count: number | null };

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
/** Git shows this many unchanged lines around a change; fewer after the last change means the file ends there. */
const CONTEXT = 3;

function trailingContext(lines: Line[]): number {
  let n = 0;
  for (let i = lines.length - 1; i >= 0 && lines[i].kind === 'context'; i--) n++;
  return n;
}

/** The hidden stretches of a changed file. Added, deleted and binary files show all there is. */
export function hunkGaps(file: FileDiff): Gap[] {
  if (file.status !== 'modified' && file.status !== 'renamed') return [];
  const gaps: Gap[] = [];
  let oldNext = 1;
  let newNext = 1;
  for (const [index, hunk] of file.hunks.entries()) {
    const m = HEADER.exec(hunk.header);
    if (!m) return [];
    const [oldFirst, oldCount, newFirst, newCount] = [m[1], m[2] ?? '1', m[3], m[4] ?? '1'].map(Number);
    // An empty range names the line before it.
    const oldStart = oldCount === 0 ? oldFirst + 1 : oldFirst;
    const newStart = newCount === 0 ? newFirst + 1 : newFirst;
    if (newStart > newNext) gaps.push({ before: index, oldStart: oldNext, newStart: newNext, count: newStart - newNext });
    oldNext = oldStart + oldCount;
    newNext = newStart + newCount;
  }
  const last = file.hunks.at(-1);
  if (last && trailingContext(last.lines) >= CONTEXT)
    gaps.push({ before: file.hunks.length, oldStart: oldNext, newStart: newNext, count: null });
  return gaps;
}

/** The hidden lines of a gap, numbered on both sides, from the file's current lines. */
export function gapLines(gap: Gap, lines: string[]): Line[] {
  const end = gap.count === null ? lines.length : gap.newStart - 1 + gap.count;
  return lines.slice(gap.newStart - 1, end).map((text, i) => ({ kind: 'context', oldNo: gap.oldStart + i, newNo: gap.newStart + i, text }));
}
