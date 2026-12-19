import { useEffect, useState } from 'preact/hooks';
import { invitationCommand, invitationMessage } from '../../../../application/session';

/** How long a copy button says Copied. */
const COPIED_MS = 2000;

function CopyButton(props: { label: string; text: string; onCopy: (text: string) => Promise<boolean> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return <button onClick={() => void props.onCopy(props.text).then(setCopied)}>{copied ? 'Copied' : props.label}</button>;
}

/** Shown in an agent review no agent has joined yet: what to give the agent, and a way to call it off. */
export function InvitationPanel(props: { invitation: string | null; busy: boolean; onCopy: (text: string) => Promise<boolean>; onCancel: () => void }) {
  const { invitation } = props;
  return (
    <section class="banner invite" aria-label="Invite an agent">
      <h2>Waiting for an agent to join</h2>
      {invitation ? (
        <>
          <p>Paste this to your AI agent, working in this repository. The invitation works once.</p>
          <pre class="invite-message">{invitationMessage(invitation)}</pre>
          <div class="invite-actions">
            <CopyButton label="Copy message" text={invitationMessage(invitation)} onCopy={props.onCopy} />
            <CopyButton label="Copy command" text={invitationCommand(invitation)} onCopy={props.onCopy} />
            <span class="spacer" />
            <button disabled={props.busy} onClick={props.onCancel}>Cancel invitation</button>
          </div>
        </>
      ) : (
        <>
          <p>The invitation is shown in the tab that started this review. If it is lost, cancel and invite again from the classic review.</p>
          <div class="invite-actions">
            <span class="spacer" />
            <button disabled={props.busy} onClick={props.onCancel}>Cancel invitation</button>
          </div>
        </>
      )}
    </section>
  );
}
