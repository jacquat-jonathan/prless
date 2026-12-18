import { useMemo, useState } from 'preact/hooks';
import type { Comment } from '../../../../domain/types';
import { Modal } from './Modal';

function commentGroup(c: Comment): string {
  if (c.scope === 'overall') return 'General';
  if (c.scope === 'file') return c.path ?? 'Unplaced';
  return c.anchor?.path ?? 'Unplaced';
}

export function SendBatchDialog(props: {
  comments: Comment[];
  busy?: boolean;
  /** Resolves false when sending failed: the dialog then stays open with its selection. */
  onSend: (ids: string[]) => Promise<boolean | void> | boolean | void;
  onClose: () => void;
}) {
  const { comments, busy = false, onSend, onClose } = props;
  const [selected, setSelected] = useState<Set<string>>(() => new Set(comments.map((c) => c.id)));

  const grouped = useMemo(() => {
    const map = new Map<string, Comment[]>();
    for (const c of comments) {
      const key = commentGroup(c);
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return [...map.entries()];
  }, [comments]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const count = selected.size;

  return (
    <Modal
      title="Send comments to agent"
      onClose={onClose}
      footer={
        <>
          <span class="setting-hint">{count} comment{count === 1 ? '' : 's'} will be sent together as one batch.</span>
          <span class="spacer" />
          <button type="button" onClick={onClose}>Cancel</button>
          <button
            type="button"
            class="primary"
            disabled={busy || count === 0}
            onClick={() => {
              const ids = comments.filter((c) => selected.has(c.id)).map((c) => c.id);
              void Promise.resolve(onSend(ids)).then((sent) => {
                if (sent !== false) onClose();
              });
            }}
          >
            Send batch ({count})
          </button>
        </>
      }
    >
      <div class="batch-list">
        {grouped.map(([group, list]) => (
          <div key={group} class="batch-group">
            <div class="batch-group-title">{group}</div>
            {list.map((c) => (
              <label key={c.id} class="batch-item">
                <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
                <span class="batch-item-text">{c.text}</span>
              </label>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}
