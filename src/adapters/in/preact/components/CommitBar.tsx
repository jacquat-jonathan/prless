import { useEffect, useState } from 'preact/hooks';
import type { Commit } from '../../../../application/review-model';
import { Modal } from './Modal';

/** The commits a review is narrowed to: positions in the list, newest first, `first` being the newest one shown. */
export type CommitRange = { commits: Commit[]; first: number; last: number };

const short = (sha: string) => sha.slice(0, 10);

/** Picks one commit, or a range with a shift-click. */
export function CommitDialog({ load, ...props }: { load: () => Promise<Commit[]>; onPick: (range: CommitRange) => void; onClose: () => void }) {
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null);
  useEffect(() => {
    let closed = false;
    void load().then((found) => { if (!closed) setCommits(found); });
    return () => { closed = true; };
  }, [load]);
  const first = picked && Math.min(picked.from, picked.to);
  const last = picked && Math.max(picked.from, picked.to);
  const show = () => {
    if (commits && first !== null && last !== null) props.onPick({ commits, first, last });
  };
  return (
    <Modal
      title="Review by commit"
      wide
      onClose={props.onClose}
      footer={
        <>
          <span class="setting-hint">Click a commit; shift-click another for a range.</span>
          <span class="spacer" />
          <button onClick={props.onClose}>Cancel</button>
          <button class="primary" disabled={!picked} onClick={show}>
            {first !== last ? `Show ${last! - first! + 1} commits` : 'Show commit'}
          </button>
        </>
      }
    >
      {commits === null && <div class="empty">Loading commits…</div>}
      {commits?.length === 0 && <div class="empty">No commits to show.</div>}
      <div class="commit-list" role="listbox" aria-label="Commits" aria-multiselectable="true">
        {commits?.map((commit, i) => (
          <button
            key={commit.sha}
            type="button"
            role="option"
            aria-selected={first !== null && i >= first && i <= last!}
            class="commit"
            // A diff needs something to compare with, which the first commit of a history has not.
            disabled={commit.parent === null}
            title={commit.parent === null ? 'The first commit has no earlier one to compare with' : undefined}
            onClick={(e) => setPicked(e.shiftKey && picked ? { from: picked.from, to: i } : { from: i, to: i })}
          >
            <span class="commit-subject">{commit.subject}</span>
            <span class="commit-meta">{short(commit.sha)} · {commit.author} · {new Date(commit.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** Stands in for the compare controls while commits are shown: which ones, the next and previous, and the way back. */
export function CommitBar({ range, onMove, onBack }: { range: CommitRange; onMove: (range: CommitRange) => void; onBack: () => void }) {
  const { commits, first, last } = range;
  const single = first === last;
  const step = (i: number) => onMove({ commits, first: i, last: i });
  // Newest first: the next commit in the order they were made is the one before in the list.
  const position = commits.length - first;
  return (
    <>
      <span class="commit-bar" title={commits[first].subject}>
        <strong>{single ? `Commit ${position} of ${commits.length}` : `Commits ${commits.length - last}–${position} of ${commits.length}`}</strong>
        <span class="commit-subject">{single ? `${short(commits[first].sha)} ${commits[first].subject}` : `${short(commits[last].sha)}…${short(commits[first].sha)}`}</span>
      </span>
      <button aria-label="Previous commit" title="The commit before" disabled={!commits[last + 1]?.parent} onClick={() => step(last + 1)}>←</button>
      <button aria-label="Next commit" title="The commit after" disabled={first === 0} onClick={() => step(first - 1)}>→</button>
      <button onClick={onBack}>Leave commits</button>
    </>
  );
}
