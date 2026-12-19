import { useState } from 'preact/hooks';
import type { Verdict } from '../../../../domain/types';
import { Modal } from './Modal';

const CHOICES: { verdict: Verdict; label: string; hint: string }[] = [
  { verdict: 'approved', label: 'Approve', hint: 'The work is done. The agent leaves the changes as they are.' },
  { verdict: 'approved-commit', label: 'Approve and ask the agent to commit', hint: 'The agent commits the reviewed changes, then stops.' },
  { verdict: 'dismissed', label: 'Close without approving', hint: 'The agent stops. Nothing is committed.' },
];

/** Closes an agent review with a verdict, which the waiting agent receives with the note. No verdict is preselected. */
export function CloseReviewDialog(props: {
  /** Whether a batch is out that the agent has not answered. */
  activeBatch: boolean;
  openComments: number;
  busy?: boolean;
  /** Resolves false when closing failed: the dialog then stays open with its choice. */
  onCloseReview: (verdict: Verdict, note: string | undefined) => Promise<boolean>;
  onClose: () => void;
}) {
  const { activeBatch, openComments, busy = false, onCloseReview, onClose } = props;
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [note, setNote] = useState('');
  const submit = () => {
    if (!verdict) return;
    void onCloseReview(verdict, note.trim() ? note : undefined).then((closed) => {
      if (closed) onClose();
    });
  };
  return (
    <Modal
      title="Close review"
      onClose={onClose}
      footer={
        <>
          <span class="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="button" class="primary" disabled={busy || !verdict} onClick={submit}>Close review</button>
        </>
      }
    >
      <fieldset class="verdicts">
        <legend>Verdict</legend>
        {CHOICES.map((choice) => (
          <div key={choice.verdict} class="verdict">
            <label>
              <input
                type="radio" name="verdict" value={choice.verdict} aria-describedby={`verdict-${choice.verdict}`}
                checked={verdict === choice.verdict} onChange={() => setVerdict(choice.verdict)}
              />
              {choice.label}
            </label>
            <span id={`verdict-${choice.verdict}`} class="setting-hint">{choice.hint}</span>
          </div>
        ))}
      </fieldset>
      <label class="close-note">
        <span>Note to the agent (optional)</span>
        <textarea rows={3} maxLength={4000} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} />
      </label>
      {activeBatch && <p class="close-warning">The agent has not answered the current batch. It will stop without answering.</p>}
      {openComments > 0 && (
        <p class="close-warning">{openComments === 1 ? '1 open comment was not sent.' : `${openComments} open comments were not sent.`}</p>
      )}
    </Modal>
  );
}
