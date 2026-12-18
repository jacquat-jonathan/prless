import type { Hunk, Line } from '../../../domain/types';

export type SplitRow = { left?: Line; right?: Line };

/** Lay a hunk out side by side: a run of removed lines is paired with the added run that follows it. */
export function pairLines(hunk: Hunk): SplitRow[] {
  const rows: SplitRow[] = [];
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === 'context') {
      rows.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++]);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      const row: SplitRow = {};
      if (dels[k]) row.left = dels[k];
      if (adds[k]) row.right = adds[k];
      rows.push(row);
    }
  }
  return rows;
}
