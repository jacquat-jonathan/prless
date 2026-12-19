import { useState } from 'preact/hooks';
import { Modal } from './Modal';

function carried(count: number): string {
  if (count === 0) return 'No comments yet: you can write them in the agent review.';
  return count === 1
    ? '1 unresolved comment goes with it and is marked as sent here. Resolved comments stay here.'
    : `${count} unresolved comments go with it and are marked as sent here. Resolved comments stay here.`;
}

/** Starts an agent review of what the classic page shows. On success the tab moves to it, so the dialog stays busy;
 *  a failure is shown and the dialog stays open. */
export function InviteAgentDialog(props: { target: string; count: number; onInvite: () => Promise<string | null>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const failure = await props.onInvite();
    if (failure === null) return;
    setError(failure);
    setBusy(false);
  };
  return (
    <Modal
      title="Invite an agent"
      onClose={props.onClose}
      footer={
        <>
          <span class="spacer" />
          <button disabled={busy} onClick={props.onClose}>Cancel</button>
          <button class="primary" data-autofocus disabled={busy} onClick={() => void start()}>
            {busy ? 'Starting…' : 'Start agent review'}
          </button>
        </>
      }
    >
      <p class="help-text">
        Start an agent review of {props.target} in this checkout. Your AI agent joins it, gets your comments when you click Send to agent, and replies on each thread.
      </p>
      <p class="help-text">{carried(props.count)}</p>
      {error && <p class="invite-error" role="alert">{error}</p>}
    </Modal>
  );
}
