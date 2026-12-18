import type { Comment, FileDiff } from './types';

type Row = { no: number; text: string };

function rowsFor(file: FileDiff, side: 'old' | 'new'): Row[] {
  const rows: Row[] = [];
  for (const h of file.hunks)
    for (const l of h.lines) {
      const no = side === 'new' ? l.newNo : l.oldNo;
      if (no !== undefined) rows.push({ no, text: l.text });
    }
  return rows;
}

/** Find where the anchor's code now sits; mark the comment outdated when it cannot be found. */
export function reanchor(comment: Comment, files: FileDiff[]): Comment {
  if (comment.scope === 'overall') return comment;
  if (comment.scope === 'file') {
    return { ...comment, outdated: !files.some((f) => f.path === comment.path) };
  }
  const anchor = comment.anchor;
  if (!anchor) return comment;
  const file = files.find((f) => f.path === anchor.path);
  if (!file) return { ...comment, outdated: true };

  const rows = rowsFor(file, anchor.side);
  const n = anchor.code.length;
  let best = -1;
  for (let i = 0; i + n <= rows.length; i++) {
    let ok = true;
    for (let j = 0; j < n && ok; j++) {
      ok = rows[i + j].text === anchor.code[j] && rows[i + j].no === rows[i].no + j;
    }
    if (ok && (best < 0 || Math.abs(rows[i].no - anchor.startLine) < Math.abs(rows[best].no - anchor.startLine))) best = i;
  }
  if (best < 0) return { ...comment, outdated: true };
  const startLine = rows[best].no;
  return { ...comment, outdated: false, anchor: { ...anchor, startLine, endLine: startLine + n - 1 } };
}
