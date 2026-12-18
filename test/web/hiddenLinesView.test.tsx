// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { DiffView } from '../../src/adapters/in/preact/components/DiffView';
import { ReviewContext, type ReviewCtx } from '../../src/adapters/in/preact/review-context';
import type { FileDiff, Line } from '../../src/domain/types';

afterEach(cleanup);

const ctx = (n: number): Line => ({ kind: 'context', oldNo: n, newNo: n, text: `line ${n}` });
const file: FileDiff = {
  path: 'a.ts', hash: 'h1', status: 'modified', added: 1, removed: 1, collapsedByDefault: false,
  hunks: [{ header: '@@ -4,7 +4,7 @@', lines: [ctx(4), ctx(5), ctx(6), { kind: 'del', oldNo: 7, text: 'old' }, { kind: 'add', newNo: 7, text: 'new' }, ctx(8), ctx(9), ctx(10)] }],
};
const fileLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);

function show(layout: 'unified' | 'split', loadLines: ReviewCtx['loadLines'], f = file) {
  const context = { comments: [], textDrafts: {}, draft: null, loadLines } as unknown as ReviewCtx;
  return <ReviewContext.Provider value={context}><DiffView files={[f]} layout={layout} /></ReviewContext.Provider>;
}
const revealed = () => Array.from(document.querySelectorAll('.revealed')).map((r) => r.querySelector('.code')?.textContent);

it.each(['unified', 'split'] as const)('reads the file once and shows the hidden lines before and after the hunk in %s layout', async (layout) => {
  const loadLines = vi.fn(async () => fileLines);
  render(show(layout, loadLines));
  expect(screen.getByRole('button', { name: 'Show the rest of the file' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show 3 hidden lines' }));
  await waitFor(() => expect(revealed()).toEqual(['line 1', 'line 2', 'line 3']));
  // Once the file is known, the end gap says how many lines it hides.
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 hidden lines' }));
  await waitFor(() => expect(revealed()).toEqual(['line 1', 'line 2', 'line 3', 'line 11', 'line 12']));
  expect(loadLines).toHaveBeenCalledOnce();
  expect(loadLines).toHaveBeenCalledWith('a.ts');
  expect(screen.queryByRole('button', { name: /hidden line|rest of the file/ })).toBeNull();
  // Revealed lines cannot be commented on: they are not part of the diff.
  expect(document.querySelectorAll('.revealed .clickable, .revealed .line-add')).toHaveLength(0);
});

it('hides the end gap once the file turns out to end with the hunk', async () => {
  render(show('unified', vi.fn(async () => fileLines.slice(0, 10))));
  fireEvent.click(screen.getByRole('button', { name: 'Show 3 hidden lines' }));
  await waitFor(() => expect(revealed()).toHaveLength(3));
  expect(screen.queryByRole('button', { name: /rest of the file|hidden line/ })).toBeNull();
});

it('keeps the button when reading fails, shows it busy meanwhile, and starts over when the file changes', async () => {
  let finish!: (lines: string[] | null) => void;
  const loadLines = vi.fn(() => new Promise<string[] | null>((resolve) => (finish = resolve)));
  const view = render(show('unified', loadLines));
  fireEvent.click(screen.getByRole('button', { name: 'Show 3 hidden lines' }));
  expect((screen.getByRole('button', { name: 'Loading…' }) as HTMLButtonElement).disabled).toBe(true);
  finish(null);
  await screen.findByRole('button', { name: 'Show 3 hidden lines' });
  expect(revealed()).toEqual([]);

  loadLines.mockResolvedValue(fileLines);
  fireEvent.click(screen.getByRole('button', { name: 'Show 3 hidden lines' }));
  await waitFor(() => expect(revealed()).toHaveLength(3));
  view.rerender(show('unified', loadLines, { ...file, hash: 'h2' }));
  expect(revealed()).toEqual([]);
  expect(screen.getByRole('button', { name: 'Show 3 hidden lines' })).toBeTruthy();
});

it('offers no hidden lines where the review cannot read the working tree', () => {
  render(show('unified', null));
  expect(screen.queryByRole('button', { name: /hidden line|rest of the file/ })).toBeNull();
});
