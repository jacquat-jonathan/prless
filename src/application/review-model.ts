import type { Comment, CompareTarget, FileDiff } from '../domain/types';

/** `missing`: nothing is at its path any more. */
export type RepoInfo = { id: string; path: string; name: string; missing?: boolean };
export type Query = CompareTarget;
export type DiffResponse = { files: FileDiff[]; comments: Comment[]; viewed: Record<string, string>; branch: string };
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
