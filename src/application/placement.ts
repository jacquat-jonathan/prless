import type { Comment, FileDiff } from '../domain/types';

export type Side = 'old' | 'new';
export const lineKey = (side: Side, n: number) => `${side}:${n}`;

export type Placement = { byLine: Record<string, Comment[]>; fileComments: Comment[]; orphans: Comment[] };

/** Decide where each of a file's comments is shown: under its line, under the file header, or as an orphan. */
export function placeComments(file: FileDiff, comments: Comment[]): Placement {
  const keys = new Set<string>();
  for (const h of file.hunks)
    for (const l of h.lines) {
      if (l.oldNo !== undefined) keys.add(lineKey('old', l.oldNo));
      if (l.newNo !== undefined) keys.add(lineKey('new', l.newNo));
    }
  const byLine: Record<string, Comment[]> = {};
  const fileComments: Comment[] = [];
  const orphans: Comment[] = [];
  for (const c of comments) {
    if (c.scope === 'file' && c.path === file.path) fileComments.push(c);
    else if (c.scope === 'line' && c.anchor?.path === file.path) {
      const k = lineKey(c.anchor.side, c.anchor.endLine);
      if (keys.has(k)) (byLine[k] ??= []).push(c);
      else orphans.push(c);
    }
  }
  return { byLine, fileComments, orphans };
}

/** Big or generated files start collapsed, unless a comment sits on one of their lines (it would be hidden). */
export function startsOpen(file: FileDiff, placement: Placement): boolean {
  return !file.collapsedByDefault || Object.keys(placement.byLine).length > 0;
}

/** Comments without a location in the current diff. Overall comments stay in their own section. */
export function goneComments(files: FileDiff[], comments: Comment[]): Comment[] {
  const paths = new Set(files.map((f) => f.path));
  return comments.filter(
    (c) => (c.scope === 'file' && !paths.has(c.path!)) || (c.scope === 'line' && (!c.anchor || !paths.has(c.anchor.path))),
  );
}

/** The code of lines start..end on one side. Raw text, so CRLF anchors keep matching. */
export function codeFor(file: FileDiff, side: Side, start: number, end: number): string[] {
  const out: string[] = [];
  for (const h of file.hunks)
    for (const l of h.lines) {
      const n = side === 'new' ? l.newNo : l.oldNo;
      if (n !== undefined && n >= start && n <= end) out.push(l.text);
    }
  return out;
}
