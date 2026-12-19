import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { AgentReply } from '../../../domain/agent-review';
import type { CommentStatusAction } from '../../../domain/comment';
import type { Comment, FileDiff } from '../../../domain/types';
import type { Draft } from '../../../application/draft';
import type { Side } from '../../../application/placement';

export type { Draft };

export type ReviewCtx = {
  replies?: AgentReply[];
  comments: Comment[]; // already filtered by "show resolved"
  draft: Draft | null;
  beginDraft(file: FileDiff, side: Side, line: number, extend: boolean): void;
  setDraftText: (text: string) => void;
  cancelDraft: () => void;
  // Every server change resolves true when it worked, false when it failed (the error is shown in the banner).
  submitDraft(text: string): Promise<boolean>;
  textDrafts: Record<string, { text: string }>;
  openTextDraft(key: string): void;
  setTextDraft(key: string, text: string): void;
  cancelTextDraft(key: string): void;
  addFileComment(path: string, text: string): Promise<boolean>;
  editComment(id: string, text: string): Promise<boolean>;
  replyTo(parent: Comment, text: string): Promise<boolean>;
  deleteComment(id: string): Promise<boolean>;
  changeStatus(ids: string[], action: CommentStatusAction): Promise<boolean>;
  /** Reads a file's lines to show hidden context; absent where the review cannot (agent snapshots). */
  loadLines?: ((path: string) => Promise<string[] | null>) | null;
  /** Nothing can be commented on: no "+" buttons, clickable line numbers or file comment button. */
  readOnly?: boolean;
  /** Leaves a read-only view for the same file in all changes, where it can be commented on. */
  openInFull?: (path: string) => void;
};

export const ReviewContext = createContext<ReviewCtx>(null as unknown as ReviewCtx);
export const useReview = () => useContext(ReviewContext);
