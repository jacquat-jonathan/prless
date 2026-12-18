// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import type { FileDiff } from '../../src/domain/types';
import { DiffView, type ViewedProps } from '../../src/adapters/in/preact/components/DiffView';
import { ReviewContext, type ReviewCtx } from '../../src/adapters/in/preact/review-context';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const file: FileDiff = {
  path: 'a.txt', hash: 'h1', status: 'modified', added: 1, removed: 0, collapsedByDefault: false,
  hunks: [{ header: '@@ -1 +1 @@', lines: [{ kind: 'add', newNo: 1, text: 'hello' }] }],
};
const ctx = {
  comments: [], draft: null, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {}, beginDraft() {}, setDraftText() {}, cancelDraft() {},
  async submitDraft() { return true; }, async addFileComment() { return true; }, async editComment() { return true; }, async replyTo() { return true; },
  async deleteComment() { return true; }, async changeStatus() { return true; },
} satisfies ReviewCtx;

function show(viewedState: ViewedProps | undefined, f = file, layout: 'unified' | 'split' = 'unified') {
  return <ReviewContext.Provider value={ctx}><DiffView files={[f]} layout={layout} viewedState={viewedState} /></ReviewContext.Provider>;
}
const body = () => screen.queryByText('hello');

it.each(['unified', 'split'] as const)('collapses a file when it is ticked as viewed and opens it when unticked (%s)', (layout) => {
  const onViewed = vi.fn();
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  // The reviewer is inside the file: its top has scrolled up past the top bar.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: -200 } as DOMRect);
  document.documentElement.style.setProperty('--topbar-h', '64px');
  const view = render(show({ viewed: {}, onViewed, collapseViewed: true }, file, layout));
  expect(body()).toBeTruthy();
  const box = screen.getByLabelText('Viewed') as HTMLInputElement;
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  expect(onViewed).toHaveBeenCalledWith(file, true);
  view.rerender(show({ viewed: { 'a.txt': 'h1' }, onViewed, collapseViewed: true }, file, layout));
  expect(body()).toBeNull();
  expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'start' });
  expect(document.querySelector('.file.viewed')).toBeTruthy();
  view.rerender(show({ viewed: {}, onViewed, collapseViewed: true }, file, layout));
  expect(body()).toBeTruthy();
  expect(scroll).toHaveBeenCalledOnce(); // opening again does not move the page
});

it('does not move the page when a file further down is ticked from the sidebar', () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 500 } as DOMRect);
  const view = render(show({ viewed: {}, onViewed: vi.fn(), collapseViewed: true }));
  view.rerender(show({ viewed: { 'a.txt': 'h1' }, onViewed: vi.fn(), collapseViewed: true }));
  expect(body()).toBeNull();
  expect(scroll).not.toHaveBeenCalled();
});

it('starts viewed files collapsed and opens one again once it has changed', () => {
  const view = render(show({ viewed: { 'a.txt': 'h1' }, onViewed: vi.fn(), collapseViewed: true }));
  expect(body()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show diff' }));
  expect(body()).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide diff' }));
  view.rerender(show({ viewed: { 'a.txt': 'h1' }, onViewed: vi.fn(), collapseViewed: true }, { ...file, hash: 'h2' }));
  expect(body()).toBeTruthy();
});

it('leaves files open when collapsing is turned off in the settings', () => {
  const view = render(show({ viewed: { 'a.txt': 'h1' }, onViewed: vi.fn(), collapseViewed: false }));
  expect(body()).toBeTruthy();
  view.rerender(show({ viewed: {}, onViewed: vi.fn(), collapseViewed: false }));
  view.rerender(show({ viewed: { 'a.txt': 'h1' }, onViewed: vi.fn(), collapseViewed: false }));
  expect(body()).toBeTruthy();
});

it('has no viewed checkbox without viewed state', () => {
  render(show(undefined));
  expect(screen.queryByLabelText('Viewed')).toBeNull();
});
