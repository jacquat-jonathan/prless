import { useEffect, useState } from 'preact/hooks';
import { EDITORS, type EditorChoice } from './editor';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type Layout = 'unified' | 'split';
export type FileListMode = 'tree' | 'flat';

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 600;
export const SIDEBAR_DEFAULT = 300;
export const MAX_RECENT_BASES = 5;

export function clampSidebarWidth(width: number, viewportWidth?: number): number {
  const max = viewportWidth ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(viewportWidth * 0.5))) : SIDEBAR_MAX;
  return Math.max(SIDEBAR_MIN, Math.min(max, Math.round(width)));
}

export function recordRecentBase(recent: string[], base: string): string[] {
  if (!base) return recent;
  return [base, ...recent.filter((b) => b !== base)].slice(0, MAX_RECENT_BASES);
}

export type Settings = {
  theme: ThemeChoice;
  layout: Layout;
  /** Code size in pixels. */
  fontSize: number;
  tabSize: number;
  wrap: boolean;
  highlight: boolean;
  collapseViewed: boolean;
  /** Leave viewed files out of the sidebar. */
  hideViewed: boolean;
  /** Width of the file sidebar in pixels. */
  sidebarWidth: number;
  /** Hide the file sidebar completely. */
  sidebarCollapsed: boolean;
  /** Show files as a nested tree or a flat folder-grouped list. */
  fileListMode: FileListMode;
  /** Recently picked base branches. */
  recentBases: string[];
  /** Added before and after every prompt. */
  promptBefore: string;
  promptAfter: string;
  /** Quote the commented code in the prompt. */
  promptCode: boolean;
  /** Show the confirmation modal before sending open comments to the agent. */
  confirmSendToAgent: boolean;
  /** Mark the tab title, and notify once allowed, when the agent answers while the page is not in front. */
  notifyOnAnswer: boolean;
  /** Show new agent reviews in this tab instead of letting each open one of its own. */
  openInThisTab: boolean;
  /** Show lines that changed in whitespace only as unchanged. */
  ignoreWhitespace: boolean;
  /** The editor that file and line links open. */
  editor: EditorChoice;
  /** The link for an editor not listed, with {path} and {line}. */
  editorTemplate: string;
};

export const FONT_SIZES = [10, 11, 12, 13, 14, 15] as const;
const FONT_SIZE_MAX = Math.max(...FONT_SIZES);
export const TAB_SIZES = [2, 4, 8] as const;

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  layout: 'unified',
  fontSize: 12,
  tabSize: 4,
  wrap: false,
  highlight: true,
  collapseViewed: true,
  hideViewed: false,
  sidebarWidth: SIDEBAR_DEFAULT,
  sidebarCollapsed: false,
  fileListMode: 'tree',
  recentBases: [],
  promptBefore: '',
  promptAfter: '',
  promptCode: true,
  confirmSendToAgent: true,
  notifyOnAnswer: true,
  openInThisTab: true,
  ignoreWhitespace: false,
  editor: 'none',
  editorTemplate: '',
};

const KEY = 'reviewer.settings';
// index.html reads this one before first paint, so the page never flashes the wrong theme.
const THEME_KEY = 'reviewer.theme';
const LEGACY_LAYOUT_KEY = 'reviewer.layout';

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const oneOf = <T>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;
const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);

const numberIn = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? clampSidebarWidth(value) : fallback;
const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, MAX_RECENT_BASES) : [];

export const promptOptions = (s: Settings) => ({ before: s.promptBefore, after: s.promptAfter, includeCode: s.promptCode });

/** Saved settings, each one checked on its own so a bad or missing value falls back to its default.
 *  Choices saved before the settings panel existed (theme, layout) are picked up too. */
export function loadSettings(): Settings {
  let saved: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(read(KEY) ?? '{}');
    if (parsed && typeof parsed === 'object') saved = parsed as Record<string, unknown>;
  } catch {
    /* corrupt: use the defaults */
  }
  const d = DEFAULT_SETTINGS;
  return {
    theme: oneOf(read(THEME_KEY), ['light', 'dark'] as const, 'system'),
    layout: oneOf(saved.layout ?? read(LEGACY_LAYOUT_KEY), ['unified', 'split'] as const, d.layout),
    fontSize: oneOf(typeof saved.fontSize === 'number' ? Math.min(saved.fontSize, FONT_SIZE_MAX) : undefined, FONT_SIZES, d.fontSize as (typeof FONT_SIZES)[number]),
    tabSize: oneOf(saved.tabSize, TAB_SIZES, d.tabSize as (typeof TAB_SIZES)[number]),
    wrap: bool(saved.wrap, d.wrap),
    highlight: bool(saved.highlight, d.highlight),
    collapseViewed: bool(saved.collapseViewed, d.collapseViewed),
    hideViewed: bool(saved.hideViewed, d.hideViewed),
    sidebarWidth: numberIn(saved.sidebarWidth, d.sidebarWidth),
    sidebarCollapsed: bool(saved.sidebarCollapsed, d.sidebarCollapsed),
    fileListMode: oneOf(saved.fileListMode, ['tree', 'flat'] as const, d.fileListMode),
    recentBases: stringList(saved.recentBases),
    promptBefore: text(saved.promptBefore, d.promptBefore),
    promptAfter: text(saved.promptAfter, d.promptAfter),
    promptCode: bool(saved.promptCode, d.promptCode),
    confirmSendToAgent: bool(saved.confirmSendToAgent, d.confirmSendToAgent),
    notifyOnAnswer: bool(saved.notifyOnAnswer, d.notifyOnAnswer),
    openInThisTab: bool(saved.openInThisTab, d.openInThisTab),
    ignoreWhitespace: bool(saved.ignoreWhitespace, d.ignoreWhitespace),
    editor: oneOf(saved.editor, EDITORS.map(([choice]) => choice), d.editor),
    editorTemplate: text(saved.editorTemplate, d.editorTemplate),
  };
}

export function saveSettings(settings: Settings): void {
  try {
    const { theme, ...rest } = settings;
    localStorage.setItem(KEY, JSON.stringify(rest));
    if (theme === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* private mode: the settings apply but are not remembered */
  }
}

const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

export function resolvedTheme(choice: ThemeChoice): 'light' | 'dark' {
  if (choice !== 'system') return choice;
  return systemDark() ? 'dark' : 'light';
}

/** Put the settings on the root element, where theme.css reads them. */
export function applySettings(settings: Settings, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = resolvedTheme(settings.theme);
  root.dataset.wrap = settings.wrap ? 'on' : 'off';
  root.dataset.highlight = settings.highlight ? 'on' : 'off';
  root.dataset.sidebar = settings.sidebarCollapsed ? 'collapsed' : 'open';
  root.style.setProperty('--code-size', `${settings.fontSize}px`);
  root.style.setProperty('--tab-size', String(settings.tabSize));
  root.style.setProperty('--sidebar-w', `${clampSidebarWidth(settings.sidebarWidth)}px`);
}

export function useSettings(): [Settings, (change: Partial<Settings>) => void] {
  const [settings, setSettings] = useState(loadSettings);
  useEffect(() => {
    applySettings(settings);
    if (settings.theme !== 'system' || typeof matchMedia !== 'function') return;
    // Following the system: switch along with it while the page is open.
    const query = matchMedia('(prefers-color-scheme: dark)');
    const follow = () => applySettings(settings);
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, [settings]);
  const update = (change: Partial<Settings>) =>
    setSettings((current) => {
      const next = { ...current, ...change };
      saveSettings(next);
      return next;
    });
  return [settings, update];
}
