import type { FileDiff } from '../../../../domain/types';
import type { Side } from '../../../../application/placement';
import { useReview } from '../review-context';

/** The "+" that appears when a line is hovered. Click comments on that line, shift-click extends the range
 *  (startDraft decides how, and explains in the draft's notice when it cannot). */
export function LineAction({ file, side, no }: { file: FileDiff; side: Side; no: number }) {
  const ctx = useReview();
  if (ctx.readOnly) return null;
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

/** A line number; clicking it comments on the line like the "+" does, except in a read-only view. */
export function LineNumber({ file, side, no }: { file: FileDiff; side: Side; no: number | undefined }) {
  const ctx = useReview();
  if (no === undefined || ctx.readOnly) return <span class="no">{no ?? ''}</span>;
  return (
    <span class="no clickable" title="Comment on this line (shift-click to extend)" onClick={(e) => ctx.beginDraft(file, side, no, e.shiftKey)}>
      {no}
    </span>
  );
}
