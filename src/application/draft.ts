import type { FileDiff } from '../domain/types';
import { codeFor, type Side } from './placement';

/** A comment being written on a line or line range. It keeps the code the reviewer saw, and the typed
 *  text, so a live refresh that moves lines around cannot change or wipe either. */
export type Draft = {
  path: string; side: Side; start: number; end: number; code: string[]; text: string;
  /** Why a shift-click could not extend the range (shown in the comment box). */
  notice?: string;
};

/** Begin or move the open draft. Typed text is never dropped: clicking another line moves the draft there
 *  with its text. Shift-click extends the range only on the same file and side, and only when the extended
 *  range has no gap between hunks; otherwise it falls back to a single-line draft on the clicked line and
 *  says why in `notice`. */
export function startDraft(prev: Draft | null, file: FileDiff, side: Side, line: number, extend: boolean): Draft {
  const text = prev?.text ?? '';
  let why: string | undefined;
  if (extend && prev) {
    // A range lives on one side of the diff. Context lines exist on both sides, so a draft made only of
    // such lines can move to the clicked line's side (e.g. from a context line down into a deleted line).
    const base = prev.path === file.path && prev.side !== side ? switchSide(prev, file, side) : prev;
    if (base.path !== file.path) why = "Can't extend a range into another file";
    else if (base.side !== side) why = `Can't extend a range between the ${base.side} and the ${side} side`;
    else {
      const start = Math.min(base.start, line);
      const end = Math.max(base.end, line);
      const code = codeFor(file, side, start, end);
      if (code.length === end - start + 1) return { path: base.path, side, start, end, code, text };
      why = "Can't extend a range across a gap between changes";
    }
  }
  const draft: Draft = { path: file.path, side, start: line, end: line, code: codeFor(file, side, line, line), text };
  if (why) draft.notice = `${why}. Started a new comment on line ${line}.`;
  return draft;
}

/** The same lines numbered on the other side, or the draft unchanged when some line exists on one side only. */
function switchSide(d: Draft, file: FileDiff, to: Side): Draft {
  const nums: number[] = [];
  for (const h of file.hunks)
    for (const l of h.lines) {
      const from = d.side === 'new' ? l.newNo : l.oldNo;
      const target = to === 'new' ? l.newNo : l.oldNo;
      if (from === undefined || from < d.start || from > d.end) continue;
      if (target === undefined) return d;
      nums.push(target);
    }
  if (nums.length === 0) return d;
  const start = Math.min(...nums);
  const end = Math.max(...nums);
  const code = codeFor(file, to, start, end);
  return code.length === end - start + 1 && nums.length === code.length ? { ...d, side: to, start, end, code } : d;
}

export function inDraftRange(d: Draft | null, path: string, side: Side, no: number): boolean {
  return !!d && d.path === path && d.side === side && no >= d.start && no <= d.end;
}

export function describeDraft(d: Draft): string {
  const where = d.start === d.end ? `Line ${d.start}` : `Lines ${d.start}–${d.end}`;
  return `${where} (${d.side})`;
}
