import type { CommentLabel, FileDiff } from '../domain/types';
import type { NewComment } from './review-model';
import { startDraft, type Draft } from './draft';
import type { Side } from './placement';
import type { Drafts, DraftStore, SessionStore, TextDraft } from './session-state';

type Dependencies = {
  store: SessionStore;
  drafts: DraftStore;
  /** The review whose drafts are on screen; empty before there is one. */
  currentKey: () => string;
  addComment: (comment: NewComment) => Promise<boolean>;
};

const none: Drafts = { line: null, lines: {}, text: {} };

/** The comments being written: one on lines per file, and one text per place (the whole change, a file, a reply, an edit). */
export function createDraftActions({ store, drafts, currentKey, addComment }: Dependencies) {
  const { get, publish } = store;
  const save = (line = get().draft, text = get().textDrafts) => {
    const key = currentKey();
    const { draft } = get();
    const lines = { ...drafts.get(key)?.lines };
    if (line) lines[line.path] = line;
    else if (draft) delete lines[draft.path];
    if (key) drafts.set(key, { line, lines, text });
    publish({ draft: line, textDrafts: text });
  };
  /** Forgets a text once it is saved as a comment, unless it was changed meanwhile. */
  const clearText = (context: string, key: string, expected: TextDraft | undefined) => {
    const saved = drafts.get(context);
    if (!saved || saved.text[key] !== expected) return;
    const text = { ...saved.text };
    delete text[key];
    drafts.set(context, { ...saved, text });
    if (context === currentKey()) publish({ textDrafts: text });
  };
  const clearLine = (context: string, draft: Draft) => {
    const saved = drafts.get(context);
    if (saved?.lines[draft.path] !== draft) return;
    const lines = { ...saved.lines };
    delete lines[draft.path];
    const line = saved.line === draft ? null : saved.line;
    drafts.set(context, { ...saved, line, lines });
    if (context === currentKey()) publish({ draft: line });
  };
  return {
    of: (key: string) => drafts.get(key) ?? none,
    /** Runs an action that saves the text under `key`, then forgets that text if it worked. */
    async consumeText(key: string, action: () => Promise<boolean>): Promise<boolean> {
      const draft = get().textDrafts[key];
      const context = currentKey();
      const ok = await action();
      if (ok) clearText(context, key, draft);
      return ok;
    },
    actions: {
      beginDraft: (file: FileDiff, side: Side, line: number, extend: boolean) => {
        const { draft } = get();
        const existing = draft?.path === file.path ? draft : (drafts.get(currentKey())?.lines[file.path] ?? null);
        if (extend && draft && draft.path !== file.path) {
          const next = startDraft(draft, file, side, line, true);
          next.text = existing?.text ?? '';
          save(next);
        } else {
          save(startDraft(existing, file, side, line, extend));
        }
      },
      setDraftText: (text: string) => {
        const { draft } = get();
        if (draft) save({ ...draft, text });
      },
      cancelDraft: () => save(null),
      submitDraft: async (text: string, label?: CommentLabel) => {
        const { draft } = get();
        const key = currentKey();
        if (!draft) return false;
        const ok = await addComment({
          scope: 'line',
          text,
          anchor: { path: draft.path, side: draft.side, startLine: draft.start, endLine: draft.end, code: draft.code },
          ...(label ? { label } : {}),
        });
        if (ok) clearLine(key, draft);
        return ok;
      },
      openTextDraft: (key: string) =>
        save(get().draft, { ...get().textDrafts, [key]: get().textDrafts[key] ?? { text: '' } }),
      setTextDraft: (key: string, text: string) => save(get().draft, { ...get().textDrafts, [key]: { text } }),
      cancelTextDraft: (key: string) => {
        const next = { ...get().textDrafts };
        delete next[key];
        save(get().draft, next);
      },
    },
  };
}
