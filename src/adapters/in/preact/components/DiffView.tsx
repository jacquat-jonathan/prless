import type { FileDiff } from '../../../../domain/types';
import type { Layout } from '../settings';
import { SplitFile } from './SplitFile';
import { UnifiedFile } from './UnifiedFile';

export type { Layout };

/** How a file's "viewed" checkbox reads and changes. Without it the files have no checkbox. */
export type ViewedProps = { viewed: Record<string, string>; onViewed: (file: FileDiff, viewed: boolean) => void; collapseViewed: boolean };

export function DiffView({ files, layout, viewedState }: { files: FileDiff[]; layout: Layout; viewedState?: ViewedProps }) {
  if (files.length === 0) return <div class="empty">No changes to review.</div>;
  return (
    <>
      {files.map((f, i) => (
        layout === 'split'
          ? <SplitFile key={f.path} file={f} index={i} viewedState={viewedState} />
          : <UnifiedFile key={f.path} file={f} index={i} viewedState={viewedState} />
      ))}
    </>
  );
}
