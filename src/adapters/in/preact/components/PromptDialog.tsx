import { useState } from 'preact/hooks';
import { Modal } from './Modal';

/** Shows the prompt before it is copied. Copying marks the comments as sent, so it only happens on the button. */
export function PromptDialog(props: { text: string; count: number; onCopy: () => Promise<boolean>; onClose: () => void; onEditTemplate?: () => void }) {
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    const ok = await props.onCopy();
    setBusy(false);
    if (ok) props.onClose();
  };
  const lines = props.text.split('\n').length;
  if (props.count === 0)
    return (
      <Modal title="Prompt preview" onClose={props.onClose} footer={<><span class="spacer" /><button data-autofocus onClick={props.onClose}>Close</button></>}>
        <p class="help-text">No open comments yet. Hover a line and click + to add one; the open comments become the prompt you copy here.</p>
      </Modal>
    );
  return (
    <Modal
      title="Prompt preview"
      wide
      onClose={props.onClose}
      footer={
        <>
          <span class="modal-note">
            {props.count} comment{props.count === 1 ? '' : 's'} · {lines} line{lines === 1 ? '' : 's'} · copying marks them as sent
          </span>
          <span class="spacer" />
          {props.onEditTemplate && <button class="quiet" onClick={props.onEditTemplate}>Edit prompt settings</button>}
          <button onClick={props.onClose}>Cancel</button>
          <button class="primary" data-autofocus disabled={busy} onClick={() => void copy()}>
            {busy ? 'Copying…' : 'Copy to clipboard'}
          </button>
        </>
      }
    >
      <pre class="prompt-preview" tabIndex={0} aria-label="Prompt">{props.text}</pre>
    </Modal>
  );
}
