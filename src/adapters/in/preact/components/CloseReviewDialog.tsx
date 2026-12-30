import { useState } from 'preact/hooks';
import type { Verdict } from '../../../../domain/types';
import { Modal } from './Modal';

/** The ways to close an agent review, as the top bar lists them. */
export const CLOSE_CHOICES: { verdict: Verdict; label: string; hint: string }[] = [
  { verdict: 'approved', label: 'Approve', hint: 'The work is done. The agent leaves the changes as they are.' },
  { verdict: 'approved-commit', label: 'Approve and ask the agent to commit', hint: 'The agent commits the reviewed changes, then stops.' },
  { verdict: 'dismissed', label: 'Close without approving', hint: 'The agent stops. Nothing is committed.' },
];

/** Confirms closing an agent review with the verdict picked in the top bar, which the waiting agent receives with the note. */
export function CloseReviewDialog(props: {
  verdict: Verdict;
  /** Whether a batch is out that the agent has not answered. */
  activeBatch: boolean;
  openComments: number;
  busy?: boolean;
  /** Resolves false when closing failed: the dialog then stays open with its choice. */
  onCloseReview: (verdict: Verdict, note: string | undefined) => Promise<boolean>;
  onClose: () => void;
}) {
  const { verdict, activeBatch, openComments, busy = false, onCloseReview, onClose } = props;
  const { label, hint } = CLOSE_CHOICES.find((choice) => choice.verdict === verdict)!;
  const [note, setNote] = useState('');
  const submit = () => {
    void onCloseReview(verdict, note.trim() ? note : undefined).then((closed) => {
      if (closed) onClose();
    });
  };
  return (
    <Modal
      title={label}
      onClose={onClose}
      footer={
        <>
          <span class="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="button" class="primary" disabled={busy} onClick={submit}>Close review</button>
        </>
      }
    >
      <p class="close-hint">{hint}</p>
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
