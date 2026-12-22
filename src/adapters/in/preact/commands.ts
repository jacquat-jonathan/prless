import { useEffect, useRef } from 'preact/hooks';
import type { FileDiff } from '../../../domain/types';
import type { RepoInfo } from '../../../application/review-model';
import type { PaletteItem } from './components/CommandPalette';
import { currentFileSection, fileIndex, jumpToComment, jumpToFile, jumpToFileIndex } from './navigation';

export type CommandGroup = 'Navigate' | 'Review' | 'View';

export type Command = {
  id: string;
  title: string;
  group: CommandGroup;
  /** The key that runs it, as KeyboardEvent.key reports it. */
  key?: string;
  /** The key is pressed with Cmd (macOS) or Ctrl, and then works while typing in a field too. */
  mod?: boolean;
  run: () => void;
  /** False when it cannot run right now (nothing to copy, no diff yet…). */
  enabled: boolean;
};

export type CommandDeps = {
  files: FileDiff[];
  viewed: Record<string, string>;
  setViewed: (file: FileDiff, viewed: boolean) => void;
  canComment: boolean;
  openGeneralComment: () => void;
  /** Null when copying is not available (agent reviews). */
  openPrompt: (() => void) | null;
  /** Null when not in an active agent review or a batch is already in flight. */
  sendToAgent?: (() => void) | null;
  openCount: number;
  openSettings: () => void;
  openShortcuts: () => void;
  openPalette: () => void;
  toggleLayout: () => void;
  toggleSidebar?: () => void;
  pickBase?: (() => void) | null;
  /** Undefined where the review can never show one; null when there is no round to show and none is shown. In a
   *  classic review it is what changed since the last look instead. */
  toggleRound?: (() => void) | null;
  roundTitle?: string;
  openHistory?: () => void;
  pickCommits?: (() => void) | null;
  toggleWhitespace?: () => void;
  refresh: () => void;
};

/** The file the reviewer is reading, if the diff is on screen. */
function currentFile(files: FileDiff[]): FileDiff | undefined {
  const section = currentFileSection();
  return section ? files[fileIndex(section)] : undefined;
}

export function buildCommands(d: CommandDeps): Command[] {
  const hasFiles = d.files.length > 0;
  return [
    { id: 'next-file', title: 'Next file', group: 'Navigate', key: 'j', enabled: hasFiles, run: () => jumpToFile(1) },
    { id: 'prev-file', title: 'Previous file', group: 'Navigate', key: 'k', enabled: hasFiles, run: () => jumpToFile(-1) },
    { id: 'next-comment', title: 'Next comment', group: 'Navigate', key: 'n', enabled: true, run: () => jumpToComment(1) },
    { id: 'prev-comment', title: 'Previous comment', group: 'Navigate', key: 'p', enabled: true, run: () => jumpToComment(-1) },
    {
      id: 'filter-files', title: 'Filter files', group: 'Navigate', key: '/', enabled: true,
      run: () => document.querySelector<HTMLInputElement>('.file-filter input')?.focus(),
    },
    {
      id: 'toggle-viewed', title: 'Mark the current file as viewed / not viewed', group: 'Review', key: 'v', enabled: hasFiles,
      run: () => {
        const file = currentFile(d.files);
        if (file) d.setViewed(file, d.viewed[file.path] !== file.hash);
      },
    },
    {
      id: 'toggle-diff', title: 'Show / hide the current file\'s diff', group: 'Review', key: 'o', enabled: hasFiles,
      run: () => currentFileSection()?.querySelector<HTMLButtonElement>('.toggle-diff')?.click(),
    },
    { id: 'general-comment', title: 'Write a general comment', group: 'Review', key: 'c', enabled: d.canComment, run: d.openGeneralComment },
    {
      id: 'reply-comment', title: 'Reply to a comment', group: 'Review', key: 'a', enabled: d.canComment,
      run: () => {
        const box = document.querySelector<HTMLTextAreaElement>('.reply-box textarea');
        if (box) {
          box.focus();
          box.scrollIntoView({ block: 'nearest' });
          return;
        }
        const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('.comment .meta button'))
          .find((b) => b.textContent?.trim() === 'Reply');
        btn?.click();
      },
    },
    ...(d.sendToAgent !== undefined ? [{
      id: 'send-agent', title: `Send to agent (${d.openCount})`, group: 'Review' as const, key: 's',
      enabled: !!d.sendToAgent && d.openCount > 0, run: () => d.sendToAgent?.(),
    }] : []),
    {
      id: 'copy-prompt', title: `Preview and copy the prompt (${d.openCount})`, group: 'Review', key: 'y',
      enabled: !!d.openPrompt && d.openCount > 0, run: () => d.openPrompt?.(),
    },
    ...(d.toggleRound !== undefined ? [{
      id: 'round-changes', title: d.roundTitle ?? 'Show the latest round\'s changes / back to all changes', group: 'Review' as const, key: 'd',
      enabled: !!d.toggleRound, run: () => d.toggleRound?.(),
    }] : []),
    { id: 'refresh', title: 'Refresh the diff', group: 'Review', key: 'r', enabled: true, run: d.refresh },
    { id: 'toggle-layout', title: 'Switch between unified and split', group: 'View', key: 'l', enabled: true, run: d.toggleLayout },
    ...(d.toggleSidebar ? [{ id: 'toggle-sidebar', title: 'Show / hide the file sidebar', group: 'View' as const, key: '[', enabled: true, run: d.toggleSidebar }] : []),
    ...(d.pickBase !== undefined ? [{ id: 'pick-base', title: 'Pick base branch', group: 'Navigate' as const, key: 'b', enabled: !!d.pickBase, run: () => d.pickBase?.() }] : []),
    ...(d.pickCommits !== undefined ? [{ id: 'commits', title: 'Review by commit', group: 'Navigate' as const, key: 'm', enabled: !!d.pickCommits, run: () => d.pickCommits?.() }] : []),
    ...(d.openHistory ? [{ id: 'history', title: 'Open the review history', group: 'Navigate' as const, key: 'h', enabled: true, run: d.openHistory }] : []),
    ...(d.toggleWhitespace ? [{ id: 'toggle-whitespace', title: 'Ignore / show whitespace changes', group: 'View' as const, key: 'w', enabled: true, run: d.toggleWhitespace }] : []),
    { id: 'settings', title: 'Open settings', group: 'View', key: ',', enabled: true, run: d.openSettings },
    { id: 'shortcuts', title: 'Show keyboard shortcuts', group: 'View', key: '?', enabled: true, run: d.openShortcuts },
    { id: 'palette', title: 'Open the command palette', group: 'View', key: 'k', mod: true, enabled: true, run: d.openPalette },
  ];
}

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** How a command's key is written for this platform: "j", "⌘K" or "Ctrl+K". */
export function keyLabel(command: Command): string {
  if (!command.key) return '';
  if (!command.mod) return command.key;
  return `${isMac() ? '⌘' : 'Ctrl+'}${command.key.toUpperCase()}`;
}

/** Everything the command palette can find: the commands that can run now, each file, and the other repositories. */
export function paletteItems(commands: Command[], files: FileDiff[], repos: { list: RepoInfo[]; current: string | null; switchTo: (id: string) => void } | null, reviews: PaletteItem[] = []): PaletteItem[] {
  return [
    ...commands
      .filter((c) => c.enabled && c.id !== 'palette')
      .map((c) => ({ id: `command:${c.id}`, label: c.title, hint: keyLabel(c), run: c.run })),
    ...reviews,
    ...files.map((f, i) => ({ id: `file:${f.path}`, label: f.path, hint: 'File', run: () => jumpToFileIndex(i) })),
    ...(repos?.list ?? [])
      .filter((r) => r.id !== repos!.current)
      .map((r) => ({ id: `repo:${r.id}`, label: `Switch to ${r.name}`, hint: 'Repository', run: () => repos!.switchTo(r.id) })),
  ];
}

/** True while the key goes to a text field, where page shortcuts must not fire. */
export const typing = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};

/** Run a command when its key is pressed anywhere on the page. */
export function useShortcuts(commands: Command[]): void {
  const latestRef = useRef(commands);
  useEffect(() => {
    latestRef.current = commands;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open dialog keeps the keys for itself, and so does a field being typed in, except for Cmd/Ctrl keys.
      if (e.defaultPrevented || e.altKey || document.querySelector('.modal-backdrop')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod && typing(e)) return;
      const command = latestRef.current.find((c) => c.key === e.key && !!c.mod === mod);
      if (!command?.enabled) return;
      e.preventDefault();
      command.run();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}
