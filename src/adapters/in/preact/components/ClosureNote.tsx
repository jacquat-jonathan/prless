import type { Closure } from '../../../../domain/agent-review';
import { Markdown } from './Markdown';

function heading(closure: Closure): string {
  if (closure.by === 'agent') return 'The agent closed this review.';
  if (closure.verdict === 'approved') return 'You approved this review.';
  if (closure.verdict === 'approved-commit') return 'You approved this review and asked the agent to commit.';
  if (closure.verdict === 'dismissed') return 'You closed this review without approving.';
  return 'This review is closed.';
}

/** How a closed review ended, with the closing note. A note may come from the agent, so it goes through the
 *  same element-only Markdown as comments. */
export function ClosureNote({ closure }: { closure: Closure }) {
  return (
    <div class="agent-closure" role="note">
      <p class="closure-heading">{heading(closure)}</p>
      {closure.note && <Markdown class="closure-text md" text={closure.note} />}
    </div>
  );
}
