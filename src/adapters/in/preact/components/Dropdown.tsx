import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './Icon';

export type DropdownOption = {
  value: string;
  label: string;
  hint?: string;
  badge?: string;
  /** Listed but not pickable; `title` says why. */
  disabled?: boolean;
  title?: string;
};

export type DropdownGroup = {
  label?: string;
  options: DropdownOption[];
};

function matchesSearch(option: DropdownOption, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = `${option.label} ${option.hint ?? ''}`.toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

export function Dropdown(props: {
  label: string;
  value: string;
  placeholder?: string;
  groups: DropdownGroup[];
  searchable?: boolean;
  searchPlaceholder?: string;
  onChange: (value: string) => void;
  footerAction?: { label: string; onClick: () => void };
  triggerRef?: { current: HTMLButtonElement | null };
  disabled?: boolean;
  /** The trigger's tooltip, such as why it is disabled. */
  title?: string;
  /** Makes it a menu of actions behind an icon instead of a choice: nothing is selected, and the label names the button. */
  icon?: IconName;
}) {
  const menu = !!props.icon;
  const { label, value, placeholder = 'Select…', groups, searchable = false, searchPlaceholder = 'Search…', onChange, footerAction } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const allOptions = useMemo(() => groups.flatMap((g) => g.options), [groups]);
  const selected = allOptions.find((o) => o.value === value);

  const filteredGroups = useMemo(() => {
    if (!searchable || !query.trim()) return groups.filter((g) => g.options.length > 0);
    return groups
      .map((g) => ({ ...g, options: g.options.filter((o) => matchesSearch(o, query)) }))
      .filter((g) => g.options.length > 0);
  }, [groups, searchable, query]);

  const flatVisible = useMemo(() => filteredGroups.flatMap((g) => g.options), [filteredGroups]);
  const indexedGroups = useMemo(() => {
    let offset = 0;
    return filteredGroups.map((group) => {
      const options = group.options.map((opt) => ({ opt, idx: offset++ }));
      return { label: group.label, options };
    });
  }, [filteredGroups]);

  // Reset the search only when the menu opens: options that change while it is open (a refresh) keep what was typed.
  const openMenu = () => {
    if (props.disabled) return;
    setQuery('');
    const idx = allOptions.findIndex((o) => o.value === value);
    setActiveIndex(idx >= 0 ? idx : 0);
    setOpen(true);
  };

  useEffect(() => {
    if (open && searchable) queueMicrotask(() => searchRef.current?.focus());
  }, [open, searchable]);

  useEffect(() => {
    if (activeIndex >= flatVisible.length) setActiveIndex(Math.max(0, flatVisible.length - 1));
  }, [flatVisible.length, activeIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const pick = (val: string) => {
    if (allOptions.find((o) => o.value === val)?.disabled) return;
    setOpen(false);
    onChange(val);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatVisible.length > 0) setActiveIndex((i) => (i + 1) % flatVisible.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatVisible.length > 0) setActiveIndex((i) => (i - 1 + flatVisible.length) % flatVisible.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = flatVisible[activeIndex];
      if (target) pick(target.value);
    }
  };

  return (
    <div class="dropdown" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={props.triggerRef}
        type="button"
        class="dropdown-trigger"
        role={menu ? undefined : 'combobox'}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup={menu ? 'menu' : 'listbox'}
        aria-controls={open ? listId : undefined}
        disabled={props.disabled}
        title={props.title}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        {props.icon ? <Icon name={props.icon} /> : <span class="dropdown-value">{selected?.label ?? (value || placeholder)}</span>}
        <Icon name="chevron" size={14} />
      </button>
      {open && (
        <div class="dropdown-menu">
          {searchable && (
            <div class="dropdown-search">
              <Icon name="search" size={14} />
              <input
                ref={searchRef}
                type="search"
                aria-label={`Search ${label}`}
                placeholder={searchPlaceholder}
                value={query}
                onInput={(e) => {
                  setQuery((e.target as HTMLInputElement).value);
                  setActiveIndex(0);
                }}
              />
            </div>
          )}
          <div id={listId} class="dropdown-list" role={menu ? 'menu' : 'listbox'} aria-label={label}>
            {flatVisible.length === 0 ? (
              <div class="dropdown-empty">No matches</div>
            ) : (
              indexedGroups.map((group, gi) => (
                <div key={group.label ?? gi} class="dropdown-group">
                  {group.label && <div class="dropdown-group-label">{group.label}</div>}
                  {group.options.map(({ opt, idx }) => {
                    const isSelected = opt.value === value;
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={`${group.label ?? ''}:${opt.value}`}
                        type="button"
                        role={menu ? 'menuitem' : 'option'}
                        aria-selected={menu ? undefined : isSelected}
                        disabled={opt.disabled}
                        title={opt.title}
                        class={`dropdown-option${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => pick(opt.value)}
                      >
                        <span class="dropdown-option-main">
                          <span class="dropdown-option-label">{opt.label}</span>
                          {opt.hint && <span class="dropdown-option-hint">{opt.hint}</span>}
                        </span>
                        {opt.badge && <span class="dropdown-option-badge">{opt.badge}</span>}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
          {footerAction && (
            <div class="dropdown-footer">
              <button
                type="button"
                class="dropdown-footer-btn"
                onClick={() => {
                  setOpen(false);
                  footerAction.onClick();
                }}
              >
                {footerAction.label}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
