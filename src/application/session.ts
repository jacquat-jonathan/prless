import type { CommentStatusAction } from '../domain/comment';
import type { Comment, CommentLabel, FileDiff } from '../domain/types';
import type { Verdict } from '../domain/agent-review';
import { buildPrompt, commentsForPrompt, type PromptOptions } from '../domain/prompt';
import type { FileImage, NewComment, Query } from './review-model';
import type { SessionClient } from './review-client';
import { createDraftActions } from './session-drafts';
import { createRoundActions } from './session-rounds';
import { message, type SessionOptions, type SessionState } from './session-state';
export type { SessionClient } from './review-client';
export type { AgentPort, AnswerNotice, DraftStore, RoundView, SessionOptions, SessionState } from './session-state';
export { SINCE_VIEW } from './session-rounds';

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
/** Names a review's range; an agent review has drafts of its own beside the classic one of the same range. */
const rangeKey = (review: string, id: string, q: Query, branch = '') =>
  JSON.stringify([review, id, q.mode, q.base ?? '', q.head ?? '', q.mode === 'branch' ? branch : '']);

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
  const keyFor = (id: string, q: Query, branch?: string) => rangeKey(options.reviewId ?? '', id, q, branch);
  const drafts = options.drafts ?? new Map();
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
  /** The repository of the agent review, once the repositories are known; the review's target decides its range. */
  let agentRepo: string | undefined;
  const publish = (patch: Partial<SessionState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    listeners.forEach((fn) => fn());
  };
  const store = { get: () => state, publish };
  const writing = createDraftActions({ store, drafts, currentKey: () => currentKey, addComment: (comment) => addComment(comment) });
  const rounds = createRoundActions({ store, agent: options.agent, client, disposed: () => disposed });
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
        const saved = writing.of(key);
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
    const saved = writing.of(key);
    rounds.leave();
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
      rounds.noticeAnswers(agent);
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
  const markLookedAt = async (): Promise<boolean> => {
    const { repoId, query } = state;
    const gen = generation;
    if (!client.markLookedAt || !repoId || disposed) return false;
    try {
      const { at } = await client.markLookedAt(repoId, query);
      if (gen === generation && state.data) publish({ data: { ...state.data, lookedAt: at } });
      return true;
    } catch (error) {
      if (gen === generation) publish({ error: message(error) });
      return false;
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
      rounds.forget();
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
    /** Hides a note of the agent for good. */
    dismissNote: options.agent
      ? async (id: string): Promise<void> => {
          try {
            await options.agent!.dismissNotes([id]);
            await load();
          } catch (error) {
            publish({ error: message(error) });
          }
        }
      : undefined,
    /** Remembers what the review shows now, to show later what changed since. Absent where it cannot. */
    markLookedAt: client.markLookedAt ? markLookedAt : undefined,
    /** The commits the review shown can be narrowed to; an error is shown and gives none. */
    listCommits: client.commits
      ? async () => {
          const { repoId, query } = state;
          if (!repoId || disposed) return [];
          try {
            return await client.commits!(repoId, query);
          } catch (error) {
            publish({ error: message(error) });
            return [];
          }
        }
      : undefined,
    /** One side of an image, or null when that side has none; rejects when it cannot be read. */
    loadImage: client.image
      ? async (path: string, side: 'old' | 'new'): Promise<FileImage | null> =>
          state.repoId ? client.image!(state.repoId, state.query, path, side) : null
      : undefined,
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
    ...writing.actions,
    ...rounds.actions,
    submitTextDraft: (key: string, comment: NewComment) => writing.consumeText(key, () => addComment(comment)),
    addComment,
    /** A reply continues a thread: same location as its parent, sent in the next batch. */
    replyTo: (parent: Comment, text: string) =>
      writing.consumeText(`reply:${parent.id}`, () =>
        addComment({ scope: parent.scope, text, anchor: parent.anchor, path: parent.path, parentId: parent.id })),
    /** Without a label the comment keeps its own; null takes it off. */
    editComment: (id: string, text: string, label?: CommentLabel | null) =>
      writing.consumeText(`edit:${id}`, () =>
        mutate((repo, q) => (label === undefined ? client.editComment(repo, q, id, text) : client.editComment(repo, q, id, text, label)))),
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
      // What the agent changes from here on is what the reviewer will want to see on its own.
      if (client.markLookedAt) await markLookedAt();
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
