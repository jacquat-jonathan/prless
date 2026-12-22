import { useEffect, useState } from 'preact/hooks';
import type { HistoryEntry, Workspace } from '../../../../application/workspace';
import { Modal } from './Modal';
import { folderName } from '../view-model';

/** How long typing rests before the search runs. */
const SEARCH_MS = 200;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function save(name: string, type: string, text: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Every review prless holds: search what was said, open one again, or take it out as a file. */
export function HistoryDialog({ workspace, onOpen, onClose }: { workspace: Workspace; onOpen: (entry: HistoryEntry) => void; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason));
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      workspace.history(search).then(
        (found) => { if (!stale) { setEntries(found); setError(null); } },
        (reason: unknown) => { if (!stale) fail(reason); },
      );
    }, search ? SEARCH_MS : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [workspace, search]);
  const download = async (entry: HistoryEntry, format: 'md' | 'json') => {
    try {
      const { review, markdown } = await workspace.exportReview(entry.kind, entry.id);
      const name = `review-${folderName(entry.repoPath)}-${entry.updatedAt.slice(0, 10)}.${format}`;
      if (format === 'md') save(name, 'text/markdown', markdown);
      else save(name, 'application/json', JSON.stringify(review, null, 2));
    } catch (reason) {
      fail(reason);
    }
  };
  return (
    <Modal title="Review history" wide onClose={onClose}>
      <input class="history-search" type="search" aria-label="Search reviews" placeholder="Search comments, files, branches…" data-autofocus
        value={search} onInput={(e) => setSearch((e.target as HTMLInputElement).value)} />
      {error && <div class="banner" role="alert">{error}</div>}
      {entries === null && !error && <div class="empty">Loading…</div>}
      {entries?.length === 0 && <div class="empty">{search ? 'No review matches.' : 'No reviews yet.'}</div>}
      <ul class="history-list">
        {entries?.map((entry) => (
          <li key={`${entry.kind}:${entry.id}`} class="history-entry">
            <div class="history-text">
              <div><strong>{folderName(entry.repoPath)}</strong> {entry.title}</div>
              <div class="setting-hint">
                {[
                  entry.kind === 'agent' ? 'Agent review' : 'Review', new Date(entry.updatedAt).toLocaleDateString([], { dateStyle: 'medium' }),
                  count(entry.comments, 'comment'), entry.unresolved ? `${entry.unresolved} unresolved` : null,
                  entry.closed ? (entry.verdict === 'dismissed' || !entry.verdict ? 'closed' : 'approved') : null,
                ].filter(Boolean).join(' · ')}
              </div>
              {entry.match && <div class="history-match">{entry.match}</div>}
            </div>
            <button aria-label={`Open ${entry.title}`} title={entry.kind === 'classic' && entry.branch ? `Shows its comments while ${entry.branch} is checked out` : undefined} onClick={() => onOpen(entry)}>Open</button>
            <button class="quiet" aria-label={`Export ${entry.title} as Markdown`} onClick={() => void download(entry, 'md')}>Markdown</button>
            <button class="quiet" aria-label={`Export ${entry.title} as JSON`} onClick={() => void download(entry, 'json')}>JSON</button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
