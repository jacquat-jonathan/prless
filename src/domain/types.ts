export type Mode = 'uncommitted' | 'branch';
/** The range a review compares: uncommitted changes (against HEAD or a stack layer's `head`), or `head` (HEAD when absent) against `base`. */
export type CompareTarget = { mode: Mode; base?: string; head?: string };
/** What the agent did about a thread; a reply without one is a plain answer. */
export type ReplyOutcome = 'fixed' | 'wont-fix' | 'question';
export const REPLY_OUTCOMES: readonly ReplyOutcome[] = ['fixed', 'wont-fix', 'question'];
/** How the reviewer closed a review: approved, approved with a request to commit, or closed without approving. */
export type Verdict = 'approved' | 'approved-commit' | 'dismissed';
export const VERDICTS: readonly Verdict[] = ['approved', 'approved-commit', 'dismissed'];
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
/** How much a comment matters, when the reviewer says so. */
export type CommentLabel = 'blocking' | 'nit' | 'question';
export const COMMENT_LABELS: readonly CommentLabel[] = ['blocking', 'nit', 'question'];
export type CheckStatus = 'passed' | 'failed' | 'skipped';
export const CHECK_STATUSES: readonly CheckStatus[] = ['passed', 'failed', 'skipped'];
/** A check the agent ran in a round, such as the tests or the linter. */
export type Check = { name: string; status: CheckStatus; detail?: string };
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
  label?: CommentLabel;
};
