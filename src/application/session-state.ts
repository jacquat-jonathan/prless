import type { AgentReview, Closure, Verdict } from '../domain/agent-review';
import type { FileDiff } from '../domain/types';
import type { AgentRoundChanges } from './agent-review';
import type { Draft } from './draft';
import type { AgentInvitation } from './review-client';
import type { Branches, DiffResponse, Query, RepoInfo } from './review-model';

export type AgentPort = {
  inspect(): Promise<AgentReview>;
  send(ids: string[]): Promise<{ batchId: string; revisionId: string }>;
  /** Closes the review with the reviewer's verdict and an optional note to the agent. */
  close(input: { verdict: Verdict; note?: string }): Promise<{ closed: true; closure: Closure }>;
  /** Changes the range the review compares; refused while a batch is out or once the review is closed. */
  setTarget(target: Query): Promise<{ target: Query }>;
  /** What the agent changed in one answered round. */
  round(batchId: string): Promise<AgentRoundChanges>;
  /** Hides notes of the agent for good. */
  dismissNotes(ids: string[]): Promise<unknown>;
};
/** The round shown instead of all changes, read-only: loading, its files, unavailable (no snapshots) or failed. */
export type RoundView = {
  batchId: string;
  number: number;
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  files: FileDiff[];
  error: string | null;
  /** Set when this is no round but what changed since the reviewer last looked, at this time (null while loading). */
  since?: string | null;
};
export type SessionOptions = {
  agent?: AgentPort; bindingMissing?: boolean; reviewId?: string; preferred?: string | null; query?: Query;
  /** Unsent text by review, shared by the sessions of one tab so that switching reviews loses none of it. */
  drafts?: DraftStore;
  /** The invitation of an agent review this tab started, while it waits for an agent to claim it. */
  invitation?: string | null;
  /** Takes the tab to the agent review the page just started, with its reviewer token and invitation. */
  enterAgentReview?: (invited: AgentInvitation) => void;
  /** Takes the tab back to the classic review of a repository, or to the start page without one. */
  leaveAgentReview?: (repoId: string | null) => void;
};

export type TextDraft = { text: string };
export type Drafts = { line: Draft | null; lines: Record<string, Draft>; text: Record<string, TextDraft> };
/** Drafts by review: a repository with its range, or an agent review. */
export type DraftStore = Map<string, Drafts>;
export type SessionState = {
  repos: RepoInfo[];
  repoId: string | null;
  query: Query;
  branches: Branches | null;
  data: DiffResponse | null;
  error: string | null;
  loading: boolean;
  draft: Draft | null;
  textDrafts: Record<string, TextDraft>;
  copyPending: string[] | null;
  agentMode: boolean;
  bindingMissing: boolean;
  /** The agent review this tab belongs to, when it is one. */
  reviewId: string | null;
  agent: AgentReview | null;
  agentError: string | null;
  agentBusy: boolean;
  /** The round whose changes are shown instead of all changes, or null. */
  round: RoundView | null;
  /** The round the agent answered since this page last looked, until the reviewer acknowledges it. */
  answer: AnswerNotice | null;
  /** The invitation to give an agent, in the tab that started the review; null elsewhere. */
  invitation: string | null;
};
/** An answer from the agent that arrived while the page was open. */
export type AnswerNotice = { batchId: string; number: number; replies: number };

/** The one state of a session, shared by its parts. */
export type SessionStore = { get: () => SessionState; publish: (patch: Partial<SessionState>) => void };
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
