import { useEffect } from 'preact/hooks';
import type { Query, StackLayer } from '../../../../application/review-model';
import { typing } from '../commands';

/** A layer keeps the current scope: uncommitted changes against its commit, or its PR range. */
function layerQuery(mode: Query['mode'], layer: StackLayer): Query {
  return mode === 'uncommitted'
    ? { mode: 'uncommitted', head: layer.name }
    : { mode: 'branch', base: layer.base, head: layer.name };
}

export function StackBar(props: {
  layers: StackLayer[];
  defaultBase: string | null;
  query: Query;
  onQuery: (q: Query) => void;
  /** Locks the stack, for example while an agent works on a batch. */
  disabled?: boolean;
  lockedReason?: string;
}) {
  const { layers, defaultBase, query, onQuery, disabled = false, lockedReason } = props;
  // A layer's PR range must match its base too: the full stack also ends at the top layer, from the trunk.
  const activeIdx = !query.head
    ? -1
    : layers.findIndex((l) => l.name === query.head && (query.mode === 'uncommitted' || l.base === query.base));
  // The whole stack ends at its top layer. Without a head the review runs to the working tree, which is
  // the same range when the top layer is checked out, and keeps its uncommitted changes in view.
  const top = layers[layers.length - 1];
  const fullStack: Query | null = defaultBase && top
    ? (top.current ? { mode: 'branch', base: defaultBase } : { mode: 'branch', base: defaultBase, head: top.name })
    : null;
  const isFullStack = !!fullStack && query.mode === 'branch' && query.base === fullStack.base && query.head === fullStack.head;

  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || typing(e)) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const start = activeIdx >= 0 ? activeIdx : layers.findIndex((l) => l.current);
      const nextIdx = Math.max(0, Math.min(layers.length - 1, (start >= 0 ? start : 0) + delta));
      const layer = layers[nextIdx];
      if (nextIdx === activeIdx) return;
      if (layer) onQuery(layerQuery(query.mode, layer));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [layers, activeIdx, onQuery, query.mode, disabled]);

  return (
    <div class="stack-bar" role="navigation" aria-label="PR stack">
      <span class="stack-label">Stack</span>
      {defaultBase && <span class="stack-trunk">{defaultBase}</span>}
      {layers.map((layer, i) => {
        const active = i === activeIdx;
        return (
          <button
            key={layer.name}
            type="button"
            class={`stack-step${active ? ' on' : ''}${layer.current ? ' current' : ''}`}
            aria-current={active ? 'step' : undefined}
            disabled={disabled}
            title={disabled && lockedReason ? lockedReason : `Review ${layer.base}..${layer.name} (${layer.commits} commit${layer.commits === 1 ? '' : 's'})`}
            onClick={() => !disabled && onQuery(layerQuery(query.mode, layer))}
          >
            <span class="stack-index">{i + 1}/{layers.length}</span>
            <span class="stack-name">{layer.name}</span>
            <span class="stack-commits">{layer.commits}c</span>
          </button>
        );
      })}
      {fullStack && (
        <button
          type="button"
          class={`stack-step stack-full${isFullStack ? ' on' : ''}`}
          disabled={disabled}
          title={disabled && lockedReason ? lockedReason : `Review ${fullStack.base}..${top.name}`}
          onClick={() => !disabled && onQuery(fullStack)}
        >
          Full stack
        </button>
      )}
    </div>
  );
}
