// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { FileList, groupByFolder } from '../../src/adapters/in/preact/components/FileList';
import type { FileDiff } from '../../src/domain/types';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

const f = (path: string, status: FileDiff['status'] = 'modified', extra: Partial<FileDiff> = {}): FileDiff =>
  ({ path, hash: 'h', status, added: 1, removed: 0, hunks: [], collapsedByDefault: false, ...extra });

it('groups files by folder in the order they first appear, root files without a folder', () => {
  const groups = groupByFolder([
    { f: f('src/a.ts'), i: 0 }, { f: f('README.md'), i: 1 }, { f: f('src/b.ts'), i: 2 }, { f: f('test/a.test.ts'), i: 3 },
  ]);
  expect(groups.map((g) => [g.folder, g.items.map((x) => x.i)])).toEqual([
    ['src', [0, 2]], ['', [1]], ['test', [3]],
  ]);
});

it('shows review progress as a bar and as text', () => {
  const files = [f('a.ts'), f('b.ts'), f('c.ts'), f('d.ts')];
  render(<FileList files={files} comments={[]} viewed={{ 'a.ts': 'h' }} onViewed={vi.fn()} />);
  const bar = screen.getByRole('progressbar', { name: 'Viewed files' });
  expect(bar.getAttribute('aria-valuenow')).toBe('1');
  expect(bar.getAttribute('aria-valuemax')).toBe('4');
  expect((bar.firstElementChild as HTMLElement).style.width).toBe('25%');
  expect(screen.getByText('1 of 4 viewed')).toBeTruthy();
});

it('shows a full bar for an empty diff instead of dividing by zero', () => {
  render(<FileList files={[]} comments={[]} viewed={{}} onViewed={vi.fn()} />);
  expect((screen.getByRole('progressbar').firstElementChild as HTMLElement).style.width).toBe('0%');
});

it('labels each file with its status letter and folder header', () => {
  render(<FileList
    files={[f('src/new.ts', 'added'), f('src/old.ts', 'deleted'), f('src/x.ts'), f('lib/y.ts', 'renamed', { oldPath: 'src/y.ts' }), f('logo.png', 'binary')]}
    comments={[]} viewed={{}} onViewed={vi.fn()} mode="flat" />);
  const letters = Array.from(document.querySelectorAll('.file-item .status')).map((s) => [s.textContent, s.getAttribute('title')]);
  expect(letters).toEqual([
    ['A', 'Added'], ['D', 'Deleted'], ['M', 'Modified'], ['R', 'Renamed from src/y.ts'], ['B', 'Binary'],
  ]);
  expect(Array.from(document.querySelectorAll('.file-group')).map((g) => g.textContent)).toEqual(['src', 'lib']);
});

it('marks the file being read as the page scrolls', async () => {
  const files = [f('a.ts'), f('b.ts')];
  const sections = files.map((_, i) => {
    const s = document.createElement('section');
    s.className = 'file';
    s.id = `file-${i}`;
    document.body.append(s);
    return s;
  });
  let tops = [0, 500];
  sections.forEach((s, i) => (s.getBoundingClientRect = () => ({ top: tops[i] }) as DOMRect));
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  render(<FileList files={files} comments={[]} viewed={{}} onViewed={vi.fn()} />);
  const current = () => document.querySelector('.file-item.current .name')?.textContent;
  expect(current()).toBe('a.ts');
  expect(screen.getByText('a.ts').closest('a')?.getAttribute('aria-current')).toBe('location');

  tops = [-600, 0];
  fireEvent.scroll(window);
  fireEvent.scroll(window); // one update per frame
  expect(frames).toHaveLength(1);
  expect(current()).toBe('a.ts');
  await act(() => frames.shift()!(0));
  expect(current()).toBe('b.ts');
  expect(screen.getByText('a.ts').closest('a')?.hasAttribute('aria-current')).toBe(false);
  vi.unstubAllGlobals();
});

it('renders collapsible tree mode with Alt-click recursive collapse, filter auto-expand, and mode toggle', () => {
  const onMode = vi.fn();
  const files = [f('src/a/one.ts'), f('src/b/two.ts'), f('README.md')];
  render(
    <FileList
      files={files}
      comments={[{ id: 'c1', scope: 'file', path: 'src/a/one.ts', text: 'hi', status: 'open', outdated: false, createdAt: '2026-01-01T00:00:00Z' }]}
      viewed={{ 'src/a/one.ts': 'h' }}
      onViewed={vi.fn()}
      mode="tree"
      onModeChange={onMode}
    />,
  );
  const srcBtn = screen.getByRole('button', { name: /src/ });
  expect(srcBtn.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(srcBtn, { altKey: true });
  expect(srcBtn.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('one.ts')).toBeNull();

  // Filtering auto-expands matching folders
  fireEvent.input(screen.getByRole('searchbox', { name: 'Filter files' }), { target: { value: 'one' } });
  expect(screen.getByText('one.ts')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  expect(onMode).toHaveBeenCalledWith('flat');
});

it('resizes sidebar via drag, double-click reset, and keyboard', () => {
  const onWidth = vi.fn();
  render(<FileList files={[f('a.ts')]} comments={[]} viewed={{}} onViewed={vi.fn()} sidebarWidth={300} onSidebarWidth={onWidth} />);
  const sep = screen.getByRole('separator', { name: 'Resize sidebar' });
  fireEvent.pointerDown(sep, { pointerId: 1 });
  fireEvent.pointerMove(sep, { clientX: 380 });
  fireEvent.pointerUp(sep, { pointerId: 1 });
  expect(onWidth).toHaveBeenCalledWith(380);

  fireEvent.keyDown(sep, { key: 'ArrowRight' });
  expect(onWidth).toHaveBeenCalledWith(316);
  fireEvent.keyDown(sep, { key: 'ArrowLeft' });
  expect(onWidth).toHaveBeenCalledWith(284);
  fireEvent.keyDown(sep, { key: 'Home' });
  expect(onWidth).toHaveBeenCalledWith(300);
  fireEvent.doubleClick(sep);
  expect(onWidth).toHaveBeenLastCalledWith(300);
});

it('shows the dragged width live and saves it once, on release', () => {
  const onWidth = vi.fn();
  render(<FileList files={[f('a.ts')]} comments={[]} viewed={{}} onViewed={vi.fn()} sidebarWidth={300} onSidebarWidth={onWidth} />);
  const sep = screen.getByRole('separator', { name: 'Resize sidebar' });
  fireEvent.pointerDown(sep, { pointerId: 1 });
  fireEvent.pointerMove(sep, { clientX: 340 });
  fireEvent.pointerMove(sep, { clientX: 360 });
  expect(document.documentElement.style.getPropertyValue('--sidebar-w')).toBe('360px');
  expect(onWidth).not.toHaveBeenCalled();
  fireEvent.pointerUp(sep, { pointerId: 1 });
  expect(onWidth).toHaveBeenCalledOnce();
  expect(onWidth).toHaveBeenCalledWith(360);
});

it('has no viewed boxes or progress when files cannot be marked as viewed', () => {
  render(<FileList files={[f('a.ts'), f('src/b.ts')]} comments={[]} viewed={{}} mode="flat" />);
  expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByText('b.ts')).toBeTruthy();
});
