import type { CommentStatusAction } from '../domain/comment';
import type { Comment, CommentLabel } from '../domain/types';
import type { Branches, ChangesSince, Commit, DiffResponse, FileImage, NewComment, Query, RepoInfo } from './review-model';

/** A review the page started for an agent: the page's reviewer token and the one-time invitation to hand the agent. */
export type AgentInvitation = { reviewId: string; repoId: string; reviewerToken: string; invitation: string };

export type SessionClient = {
  repos(): Promise<RepoInfo[]>;
  addRepo(path: string): Promise<{ id: string }>;
  pickRepo?(): Promise<{ path: string | null }>;
  branches(id: string): Promise<Branches>;
  diff(id: string, query: Query): Promise<DiffResponse>;
  /** The lines of a working-tree file, or at a specific Git ref when reviewing a stack layer. */
  fileLines?(id: string, path: string, ref?: string): Promise<{ lines: string[] }>;
  addComment(id: string, query: Query, comment: NewComment): Promise<Comment>;
  editComment(id: string, query: Query, commentId: string, text: string, label?: CommentLabel | null): Promise<Comment | null>;
  deleteComment(id: string, query: Query, commentId: string): Promise<{ ok: true }>;
  changeCommentStatus(id: string, query: Query, ids: string[], action: CommentStatusAction): Promise<{ ok: true }>;
  setViewed(id: string, query: Query, path: string, hash: string | null): Promise<{ ok: true }>;
  /** The commits a review can be narrowed to, newest first. */
  commits?(id: string, query: Query): Promise<Commit[]>;
  image?(id: string, query: Query, path: string, side: 'old' | 'new'): Promise<FileImage | null>;
  /** Remembers what a review shows now; `changesSince` then says what changed after that. */
  markLookedAt?(id: string, query: Query): Promise<{ at: string }>;
  changesSince?(id: string, query: Query): Promise<ChangesSince | null>;
  subscribe(id: string, onChange: () => void): () => void;
  /** Starts an agent review of what the page shows, for an agent to join with the invitation. */
  inviteAgent?(id: string, query: Query): Promise<AgentInvitation>;
};
