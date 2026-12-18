// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { FileList, matchesFilter } from '../../src/adapters/in/preact/components/FileList';
import type { FileDiff } from '../../src/domain/types';

afterEach(cleanup);

const f = (path: string, hash = 'h'): FileDiff => ({ path, hash, status: 'modified', added: 1, removed: 0, hunks: [], collapsedByDefault: false });
const files = [f('src/app/Cart.kt'), f('src/app/Checkout.kt'), f('docs/README.md')];
const names = () => Array.from(document.querySelectorAll('.file-item .name')).map((n) => n.textContent);
const links = () => Array.from(document.querySelectorAll('.file-item a')).map((a) => a.getAttribute('href'));

it('matches every word of the filter anywhere in the path, ignoring case', () => {
  expect(matchesFilter('src/app/Cart.kt', 'cart')).toBe(true);
  expect(matchesFilter('src/app/Cart.kt', 'APP kt')).toBe(true);
  expect(matchesFilter('src/app/Cart.kt', 'app md')).toBe(false);
  expect(matchesFilter('src/app/Cart.kt', '')).toBe(true);
});

it('filters the list and keeps each link pointing at the file in the whole diff', () => {
  render(<FileList files={files} comments={[]} viewed={{}} onViewed={vi.fn()} />);
  const input = screen.getByLabelText('Filter files');
  fireEvent.input(input, { target: { value: ' checkout ' } });
  expect(names()).toEqual(['Checkout.kt']);
  expect(links()).toEqual(['#file-1']);
  fireEvent.input(input, { target: { value: 'nothing' } });
  expect(screen.getByText('No files match.')).toBeTruthy();
  fireEvent.keyDown(input, { key: 'a' });
  expect((input as HTMLInputElement).value).toBe('nothing');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect((input as HTMLInputElement).value).toBe('');
  expect(names()).toHaveLength(3);
  expect(screen.queryByLabelText('Hide viewed')).toBeNull();
});

it('hides viewed files when asked, and says so when every file is viewed', () => {
  const onHideViewed = vi.fn();
  const viewed = { 'src/app/Cart.kt': 'h' };
  const view = render(<FileList files={files} comments={[]} viewed={viewed} onViewed={vi.fn()} hideViewed={false} onHideViewed={onHideViewed} />);
  expect(names()).toHaveLength(3);
  fireEvent.click(screen.getByLabelText('Hide viewed'));
  expect(onHideViewed).toHaveBeenCalledWith(true);
  view.rerender(<FileList files={files} comments={[]} viewed={viewed} onViewed={vi.fn()} hideViewed onHideViewed={onHideViewed} />);
  expect(names()).toEqual(['Checkout.kt', 'README.md']);
  expect(links()).toEqual(['#file-1', '#file-2']);
  const all = Object.fromEntries(files.map((x) => [x.path, 'h']));
  view.rerender(<FileList files={files} comments={[]} viewed={all} onViewed={vi.fn()} hideViewed onHideViewed={onHideViewed} />);
  expect(screen.getByText('All files viewed.')).toBeTruthy();
  expect(screen.getByText('3 of 3 viewed')).toBeTruthy();
});
