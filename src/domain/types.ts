export type Mode = 'uncommitted' | 'branch';
/** The range a review compares: uncommitted changes (against HEAD or a stack layer's `head`), or `head` (HEAD when absent) against `base`. */
export type CompareTarget = { mode: Mode; base?: string; head?: string };
export type Line = { kind: 'context' | 'add' | 'del'; oldNo?: number; newNo?: number; text: string };
export type Hunk = { header: string; lines: Line[] };
export type FileDiff = {
  path: string;
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'binary';
  added: number;
  removed: number;
  hunks: Hunk[];
  collapsedByDefault: boolean;
  hash: string;
};
export type Anchor = {
  path: string;
  side: 'old' | 'new';
  startLine: number;
  endLine: number;
  code: string[];
};
export type CommentStatus = 'open' | 'sent' | 'answered' | 'resolved';
export type Comment = {
  id: string;
  scope: 'line' | 'file' | 'overall';
  anchor?: Anchor;
  path?: string;
  text: string;
  status: CommentStatus;
  outdated: boolean;
  createdAt: string;
  /** Set on a reply: the comment it continues, at the same location. */
  parentId?: string;
};
