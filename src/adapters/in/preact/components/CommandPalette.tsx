import { useLayoutEffect, useRef, useState } from 'preact/hooks';

export type PaletteItem = {
  id: string;
  label: string;
  /** What kind of entry it is, shown on the right: a key, "File", "Repo"… */
  hint?: string;
  run: () => void;
};

/** Fuzzy match: the query's letters appear in order in the text, ignoring case. Higher scores for
 *  letters that follow each other or start a word; null when the text does not match at all. */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const t = text.toLowerCase();
  let score = 0;
  let at = 0;
  let previous = -2;
  for (const ch of q) {
    const found = t.indexOf(ch, at);
    if (found < 0) return null;
    if (found === previous + 1) score += 3;
    if (found === 0 || /[\s/._-]/.test(t[found - 1])) score += 2;
    score += 1;
    previous = found;
    at = found + 1;
  }
  return score - t.length / 100; // among equals, the shorter text first
}

export function rankItems(items: PaletteItem[], query: string, limit = 50): PaletteItem[] {
  if (!query.trim()) return items.slice(0, limit);
  return items
    .map((item, order) => ({ item, order, score: fuzzyScore(query, item.label) }))
    .filter((r): r is { item: PaletteItem; order: number; score: number } => r.score !== null)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((r) => r.item);
}

/** Search every command, file and repository, and run the chosen one. */
export function CommandPalette(props: { items: PaletteItem[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const shown = rankItems(props.items, query);
  const current = Math.min(active, Math.max(0, shown.length - 1));
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const input = inputRef.current;
    input?.focus();
    return () => {
      // Give focus back, unless the chosen entry moved it elsewhere (such as the file filter).
      if (document.activeElement === input) before?.focus?.();
    };
  }, []);
  useLayoutEffect(() => {
    listRef.current?.children[current]?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    props.onClose();
    item.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && shown.length) {
      e.preventDefault();
      setActive((current + step + shown.length) % shown.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(shown[current]);
    } else if (e.key === 'Escape' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      props.onClose();
    }
  };
  return (
    <div class="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          ref={inputRef}
          class="palette-input"
          placeholder="Type a command, a file or a repository…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={shown.length ? `palette-${current}` : undefined}
          value={query}
          onInput={(e) => {
            setQuery((e.target as HTMLInputElement).value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <ul id="palette-list" class="palette-list" role="listbox" ref={listRef}>
          {shown.map((item, i) => (
            <li
              key={item.id}
              id={`palette-${i}`}
              role="option"
              aria-selected={i === current}
              class={i === current ? 'on' : ''}
              onMouseMove={() => i !== current && setActive(i)}
              onClick={() => choose(item)}
            >
              <span class="palette-label">{item.label}</span>
              {item.hint && <span class="palette-hint">{item.hint}</span>}
            </li>
          ))}
          {shown.length === 0 && <li class="palette-empty">Nothing matches.</li>}
        </ul>
      </div>
    </div>
  );
}
