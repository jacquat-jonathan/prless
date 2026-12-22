import type { AgentNote } from '../domain/notes';
import type { Comment, CompareTarget, FileDiff } from '../domain/types';

/** `missing`: nothing is at its path any more. */
export type RepoInfo = { id: string; path: string; name: string; missing?: boolean };
export type Query = CompareTarget;
/** `notes`: the agent's own remarks, in an agent review. `lookedAt`: when a classic review was last marked as looked at. */
export type DiffResponse = {
  files: FileDiff[]; comments: Comment[]; viewed: Record<string, string>; branch: string; notes?: AgentNote[]; lookedAt?: string | null;
};
/** What changed since a review was last marked as looked at. */
export type ChangesSince = { at: string; files: FileDiff[] };
/** A commit a review can be narrowed to; `parent` is its first parent, null for a root commit. */
export type Commit = { sha: string; parent: string | null; at: string; author: string; subject: string };
/** An image of one side of a file, in base64. */
export type FileImage = { type: string; data: string };
/** `agentNotes`: agents are asked to annotate their own changes when a review starts. */
export type Preferences = { agentNotes: boolean };
export const DEFAULT_PREFERENCES: Preferences = { agentNotes: false };
export type StackLayer = { name: string; base: string; commits: number; current: boolean };
export type Branches = { local: string[]; remote: string[]; defaultBase: string | null; stack?: StackLayer[] };

export type { CommentInput as NewComment } from '../domain/comment';

export interface RepositoryRegistry {
  list: () => RepoInfo[];
  get: (id: string) => RepoInfo | undefined;
  register: (path: string) => Promise<string>;
  /** Forgets a repository; its reviews stay stored. False when it is not known. */
  remove: (id: string) => boolean;
}
