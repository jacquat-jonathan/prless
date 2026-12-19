import type { CommentStatusAction } from '../domain/comment';
import type { Comment, FileDiff } from '../domain/types';
import type { AgentReview, Closure, Verdict } from '../domain/agent-review';
import type { AgentRoundChanges } from './agent-review';
import { buildPrompt, commentsForPrompt, type PromptOptions } from '../domain/prompt';
import type { Branches, DiffResponse, NewComment, Query, RepoInfo } from './review-model';
import { startDraft, type Draft } from './draft';
import type { Side } from './placement';

import type { AgentInvitation, SessionClient } from './review-client';
export type { SessionClient } from './review-client';
export type AgentPort = {
  inspect(): Promise<AgentReview>;
  send(ids: string[]): Promise<{ batchId: string; revisionId: string }>;
  /** Closes the review with the reviewer's verdict and an optional note to the agent. */
  close(input: { verdict: Verdict; note?: string }): Promise<{ closed: true; closure: Closure }>;
  /** Changes the range the review compares; refused while a batch is out or once the review is closed. */
  setTarget(target: Query): Promise<{ target: Query }>;
  /** What the agent changed in one answered round. */
  round(batchId: string): Promise<AgentRoundChanges>;
};
/** The round shown instead of all changes, read-only: loading, its files, unavailable (no snapshots) or failed. */
export type RoundView = {
  batchId: string;
  number: number;
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  files: FileDiff[];
  error: string | null;
};
export type SessionOptions = {
  agent?: AgentPort; bindingMissing?: boolean; reviewId?: string; preferred?: string | null; query?: Query;
  /** The invitation of an agent review this tab started, while it waits for an agent to claim it. */
  invitation?: string | null;
  /** Takes the tab to the agent review the page just started, with its reviewer token and invitation. */
  enterAgentReview?: (invited: AgentInvitation) => void;
  /** Takes the tab back to the classic review of a repository, or to the start page without one. */
  leaveAgentReview?: (repoId: string | null) => void;
};

/** What a reviewer tab without a valid token for the review should do; the agent can mint a fresh link. */
export function missingReviewerToken(reviewId: string): string {
  return `This tab has no reviewer token for review ${reviewId}. Ask the agent to reopen it, or run prless --agent open ${reviewId}.`;
}
/** The command an agent runs to join a review with its invitation. */
export function invitationCommand(invitation: string): string {
  return `prless --agent join --invite ${invitation}`;
}

/** What the reviewer pastes to their agent: the command, and the MCP call for an agent with the prless tools. */
export function invitationMessage(invitation: string): string {
  return `Join my prless review with invitation ${invitation}. Run \`${invitationCommand(invitation)}\` in this repository, or call start_review with invite "${invitation}" if you have the prless MCP tools.`;
}

/** The note an invitation is cancelled with: the review closes as dismissed before any agent saw it. */
export const CANCELLED_INVITATION_NOTE = 'Cancelled before an agent joined.';
type TextDraft = { text: string };
type Drafts = { line: Draft | null; lines: Record<string, Draft>; text: Record<string, TextDraft> };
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
const keyFor = (id: string, q: Query, branch = '') =>
  JSON.stringify([id, q.mode, q.base ?? '', q.head ?? '', q.mode === 'branch' ? branch : '']);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createSession(client: SessionClient, options: SessionOptions = {}) {
  let state: SessionState = {
    repos: [],
    repoId: null,
    query: { mode: 'uncommitted' },
    branches: null,
    data: null,
    error: null,
    loading: false,
    draft: null,
    textDrafts: {},
    copyPending: null,
    agentMode: !!options.agent || !!options.bindingMissing,
    bindingMissing: !!options.bindingMissing,
    reviewId: options.reviewId ?? null,
    agent: null,
    agentError: null,
    agentBusy: false,
    round: null,
    answer: null,
    invitation: options.invitation ?? null,
  };
  const listeners = new Set<() => void>();
  const drafts = new Map<string, Drafts>();
  let currentKey = '';
  let activeContext = '';
  let generation = 0;
  let revision = 0;
  let request = 0;
  let branchRequest = 0;
  let inFlight = 0;
  let eventPending = false;
  let eventScheduled = false;
  let stop = () => {};
  let disposed = false;
  let agentTimer: ReturnType<typeof setInterval> | undefined;
  let inspectSequence = 0;
  let agentErrorKind: 'inspect' | 'action' | null = null;
  // A round never changes once answered, so what the server said about it is kept for the session.
  const rounds = new Map<string, AgentRoundChanges>();
  let roundSequence = 0;
  // Rounds already answered: seeded by the first successful look, so a page load announces nothing old.
  let answered: Set<string> | null = null;
  /** Publishes the newest round answered since the last look; closing a review never answers one. */
  const noticeAnswers = (agent: AgentReview) => {
    const done = agent.rounds.filter((round) => round.answeredAt !== null);
    if (!answered) {
      answered = new Set(done.map((round) => round.batchId));
      return;
    }
    const fresh = done.filter((round) => !answered!.has(round.batchId));
    for (const round of fresh) answered.add(round.batchId);
    const newest = fresh.at(-1);
    if (newest) publish({ answer: { batchId: newest.batchId, number: newest.number, replies: newest.replies } });
  };
  /** The repository of the agent review, once the repositories are known; the review's target decides its range. */
  let agentRepo: string | undefined;
  const publish = (patch: Partial<SessionState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    listeners.forEach((fn) => fn());
  };
  const saveDrafts = (line = state.draft, text = state.textDrafts) => {
    const previous = drafts.get(currentKey);
    const lines = { ...previous?.lines };
    if (line) lines[line.path] = line;
    else if (state.draft) delete lines[state.draft.path];
    if (currentKey) drafts.set(currentKey, { line, lines, text });
    publish({ draft: line, textDrafts: text });
  };
  const clearSavedText = (context: string, key: string, expected: TextDraft | undefined) => {
    const saved = drafts.get(context);
    if (!saved || saved.text[key] !== expected) return;
    const text = { ...saved.text };
    delete text[key];
    drafts.set(context, { ...saved, text });
    if (context === currentKey) publish({ textDrafts: text });
  };
  const scheduleEventRefresh = () => {
    if (!eventPending || eventScheduled || inFlight || disposed) return;
    eventScheduled = true;
    const gen = generation;
    queueMicrotask(() => {
      if (gen !== generation || disposed) return;
      eventScheduled = false;
      if (!eventPending || inFlight) return;
      eventPending = false;
      void load();
    });
  };
  const load = async (): Promise<boolean> => {
    const { repoId, query } = state;
    const gen = generation;
    const seq = ++request;
    if (!repoId || (query.mode === 'branch' && !query.base)) return false;
    publish({ loading: true });
    inFlight++;
    try {
      const data = await client.diff(repoId, query);
      if (gen !== generation || seq !== request) return true;
      const key = keyFor(repoId, query, data.branch);
      if (key !== currentKey) {
        currentKey = key;
        revision++;
        const saved = drafts.get(key) ?? { line: null, lines: {}, text: {} };
        publish({ draft: saved.line, textDrafts: saved.text, copyPending: null });
      }
      publish({ data, error: null, loading: false });
      return true;
    } catch (e) {
      if (gen !== generation || seq !== request) return true;
      publish({ error: message(e), loading: false });
      return false;
    } finally {
      if (gen === generation) {
        inFlight--;
        scheduleEventRefresh();
      }
    }
  };
  const activate = (id: string, query: Query) => {
    if (disposed) return;
    const key = keyFor(id, query);
    if (key === activeContext) return;
    stop();
    activeContext = key;
    currentKey = key;
    generation++;
    inFlight = 0;
    eventPending = false;
    eventScheduled = false;
    revision++;
    request++;
    const saved = drafts.get(key) ?? { line: null, lines: {}, text: {} };
    publish({
      repoId: id,
      query,
      data: null,
      error: null,
      loading: false,
      draft: saved.line,
      textDrafts: saved.text,
      branches: null,
      copyPending: null,
    });
    const gen = generation;
    stop = client.subscribe(id, () => {
      if (gen === generation) {
        eventPending = true;
        scheduleEventRefresh();
      }
    });
    const branchSeq = ++branchRequest;
    void client
      .branches(id)
      .then((branches) => {
        if (gen !== generation || branchSeq !== branchRequest) return;
        publish({ branches });
        if (state.query.mode === 'branch' && !state.query.base) {
          const fallback = branches.defaultBase ?? branches.local[0];
          if (fallback) activate(id, { mode: 'branch', base: fallback });
          else activate(id, { mode: 'uncommitted' });
        }
      })
      .catch((e: unknown) => {
        if (gen === generation) publish({ error: message(e) });
      });
    void load();
  };
  const mutate = async (fn: (id: string, query: Query) => Promise<unknown>): Promise<boolean> => {
    const { repoId, query } = state;
    const gen = generation;
    const rev = revision;
    if (!repoId || disposed) return false;
    try {
      await fn(repoId, query);
    } catch (e) {
      if (gen === generation) publish({ error: message(e) });
      return false;
    }
    if (gen !== generation || rev !== revision) return true;
    const refreshed = await load();
    if (!refreshed && gen === generation && rev === revision)
      publish({ error: `Change saved, but refresh failed: ${state.error ?? 'Please refresh.'}` });
    return true;
  };
  const addComment = (comment: NewComment) => mutate((id, q) => client.addComment(id, q, comment));
  const inspectAgent = async (): Promise<boolean> => {
    if (!options.agent || disposed) return false;
    const seq = ++inspectSequence;
    try {
      const agent = await options.agent.inspect();
      if (disposed || seq !== inspectSequence) return false;
      const clearError = agentErrorKind === 'inspect';
      if (clearError) agentErrorKind = null;
      publish({ agent, ...(clearError ? { agentError: null } : {}) });
      noticeAnswers(agent);
      // The review decides the range: follow a target set in another tab or by this one.
      const id = state.repoId ?? agentRepo;
      if (id && keyFor(id, agent.target) !== activeContext) activate(id, agent.target);
      return true;
    } catch (error) {
      if (!disposed && seq === inspectSequence) {
        agentErrorKind = 'inspect';
        publish({ agentError: message(error) });
      }
      return false;
    }
  };
  /** Resolves true when the action itself succeeded; a failure is shown as the agent error. */
  const agentAction = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (!options.agent || disposed || state.agentBusy) return false;
    publish({ agentBusy: true });
    try {
      await action();
    } catch (error) {
      agentErrorKind = 'action';
      publish({ agentError: message(error), agentBusy: false });
      return false;
    }
    try {
      if (disposed) return true;
      const inspected = await inspectAgent();
      await load();
      if (inspected) {
        agentErrorKind = null;
        publish({ agentError: null });
      }
    } catch (error) {
      agentErrorKind = 'action';
      publish({ agentError: message(error) });
    } finally {
      publish({ agentBusy: false });
    }
    return true;
  };
  const roundView = (changes: AgentRoundChanges): RoundView => ({
    batchId: changes.batchId, number: changes.number, status: changes.kind === 'changes' ? 'ready' : 'unavailable',
    files: changes.kind === 'changes' ? changes.files : [], error: null,
  });
  /** Shows one round's changes, or all changes again with null. A failure is shown in place and not kept. */
  const showRound = async (batchId: string | null): Promise<void> => {
    if (!options.agent || disposed) return;
    const seq = ++roundSequence;
    // Opening a round is how the reviewer looks at an answer, so its notice has done its job.
    if (batchId !== null) publish({ answer: null });
    const kept = batchId === null ? undefined : rounds.get(batchId);
    if (batchId === null || kept) {
      publish({ round: kept ? roundView(kept) : null });
      return;
    }
    const number = state.agent?.rounds.find((round) => round.batchId === batchId)?.number ?? 0;
    publish({ round: { batchId, number, status: 'loading', files: [], error: null } });
    try {
      const changes = await options.agent.round(batchId);
      if (disposed || seq !== roundSequence) return;
      rounds.set(batchId, changes);
      publish({ round: roundView(changes) });
    } catch (error) {
      if (!disposed && seq === roundSequence) publish({ round: { batchId, number, status: 'error', files: [], error: message(error) } });
    }
  };
  const promptNow = (options?: PromptOptions): { ids: string[]; text: string } | null => {
    const { data, repos, repoId, query } = state;
    if (!repoId || !data) return null;
    const repo = repos.find((r) => r.id === repoId);
    return {
      ids: commentsForPrompt(data.comments).map((c) => c.id),
      text: buildPrompt(
        { repoName: repo?.name ?? 'the repository', mode: query.mode, base: query.base, head: query.head, branch: data.branch },
        data.comments,
        options,
      ),
    };
  };
  return {
    getState: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    subscribeSelector: <T>(
      select: (state: SessionState) => T,
      fn: () => void,
      equal: (a: T, b: T) => boolean = Object.is,
    ) => {
      let selected = select(state);
      const listener = () => {
        const next = select(state);
        if (!equal(selected, next)) {
          selected = next;
          fn();
        }
      };
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => {
      rounds.clear();
      stop();
      if (agentTimer) clearInterval(agentTimer);
      disposed = true;
      generation++;
      listeners.clear();
    },
    initialize: async (preferred: string | null | undefined = options.preferred, query: Query = options.query ?? { mode: 'uncommitted' }) => {
      if (disposed || options.bindingMissing) return;
      if (options.agent && !agentTimer) {
        agentTimer = setInterval(() => void inspectAgent(), 2000);
        // The review's target is the range to show, so it is read before any diff is loaded.
        await inspectAgent();
        if (disposed) return;
      }
      try {
        const repos = await client.repos();
        if (disposed) return;
        publish({ repos });
        const id = repos.some((r) => r.id === preferred) ? preferred : repos[0]?.id;
        if (options.agent) {
          agentRepo = id ?? undefined;
          if (id && state.agent && !currentKey) activate(id, state.agent.target);
        } else if (id && !currentKey) activate(id, query);
      } catch (e) {
        publish({ error: message(e) });
      }
    },
    activate,
    selectRepo: (id: string) => {
      if (id !== state.repoId) activate(id, { mode: state.query.mode });
    },
    refresh: load,
    showRound,
    /** The reviewer has seen the answer notice. */
    acknowledgeAnswer: () => publish({ answer: null }),
    /** Shows the latest answered round, or goes back to all changes when a round is shown. */
    showLatestRound: async (): Promise<void> => {
      if (state.round) return showRound(null);
      const latest = state.agent?.rounds.filter((round) => round.answeredAt !== null).at(-1);
      if (latest?.comparable) await showRound(latest.batchId);
    },
    sendToAgent: (ids?: string[]) =>
      agentAction(() => options.agent!.send(ids ?? commentsForPrompt(state.data?.comments ?? []).map((comment) => comment.id))),
    closeAgentReview: (verdict: Verdict, note?: string) =>
      agentAction(() => options.agent!.close({ verdict, ...(note === undefined ? {} : { note }) })),
    /** Whether this page can start an agent review of what it shows and take the tab there. */
    canInvite: !!client.inviteAgent && !!options.enterAgentReview,
    /** Starts an agent review of the current repository and range and enters it; resolves an error message or null. */
    inviteAgent: async (): Promise<string | null> => {
      const { repoId, query } = state;
      if (!client.inviteAgent || !options.enterAgentReview || !repoId || disposed) return 'Nothing to invite into';
      try {
        options.enterAgentReview(await client.inviteAgent(repoId, query));
        return null;
      } catch (error) {
        return message(error);
      }
    },
    /** Ends a review no agent joined: the reviewer closes it as dismissed, then the tab goes back to the classic review. */
    cancelInvitation: async (): Promise<boolean> => {
      const closed = await agentAction(() => options.agent!.close({ verdict: 'dismissed', note: CANCELLED_INVITATION_NOTE }));
      if (closed) options.leaveAgentReview?.(state.agent?.repoId ?? state.repoId);
      return closed;
    },
    /** Compares another range. In an agent review the review keeps the range, so the change goes through it. */
    changeTarget: async (target: Query): Promise<boolean> => {
      if (options.agent) return agentAction(() => options.agent!.setTarget(target));
      if (!state.repoId || disposed) return false;
      activate(state.repoId, target);
      return true;
    },
    /** Opens the native folder picker and returns the chosen path, or null if cancelled. */
    pickRepo: async (): Promise<string | null> => {
      if (disposed || !client.pickRepo) return null;
      try {
        const { path } = await client.pickRepo();
        return disposed ? null : path;
      } catch (e) {
        publish({ error: message(e) });
        return null;
      }
    },
    /** Resolves true when the repository was added, false when it failed (the error is shown). */
    addRepo: async (path: string): Promise<boolean> => {
      if (disposed) return false;
      try {
        const { id } = await client.addRepo(path);
        if (disposed) return false;
        const repos = await client.repos();
        if (disposed) return false;
        publish({ repos });
        if (id !== state.repoId) activate(id, { mode: state.query.mode });
        return true;
      } catch (e) {
        publish({ error: message(e) });
        return false;
      }
    },
    beginDraft: (file: FileDiff, side: Side, line: number, extend: boolean) => {
      const existing =
        state.draft?.path === file.path ? state.draft : (drafts.get(currentKey)?.lines[file.path] ?? null);
      if (extend && state.draft && state.draft.path !== file.path) {
        const next = startDraft(state.draft, file, side, line, true);
        next.text = existing?.text ?? '';
        saveDrafts(next);
      } else {
        saveDrafts(startDraft(existing, file, side, line, extend));
      }
    },
    setDraftText: (text: string) => {
      if (state.draft) saveDrafts({ ...state.draft, text });
    },
    cancelDraft: () => saveDrafts(null),
    submitDraft: async (text: string) => {
      const draft = state.draft;
      const key = currentKey;
      if (!draft) return false;
      const ok = await addComment({
        scope: 'line',
        text,
        anchor: { path: draft.path, side: draft.side, startLine: draft.start, endLine: draft.end, code: draft.code },
      });
      if (ok) {
        const saved = drafts.get(key);
        if (saved?.lines[draft.path] === draft) {
          const lines = { ...saved.lines };
          delete lines[draft.path];
          const line = saved.line === draft ? null : saved.line;
          drafts.set(key, { ...saved, line, lines });
          if (key === currentKey) publish({ draft: line });
        }
      }
      return ok;
    },
    openTextDraft: (key: string) =>
      saveDrafts(state.draft, { ...state.textDrafts, [key]: state.textDrafts[key] ?? { text: '' } }),
    setTextDraft: (key: string, text: string) => saveDrafts(state.draft, { ...state.textDrafts, [key]: { text } }),
    cancelTextDraft: (key: string) => {
      const next = { ...state.textDrafts };
      delete next[key];
      saveDrafts(state.draft, next);
    },
    submitTextDraft: async (key: string, comment: NewComment) => {
      const textDraft = state.textDrafts[key];
      const context = currentKey;
      const ok = await addComment(comment);
      if (ok) clearSavedText(context, key, textDraft);
      return ok;
    },
    addComment,
    /** A reply continues a thread: same location as its parent, sent in the next batch. */
    replyTo: async (parent: Comment, text: string) => {
      const key = `reply:${parent.id}`;
      const replying = state.textDrafts[key];
      const context = currentKey;
      const ok = await addComment({ scope: parent.scope, text, anchor: parent.anchor, path: parent.path, parentId: parent.id });
      if (ok) clearSavedText(context, key, replying);
      return ok;
    },
    editComment: async (id: string, text: string) => {
      const key = `edit:${id}`;
      const editing = state.textDrafts[key];
      const context = currentKey;
      const ok = await mutate((repo, q) => client.editComment(repo, q, id, text));
      if (ok) clearSavedText(context, key, editing);
      return ok;
    },
    deleteComment: (id: string) => mutate((repo, q) => client.deleteComment(repo, q, id)),
    changeStatus: (ids: string[], action: CommentStatusAction) =>
      mutate((repo, q) => client.changeCommentStatus(repo, q, ids, action)),
    /** The prompt "Copy as prompt" would copy right now, for a preview; null before a diff is loaded. */
    promptPreview: (options?: PromptOptions) => promptNow(options)?.text ?? null,
    /** Resolves true once the prompt is on the clipboard, even if marking the comments as sent then fails. */
    copyPrompt: async (write: (text: string) => Promise<void>, options?: PromptOptions): Promise<boolean> => {
      const gen = generation;
      const rev = revision;
      const prompt = promptNow(options);
      if (!prompt) return false;
      const { ids, text } = prompt;
      try {
        await write(text);
      } catch {
        if (gen === generation) publish({ error: 'Could not copy to the clipboard. Nothing was marked as sent.' });
        return false;
      }
      if (gen !== generation || rev !== revision) return true;
      const ok = await mutate((id, q) => client.changeCommentStatus(id, q, ids, 'confirmCopy'));
      if (gen === generation && rev === revision)
        publish(
          ok
            ? { copyPending: null }
            : { copyPending: ids, error: `Copied, but confirmation failed: ${state.error ?? 'Please retry.'}` },
        );
      return true;
    },
    confirmCopy: async (ids: string[]) => {
      const gen = generation;
      const rev = revision;
      const ok = await mutate((repo, q) => client.changeCommentStatus(repo, q, ids, 'confirmCopy'));
      if (gen === generation && rev === revision)
        publish(
          ok
            ? { copyPending: null }
            : { copyPending: ids, error: `Copied, but confirmation failed: ${state.error ?? 'Please retry.'}` },
        );
      return ok;
    },
    setViewed: (file: FileDiff, viewed: boolean) =>
      mutate((repo, q) => client.setViewed(repo, q, file.path, viewed ? file.hash : null)),
    reportError: (error: string) => publish({ error }),
    /** Null when this review cannot read the working tree; otherwise the lines of a file of the active repo,
     *  or null when reading failed (the error is shown). */
    loadFileLines: client.fileLines
      ? async (path: string): Promise<string[] | null> => {
          const repo = state.repoId;
          if (!repo || disposed) return null;
          try {
            // A layer PR view shows the layer's files; uncommitted changes always show the working tree
            const ref = state.query.mode === 'branch' ? state.query.head : undefined;
            return (await (ref ? client.fileLines!(repo, path, ref) : client.fileLines!(repo, path))).lines;
          } catch (e) {
            if (state.repoId === repo) publish({ error: message(e) });
            return null;
          }
        }
      : null,
  };
}
export type Session = ReturnType<typeof createSession>;
