import type { Comment, FileDiff, Hunk, Line } from '../../../domain/types';

const squeezed = (line: Line) => line.text.replace(/\s+/g, '');
/** Above this product of removed and added lines a run is compared line by line, in order, to stay fast. */
const MAX_ALIGN = 40_000;

/** The pairs of a removed and an added line that differ in whitespace only, in order. Blank lines never pair. */
function samePairs(dels: Line[], adds: Line[]): Map<Line, Line> {
  const pairs = new Map<Line, Line>();
  const a = dels.map(squeezed);
  const b = adds.map(squeezed);
  if (a.length * b.length > MAX_ALIGN) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] && a[i] === b[i]) pairs.set(dels[i], adds[i]);
    return pairs;
  }
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i][j] = a[i] && a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] && a[i] === b[j]) pairs.set(dels[i++], adds[j++]);
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

function quietHunk(hunk: Hunk): Hunk {
  const lines: Line[] = [];
  for (let i = 0; i < hunk.lines.length;) {
    if (hunk.lines[i].kind === 'context') {
      lines.push(hunk.lines[i++]);
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (hunk.lines[i]?.kind === 'del') dels.push(hunk.lines[i++]);
    while (hunk.lines[i]?.kind === 'add') adds.push(hunk.lines[i++]);
    const pairs = samePairs(dels, adds);
    let next = 0;
    for (const del of dels) {
      const add = pairs.get(del);
      if (!add) {
        lines.push(del);
        continue;
      }
      while (adds[next] !== add) lines.push(adds[next++]);
      next++;
      lines.push({ kind: 'context', oldNo: del.oldNo, newNo: add.newNo, text: add.text });
    }
    lines.push(...adds.slice(next));
  }
  return { ...hunk, lines };
}

/** The files with lines that changed in whitespace only shown as unchanged, and hunks of nothing else left out unless
 *  a comment is on them. Only the display changes: hashes, and so viewed marks, stay those of the real diff. */
export function ignoreWhitespace(files: FileDiff[], comments: Comment[]): FileDiff[] {
  return files.map((file) => {
    if (file.status !== 'modified' && file.status !== 'renamed') return file;
    const anchors = comments.flatMap(({ anchor }) => (anchor?.path === file.path ? [anchor] : []));
    const hunks = file.hunks.map(quietHunk).filter(({ lines }) => lines.some((line) =>
      line.kind !== 'context' || anchors.some(({ side, endLine }) => (side === 'new' ? line.newNo : line.oldNo) === endLine)));
    const count = (kind: Line['kind']) => hunks.reduce((sum, hunk) => sum + hunk.lines.filter((line) => line.kind === kind).length, 0);
    return { ...file, hunks, added: count('add'), removed: count('del') };
  });
}
