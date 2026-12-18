import type { FileDiff } from '../../../../domain/types';
import type { Side } from '../../../../application/placement';
import { useReview } from '../review-context';

/** The "+" that appears when a line is hovered. Click comments on that line, shift-click extends the range
 *  (startDraft decides how, and explains in the draft's notice when it cannot). */
export function LineAction({ file, side, no }: { file: FileDiff; side: Side; no: number }) {
  const ctx = useReview();
  return (
    <button
      class="line-add"
      aria-label={`Comment on ${side} line ${no}`}
      title="Comment on this line (shift-click to extend the range)"
      onClick={(e) => ctx.beginDraft(file, side, no, e.shiftKey)}
    >
      +
    </button>
  );
}
