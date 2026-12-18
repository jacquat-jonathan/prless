// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { CommandPalette, fuzzyScore, rankItems, type PaletteItem } from '../../src/adapters/in/preact/components/CommandPalette';
import { buildCommands, keyLabel, paletteItems, type CommandDeps } from '../../src/adapters/in/preact/commands';
import type { FileDiff } from '../../src/domain/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

const item = (label: string, run: () => void = vi.fn()): PaletteItem => ({ id: label, label, run });

describe('fuzzy matching', () => {
  it('needs the letters in order and prefers runs and word starts', () => {
    expect(fuzzyScore('xyz', 'Next file')).toBeNull();
    expect(fuzzyScore('nf', 'Next file')).not.toBeNull();
    expect(fuzzyScore('next', 'Next file')!).toBeGreaterThan(fuzzyScore('next', 'a/n/e/x/t')!);
    expect(fuzzyScore('cart', 'src/Cart.kt')!).toBeGreaterThan(fuzzyScore('cart', 'src/checkout/MoreCart.kt')!);
    expect(fuzzyScore('n f', 'Next file')).toBe(fuzzyScore('nf', 'Next file'));
  });
  it('ranks the best match first, keeps the original order for ties, and limits the list', () => {
    const items = [item('Refresh the diff'), item('src/Diff.kt'), item('Open settings')];
    expect(rankItems(items, '  ').map((i) => i.label)).toEqual(['Refresh the diff', 'src/Diff.kt', 'Open settings']);
    expect(rankItems(items, 'diff').map((i) => i.label)).toEqual(['src/Diff.kt', 'Refresh the diff']);
    expect(rankItems([item('ab'), item('ab ')], 'ab').map((i) => i.id)).toEqual(['ab', 'ab ']);
    expect(rankItems(items, '', 2)).toHaveLength(2);
  });
});

describe('command palette', () => {
  it('filters as you type, moves with the arrows and runs the chosen entry with Enter', () => {
    const onClose = vi.fn();
    const items = [item('Next file'), item('Previous file'), item('Open settings')];
    render(<CommandPalette items={items} onClose={onClose} />);
    const input = screen.getByLabelText('Search commands');
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'ArrowUp' }); // wraps to the last
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Open settings');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Next file');
    fireEvent.input(input, { target: { value: 'file' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Next file', 'Previous file']);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Tab' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(items[1].run).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('runs an entry on click, follows the mouse, and says when nothing matches', () => {
    const onClose = vi.fn();
    const items = [item('Next file'), item('Open settings')];
    render(<CommandPalette items={items} onClose={onClose} />);
    const [first, second] = screen.getAllByRole('option');
    fireEvent.mouseMove(second);
    fireEvent.mouseMove(second);
    expect(second.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(first);
    expect(items[0].run).toHaveBeenCalledOnce();
    const input = screen.getByLabelText('Search commands');
    fireEvent.input(input, { target: { value: 'zzz' } });
    expect(screen.getByText('Nothing matches.')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('closes on Escape, Cmd/Ctrl+K and a click outside, and gives focus back', () => {
    const opener = document.createElement('button'); document.body.append(opener); opener.focus();
    const onClose = vi.fn();
    const view = render(<CommandPalette items={[item('a')]} onClose={onClose} />);
    const input = screen.getByLabelText('Search commands');
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.keyDown(input, { key: 'k', metaKey: true });
    fireEvent.keyDown(input, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'k' });
    fireEvent.mouseDown(screen.getByRole('dialog'));
    fireEvent.mouseDown(document.querySelector('.palette-backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(4);
    view.unmount();
    expect(document.activeElement).toBe(opener);
  });
});

const file = (path: string): FileDiff => ({ path, hash: 'h', status: 'modified', added: 1, removed: 0, hunks: [], collapsedByDefault: false });
const deps = (): CommandDeps => ({
  files: [file('a.kt'), file('b.kt')], viewed: {}, setViewed: vi.fn(), canComment: true, openGeneralComment: vi.fn(), openPrompt: null,
  openCount: 0, openSettings: vi.fn(), openShortcuts: vi.fn(), openPalette: vi.fn(), toggleLayout: vi.fn(), refresh: vi.fn(),
});

describe('palette entries', () => {
  it('lists the runnable commands with their keys, every file, and the other repositories', () => {
    const d = deps();
    const switchTo = vi.fn();
    const repos = { list: [{ id: 'one', name: 'One', path: '/1' }, { id: 'two', name: 'Two', path: '/2' }], current: 'one', switchTo };
    const items = paletteItems(buildCommands(d), d.files, repos);
    const ids = items.map((i) => i.id);
    expect(ids).toContain('command:next-file');
    expect(ids).not.toContain('command:copy-prompt'); // disabled
    expect(ids).not.toContain('command:palette');
    expect(items.find((i) => i.id === 'command:settings')!.hint).toBe(',');
    expect(ids.slice(-3)).toEqual(['file:a.kt', 'file:b.kt', 'repo:two']);
    items.find((i) => i.id === 'repo:two')!.run();
    expect(switchTo).toHaveBeenCalledWith('two');
    const section = document.createElement('section'); section.id = 'file-1';
    const scroll = vi.fn(); section.scrollIntoView = scroll; document.body.append(section);
    items.find((i) => i.id === 'file:b.kt')!.run();
    expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    items.find((i) => i.id === 'file:a.kt')!.run(); // not rendered: nothing happens
    expect(paletteItems(buildCommands(d), [], null).some((i) => i.id.startsWith('repo:'))).toBe(false);
  });
  it('writes the palette key the way the platform does', () => {
    const palette = buildCommands(deps()).find((c) => c.id === 'palette')!;
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    expect(keyLabel(palette)).toBe('⌘K');
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64');
    expect(keyLabel(palette)).toBe('Ctrl+K');
    expect(keyLabel({ ...palette, key: undefined })).toBe('');
  });
});

it('leaves focus where the chosen entry put it', () => {
  const opener = document.createElement('button'); document.body.append(opener); opener.focus();
  const field = document.createElement('input'); document.body.append(field);
  let open = true;
  const view = render(<CommandPalette items={[item('Filter files', () => field.focus())]} onClose={() => { open = false; }} />);
  fireEvent.keyDown(screen.getByLabelText('Search commands'), { key: 'Enter' });
  expect(open).toBe(false);
  view.unmount();
  expect(document.activeElement).toBe(field);
});
