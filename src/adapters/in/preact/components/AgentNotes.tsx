import type { AgentNote } from '../../../../domain/notes';
import type { FileDiff } from '../../../../domain/types';
import { useReview } from '../review-context';
import { Markdown } from './Markdown';

/** The notes the agent wrote on its own changes that end on a line, below that line. */
export function AgentNotes({ file, oldNo, newNo }: { file: FileDiff; oldNo?: number; newNo?: number }) {
  const ctx = useReview();
  const here = ctx.notes?.filter(({ outdated, anchor }) =>
    !outdated && anchor.path === file.path && anchor.endLine === (anchor.side === 'old' ? oldNo : newNo)) ?? [];
  if (!here.length) return null;
  const comment = ({ anchor }: AgentNote) => {
    ctx.beginDraft(file, anchor.side, anchor.startLine, false);
    if (anchor.endLine !== anchor.startLine) ctx.beginDraft(file, anchor.side, anchor.endLine, true);
  };
  return (
    <div class="row-extra">
      {here.map((note) => (
        <div key={note.id} class="agent-note" role="note" aria-label="Note from the agent">
          <div class="meta">
            <span class="author-label agent-label">Agent's note</span>
            <span class="spacer" />
            {!ctx.readOnly && <button onClick={() => comment(note)}>Comment</button>}
            {ctx.dismissNote && <button onClick={() => void ctx.dismissNote!(note.id)}>Dismiss</button>}
          </div>
          <Markdown class="text md" text={note.text} />
        </div>
      ))}
    </div>
  );
}
