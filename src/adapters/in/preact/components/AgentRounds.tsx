import type { AgentReply, AgentRound } from '../../../../domain/agent-review';
import type { Check, ReplyOutcome } from '../../../../domain/types';
import { Markdown } from './Markdown';
import { UNAVAILABLE_ROUND_REASON, UNAVAILABLE_ROUND_SHORT } from './RoundPicker';

/** How each outcome is counted, in this order; replies without one are counted as answered. */
const COUNTED: [ReplyOutcome, string][] = [['fixed', 'fixed'], ['wont-fix', "won't fix"], ['question', 'question']];

export function counts(replies: AgentReply[]): string {
  const parts = COUNTED.map(([outcome, label]) => [replies.filter((reply) => reply.outcome === outcome).length, label] as const);
  parts.push([replies.filter((reply) => !reply.outcome).length, 'answered']);
  return parts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join(' · ');
}

const CHECK_MARKS: Record<Check['status'], string> = { passed: '✓', failed: '✕', skipped: '–' };

/** What the agent ran before answering, as it reported it; prless runs nothing itself. */
function Checks({ checks }: { checks: Check[] }) {
  if (!checks.length) return null;
  return (
    <ul class="round-checks" aria-label="Checks the agent ran">
      {checks.map(({ name, status, detail }) => (
        <li key={name} class={`check-${status}`} title={`Reported by the agent: ${status}`}>
          <span aria-hidden="true">{CHECK_MARKS[status]}</span> {name} <span class="check-status">{status}</span>
          {detail && <span class="check-detail">{detail}</span>}
        </li>
      ))}
    </ul>
  );
}

type ShowChanges = ((batchId: string) => void) | undefined;

function Round({ round, replies, onShowChanges }: { round: AgentRound; replies: AgentReply[]; onShowChanges: ShowChanges }) {
  const line = counts(replies.filter((reply) => reply.batchId === round.batchId));
  return (
    <div class="round">
      <div class="round-head">
        <span class="round-title">Round {round.number} · Agent</span>
        {line && <span class="round-counts">{line}</span>}
        {onShowChanges && round.comparable && (
          <button
            class="quiet round-changes"
            aria-label={`View round ${round.number} changes`}
            title="Show only what the agent changed in this round"
            onClick={() => onShowChanges(round.batchId)}
          >
            View changes
          </button>
        )}
        {/* Said in words, with the reason one click or key away rather than only in a tooltip. */}
        {onShowChanges && !round.comparable && (
          <details class="round-unavailable">
            <summary>{UNAVAILABLE_ROUND_SHORT}</summary>
            <p>{UNAVAILABLE_ROUND_REASON}</p>
          </details>
        )}
      </div>
      {/* The summary is the agent's text: it goes through the same element-only Markdown as comments. */}
      {round.summary ? <Markdown class="round-summary md" text={round.summary} /> : <p class="round-summary muted">No summary.</p>}
      <Checks checks={round.checks} />
    </div>
  );
}

/** The agent's answered rounds: the latest in full, the earlier ones collapsed. Nothing before the first answer. */
export function AgentRounds({ rounds, replies, onShowChanges }: { rounds: AgentRound[]; replies: AgentReply[]; onShowChanges?: (batchId: string) => void }) {
  const answered = rounds.filter((round) => round.submittedRevisionId !== null).reverse();
  if (!answered.length) return null;
  const [latest, ...earlier] = answered;
  return (
    <section class="agent-rounds" aria-label="Agent rounds">
      <Round round={latest} replies={replies} onShowChanges={onShowChanges} />
      {earlier.length > 0 && (
        <details>
          <summary>Earlier rounds ({earlier.length})</summary>
          {earlier.map((round) => <Round key={round.batchId} round={round} replies={replies} onShowChanges={onShowChanges} />)}
        </details>
      )}
    </section>
  );
}
