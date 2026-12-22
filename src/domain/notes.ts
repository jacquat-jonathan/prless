import { reanchor } from './anchor';
import { AgentReviewError, MAX_TEXT_LENGTH, type ReviewSession } from './agent-review';
import type { Anchor, FileDiff } from './types';

/** Something the agent points out on its own changes before the reviewer reads them. */
export type AgentNote = { id: string; anchor: Anchor; text: string; createdAt: string; dismissed?: boolean; outdated?: boolean };
/** A note as the agent writes it: a line, or a range, that the review's diff shows. */
export type AgentNoteInput = { path: string; line: number; endLine?: number; side?: 'old' | 'new'; text: string };

/** A review with more notes than this would be noise. */
export const MAX_NOTES = 50;

/** Adds notes on lines the diff shows; one that is not on such lines refuses them all, naming it. */
export function addNotes(review: ReviewSession, inputs: AgentNoteInput[], files: FileDiff[], identity: () => { id: string; createdAt: string }) {
  if ((review.notes?.length ?? 0) + inputs.length > MAX_NOTES) {
    throw new AgentReviewError('invalid', `A review holds at most ${MAX_NOTES} notes`);
  }
  const added = inputs.map(({ path, line, endLine = line, side = 'new', text }): AgentNote => {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > MAX_TEXT_LENGTH) {
      throw new AgentReviewError('invalid', `A note needs text of at most ${MAX_TEXT_LENGTH} characters`);
    }
    const shown = new Map(files.filter((file) => file.path === path).flatMap((file) => file.hunks).flatMap((hunk) => hunk.lines)
      .map((shownLine) => [side === 'new' ? shownLine.newNo : shownLine.oldNo, shownLine.text]));
    const code: string[] = [];
    for (let no = line; no <= endLine; no++) {
      const found = shown.get(no);
      if (found === undefined) throw new AgentReviewError('invalid', `${path}:${no} (${side} side) is not in the diff of this review`);
      code.push(found);
    }
    if (!code.length) throw new AgentReviewError('invalid', 'endLine must not be before line');
    return { ...identity(), anchor: { path, side, startLine: line, endLine, code }, text: trimmed };
  });
  review.notes = [...review.notes ?? [], ...added];
  return added.length;
}

export function dismissNotes(review: ReviewSession, ids: string[]) {
  review.notes = review.notes?.map((note) => (ids.includes(note.id) ? { ...note, dismissed: true } : note));
}

/** The notes still to show, moved to where their code is now; one whose code is gone is outdated. */
export function currentNotes(notes: AgentNote[], files: FileDiff[]): AgentNote[] {
  return notes.filter((note) => !note.dismissed).map((note) => {
    const { anchor, outdated } = reanchor({ id: note.id, scope: 'line', anchor: note.anchor, text: '', status: 'open', outdated: false, createdAt: note.createdAt }, files);
    return { ...note, anchor: anchor!, outdated };
  });
}
