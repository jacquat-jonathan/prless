// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import type { FileDiff } from '../../src/domain/types';
import { buildCommands, useShortcuts, type Command, type CommandDeps } from '../../src/adapters/in/preact/commands';
import { currentFileSection, jumpToComment, jumpToFile } from '../../src/adapters/in/preact/navigation';
import { ShortcutsDialog } from '../../src/adapters/in/preact/components/ShortcutsDialog';

const scrolled: string[] = [];
/** Lay out elements at the given viewport tops (jsdom has no layout). */
function place(el: HTMLElement, top: number) {
  el.getBoundingClientRect = () => ({ top } as DOMRect);
  el.scrollIntoView = (opts) => { scrolled.push(`${el.id || el.textContent}:${(opts as ScrollIntoViewOptions).block}`); };
  return el;
}
function page(fileTops: number[], commentTops: number[] = []) {
  document.body.innerHTML = '';
  fileTops.forEach((t, i) => {
    const s = document.createElement('section');
    s.className = 'file'; s.id = `file-${i}`;
    s.innerHTML = '<button class="toggle-diff">Hide diff</button>';
    document.body.append(place(s, t));
  });
  commentTops.forEach((t, i) => {
    const c = document.createElement('div');
    c.className = 'comment'; c.textContent = `c${i}`;
    document.body.append(place(c, t));
  });
}

beforeEach(() => {
  scrolled.length = 0;
  document.documentElement.style.setProperty('--topbar-h', '64px');
  vi.stubGlobal('innerHeight', 800);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('navigation', () => {
  it('finds the file being read: the last one that reached the top bar, else the first', () => {
    page([100, 900]);
    expect(currentFileSection()?.id).toBe('file-0');
    page([-500, 65, 400]);
    expect(currentFileSection()?.id).toBe('file-1');
    page([]);
    expect(currentFileSection()).toBeNull();
  });
  it('jumps to the next and previous file headers', () => {
    page([-500, 64, 400]);
    expect(jumpToFile(1)).toBe(true);
    expect(jumpToFile(-1)).toBe(true);
    expect(scrolled).toEqual(['file-2:start', 'file-0:start']);
    page([-100, 64]);
    expect(jumpToFile(1)).toBe(false);
    page([64]);
    expect(jumpToFile(-1)).toBe(false);
  });
  it('centres the next and previous comments and flashes them', () => {
    page([], [100, 400, 700]);
    const animate = vi.fn();
    document.querySelectorAll<HTMLElement>('.comment').forEach((c) => { c.animate = animate; });
    expect(jumpToComment(1)).toBe(true);
    expect(jumpToComment(-1)).toBe(true);
    expect(scrolled).toEqual(['c2:center', 'c0:center']);
    expect(animate).toHaveBeenCalledTimes(2);
    page([], [400]);
    expect(jumpToComment(1)).toBe(false);
    expect(jumpToComment(-1)).toBe(false);
  });
});

const fileA: FileDiff = { path: 'a.txt', hash: 'h', status: 'modified', added: 1, removed: 0, hunks: [], collapsedByDefault: false };
const fileB: FileDiff = { ...fileA, path: 'b.txt' };
function deps(over: Partial<CommandDeps> = {}): CommandDeps {
  return {
    files: [fileA, fileB], viewed: {}, setViewed: vi.fn(), canComment: true, openGeneralComment: vi.fn(), openPrompt: vi.fn(),
    openCount: 2, openSettings: vi.fn(), openShortcuts: vi.fn(), openPalette: vi.fn(), toggleLayout: vi.fn(), refresh: vi.fn(), ...over,
  };
}
const byId = (commands: Command[], id: string) => commands.find((c) => c.id === id)!;

describe('commands', () => {
  it('toggles viewed and the diff of the file being read', () => {
    page([-300, 64]);
    const d = deps({ viewed: { 'b.txt': 'h' } });
    const commands = buildCommands(d);
    byId(commands, 'toggle-viewed').run();
    expect(d.setViewed).toHaveBeenCalledWith(fileB, false);
    page([100]);
    buildCommands(d).find((c) => c.id === 'toggle-viewed')!.run();
    expect(d.setViewed).toHaveBeenLastCalledWith(fileA, true);
    const click = vi.fn();
    document.querySelector<HTMLButtonElement>('.toggle-diff')!.onclick = click;
    byId(commands, 'toggle-diff').run();
    expect(click).toHaveBeenCalledOnce();
    page([]);
    byId(commands, 'toggle-viewed').run();
    byId(commands, 'toggle-diff').run();
    expect(d.setViewed).toHaveBeenCalledTimes(2);
  });
  it('disables what cannot run and says how many comments the prompt holds', () => {
    const empty = buildCommands(deps({ files: [], openCount: 0, canComment: false }));
    expect(empty.filter((c) => !c.enabled).map((c) => c.id)).toEqual(['next-file', 'prev-file', 'toggle-viewed', 'toggle-diff', 'general-comment', 'reply-comment', 'copy-prompt']);
    const agent = buildCommands(deps({ openPrompt: null }));
    expect(byId(agent, 'copy-prompt').enabled).toBe(false);
    byId(agent, 'copy-prompt').run();
    expect(byId(buildCommands(deps()), 'copy-prompt').title).toBe('Preview and copy the prompt (2)');
  });
  it('focuses the file filter', () => {
    document.body.innerHTML = '<div class="file-filter"><input /></div>';
    buildCommands(deps()).find((c) => c.id === 'filter-files')!.run();
    expect(document.activeElement).toBe(document.querySelector('.file-filter input'));
  });
});

function Keys({ d }: { d: CommandDeps }) {
  useShortcuts(buildCommands(d));
  return <input aria-label="field" />;
}

describe('useShortcuts', () => {
  it('runs a command from its key, but not while typing, with modifiers, in a dialog or when disabled', () => {
    page([100], [500]);
    const d = deps({ canComment: false });
    render(<Keys d={d} />);
    fireEvent.keyDown(document, { key: ',' });
    expect(d.openSettings).toHaveBeenCalledOnce();
    fireEvent.keyDown(document, { key: 'l' }); fireEvent.keyDown(document, { key: 'r' }); fireEvent.keyDown(document, { key: '?' }); fireEvent.keyDown(document, { key: 'y' });
    for (const f of [d.toggleLayout, d.refresh, d.openShortcuts, d.openPrompt]) expect(f).toHaveBeenCalledOnce();
    for (const key of ['j', 'k', 'n', 'p']) fireEvent.keyDown(document, { key });
    expect(scrolled).toEqual(['file-0:start', 'c0:center']); // nothing above the top bar or the middle to go back to
    fireEvent.keyDown(document, { key: 'c' });
    fireEvent.keyDown(document, { key: 'x' });
    fireEvent.keyDown(document, { key: ',', metaKey: true });
    fireEvent.keyDown(document, { key: ',', ctrlKey: true });
    fireEvent.keyDown(document, { key: 'k' });
    expect(d.openPalette).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('field'), { key: 'k', metaKey: true }); // works while typing
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(d.openPalette).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(document, { key: ',', altKey: true });
    fireEvent.keyDown(screen.getByLabelText('field'), { key: ',' });
    const backdrop = document.createElement('div'); backdrop.className = 'modal-backdrop'; document.body.append(backdrop);
    fireEvent.keyDown(document, { key: ',' });
    backdrop.remove();
    const prevented = new KeyboardEvent('keydown', { key: ',', cancelable: true, bubbles: true });
    prevented.preventDefault();
    document.dispatchEvent(prevented);
    expect(d.openSettings).toHaveBeenCalledOnce();
    expect(d.openGeneralComment).not.toHaveBeenCalled();
  });
});

it('lists every command that has a key, by group', () => {
  render(<ShortcutsDialog commands={buildCommands(deps())} onClose={vi.fn()} />);
  expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
  expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Commenting', 'Navigate', 'Review', 'View']);
  expect(screen.getByText(/Hover a line and click \+ to comment/).textContent).toContain('Shift-click another line to select a range');
  expect(document.querySelectorAll('kbd')).toHaveLength(15);
  expect(screen.getByText('Next file').previousElementSibling?.textContent).toBe('j');
});
