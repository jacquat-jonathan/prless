import type { AgentRound } from '../../../../domain/agent-review';
import { Dropdown } from './Dropdown';

/** Why a round's changes cannot be shown. */
export const UNAVAILABLE_ROUND = 'Not available: prless has no snapshot of the code for this round (recorded before prless kept round snapshots, or taking one failed).';

/** The hour and minute of a time, in the reader's own format. */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const replies = (count: number) => (count === 1 ? '1 reply' : `${count} replies`);

/** Picks between all changes and the changes of one answered round, newest first. Nothing before the first answer. */
export function RoundPicker({ rounds, current, onPick }: { rounds: AgentRound[]; current: string | null; onPick: (batchId: string | null) => void }) {
  const answered = rounds.filter((round) => round.answeredAt !== null).reverse();
  if (!answered.length) return null;
  const options = [
    { value: '', label: 'All changes' },
    ...answered.map((round) => ({
      value: round.batchId,
      label: `Round ${round.number} changes`,
      hint: `answered ${clockTime(round.answeredAt!)} · ${replies(round.replies)}`,
      disabled: !round.comparable,
      ...(round.comparable ? {} : { title: UNAVAILABLE_ROUND }),
    })),
  ];
  return (
    <Dropdown
      label="Changes shown"
      value={current ?? ''}
      groups={[{ options }]}
      onChange={(value) => onPick(value || null)}
      title="Show all changes, or only what the agent changed in one round (d)"
    />
  );
}
