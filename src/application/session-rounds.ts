import type { AgentReview } from '../domain/agent-review';
import type { AgentRoundChanges } from './agent-review';
import type { SessionClient } from './review-client';
import { message, type AgentPort, type RoundView, type SessionStore } from './session-state';

type Dependencies = { store: SessionStore; agent?: AgentPort; client: SessionClient; disposed: () => boolean };

/** The id of the view of what changed since the reviewer last looked, among the views of rounds. */
export const SINCE_VIEW = 'since';

const roundView = (changes: AgentRoundChanges): RoundView => ({
  batchId: changes.batchId, number: changes.number, status: changes.kind === 'changes' ? 'ready' : 'unavailable',
  files: changes.kind === 'changes' ? changes.files : [], error: null,
});

/** The read-only views that take the place of all changes: one round of an agent review, or, in a classic one, what
 *  changed since the reviewer last looked. Also tells which answers arrived while the page was open. */
export function createRoundActions({ store, agent, client, disposed }: Dependencies) {
  const { get, publish } = store;
  // A round never changes once answered, so what the server said about it is kept for the session.
  const kept = new Map<string, AgentRoundChanges>();
  let sequence = 0;
  // Rounds already answered: seeded by the first successful look, so a page load announces nothing old.
  let answered: Set<string> | null = null;

  /** Shows one round's changes, or all changes again with null. A failure is shown in place and not kept. */
  const showRound = async (batchId: string | null): Promise<void> => {
    if (disposed()) return;
    if (batchId === SINCE_VIEW) return showSince();
    if (batchId !== null && !agent) return;
    const seq = ++sequence;
    // Opening a round is how the reviewer looks at an answer, so its notice has done its job.
    if (batchId !== null) publish({ answer: null });
    const known = batchId === null ? undefined : kept.get(batchId);
    if (batchId === null || known) {
      publish({ round: known ? roundView(known) : null });
      return;
    }
    const number = get().agent?.rounds.find((round) => round.batchId === batchId)?.number ?? 0;
    publish({ round: { batchId, number, status: 'loading', files: [], error: null } });
    try {
      const changes = await agent!.round(batchId);
      if (disposed() || seq !== sequence) return;
      kept.set(batchId, changes);
      publish({ round: roundView(changes) });
    } catch (error) {
      if (!disposed() && seq === sequence) publish({ round: { batchId, number, status: 'error', files: [], error: message(error) } });
    }
  };

  /** Shows what changed since the review was last marked as looked at. */
  async function showSince(): Promise<void> {
    const { repoId, query, data } = get();
    if (!client.changesSince || !repoId || disposed()) return;
    const seq = ++sequence;
    const view: RoundView = { batchId: SINCE_VIEW, number: 0, status: 'loading', files: [], error: null, since: data?.lookedAt ?? null };
    publish({ round: view });
    try {
      const changes = await client.changesSince(repoId, query);
      if (disposed() || seq !== sequence) return;
      publish({ round: changes ? { ...view, status: 'ready', files: changes.files, since: changes.at } : { ...view, status: 'unavailable' } });
    } catch (error) {
      if (!disposed() && seq === sequence) publish({ round: { ...view, status: 'error', error: message(error) } });
    }
  }

  return {
    /** Leaves a view that belongs to the review shown before. */
    leave() {
      sequence++;
      if (get().round) publish({ round: null });
    },
    forget: () => kept.clear(),
    /** Publishes the newest round answered since the last look; closing a review never answers one. */
    noticeAnswers(review: AgentReview) {
      const done = review.rounds.filter((round) => round.answeredAt !== null);
      if (!answered) {
        answered = new Set(done.map((round) => round.batchId));
        return;
      }
      const fresh = done.filter((round) => !answered!.has(round.batchId));
      for (const round of fresh) answered.add(round.batchId);
      const newest = fresh.at(-1);
      if (newest) publish({ answer: { batchId: newest.batchId, number: newest.number, replies: newest.replies } });
    },
    actions: {
      showRound,
      /** The reviewer has seen the answer notice. */
      acknowledgeAnswer: () => publish({ answer: null }),
      /** Shows the latest answered round, or what changed since the last look in a classic review; goes back to all
       *  changes when such a view is shown. */
      showLatestRound: async (): Promise<void> => {
        if (get().round) return showRound(null);
        if (!agent) return showSince();
        const latest = get().agent?.rounds.filter((round) => round.answeredAt !== null).at(-1);
        if (latest?.comparable) await showRound(latest.batchId);
      },
    },
  };
}
