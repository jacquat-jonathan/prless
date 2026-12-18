import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { FileDiff, Line } from '../../../../domain/types';
import { gapLines, hunkGaps, type Gap } from '../hiddenLines';
import { useReview } from '../review-context';
import { Icon } from './Icon';

type Shown = { hash: string; lines: string[] | null; open: number[]; loading: number | null };

/** The "Show N hidden lines" rows of a file. Returns a function that renders the gap before hunk `before`:
 *  a button, or, once opened, the hidden lines drawn by the caller's layout. The file is read once, on the
 *  first click, and forgotten when the file changes. */
export function useHiddenLines(file: FileDiff) {
  const ctx = useReview();
  const fresh: Shown = { hash: file.hash, lines: null, open: [], loading: null };
  const [stored, setShown] = useState<Shown>(fresh);
  const shown = stored.hash === file.hash ? stored : fresh;
  const gaps = ctx.loadLines ? hunkGaps(file) : [];
  const current = (prev: Shown) => (prev.hash === file.hash ? prev : fresh);

  const expand = async (gap: Gap) => {
    let lines = shown.lines;
    if (!lines) {
      setShown((prev) => ({ ...current(prev), loading: gap.before }));
      lines = await ctx.loadLines!(file.path);
    }
    const read = lines;
    setShown((prev) => {
      const now = current(prev);
      if (!read) return { ...now, loading: null };
      return { ...now, lines: read, open: [...now.open, gap.before], loading: null };
    });
  };

  return (before: number, rows: (lines: Line[]) => ComponentChildren) => {
    const gap = gaps.find((g) => g.before === before);
    if (!gap) return null;
    if (shown.lines && shown.open.includes(before)) return rows(gapLines(gap, shown.lines));
    const count = gap.count ?? (shown.lines ? Math.max(0, shown.lines.length - gap.newStart + 1) : null);
    if (count === 0) return null;
    const loading = shown.loading === before;
    return (
      <button class="expand-gap" disabled={loading} onClick={() => void expand(gap)}>
        <Icon name="expand" size={14} />
        {loading ? 'Loading…' : count === null ? 'Show the rest of the file' : `Show ${count} hidden line${count === 1 ? '' : 's'}`}
      </button>
    );
  };
}
