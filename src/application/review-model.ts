import type { Comment, FileDiff, Mode } from '../domain/types';

export type RepoInfo = { id: string; path: string; name: string };
export type Query = { mode: Mode; base?: string; head?: string };
export type DiffResponse = { files: FileDiff[]; comments: Comment[]; viewed: Record<string, string>; branch: string };
export type StackLayer = { name: string; base: string; commits: number; current: boolean };
export type Branches = { local: string[]; remote: string[]; defaultBase: string | null; stack?: StackLayer[] };

export type { CommentInput as NewComment } from '../domain/comment';

export interface RepositoryRegistry {
  list: () => RepoInfo[];
  get: (id: string) => RepoInfo | undefined;
  register: (path: string) => Promise<string>;
}
