// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { CloseReviewDialog } from '../../src/adapters/in/preact/components/CloseReviewDialog';

afterEach(cleanup);

const closeButton = () => screen.getAllByRole('button', { name: 'Close review' }).find((b) => b.classList.contains('primary')) as HTMLButtonElement;

it('keeps Close review disabled until a verdict is picked, then passes the verdict and the note', async () => {
  const onCloseReview = vi.fn(async () => true);
  const onClose = vi.fn();
  render(<CloseReviewDialog activeBatch={false} openComments={0} onCloseReview={onCloseReview} onClose={onClose} />);
  expect(screen.getByRole('dialog', { name: 'Close review' })).toBeTruthy();
  const radios = screen.getAllByRole<HTMLInputElement>('radio');
  expect(radios.map((radio) => radio.checked)).toEqual([false, false, false]);
  expect(screen.getByRole('group', { name: 'Verdict' })).toBeTruthy();
  expect(screen.getByText('The work is done. The agent leaves the changes as they are.')).toBeTruthy();
  expect(screen.getByText('The agent commits the reviewed changes, then stops.')).toBeTruthy();
  expect(screen.getByText('The agent stops. Nothing is committed.')).toBeTruthy();
  expect(closeButton().disabled).toBe(true);

  fireEvent.click(screen.getByLabelText('Approve and ask the agent to commit'));
  expect(closeButton().disabled).toBe(false);
  const note = screen.getByLabelText<HTMLTextAreaElement>('Note to the agent (optional)');
  expect(note.maxLength).toBe(4000);
  fireEvent.input(note, { target: { value: 'Squash before pushing' } });
  await act(async () => { fireEvent.click(closeButton()); });
  expect(onCloseReview).toHaveBeenCalledExactlyOnceWith('approved-commit', 'Squash before pushing');
  expect(onClose).toHaveBeenCalledOnce();
});

it.each([
  ['Approve', 'approved'],
  ['Close without approving', 'dismissed'],
] as const)('sends %s as %s, without a note when none was written', async (label, verdict) => {
  const onCloseReview = vi.fn(async () => true);
  render(<CloseReviewDialog activeBatch={false} openComments={0} onCloseReview={onCloseReview} onClose={() => undefined} />);
  fireEvent.click(screen.getByLabelText(label));
  await act(async () => { fireEvent.click(closeButton()); });
  expect(onCloseReview).toHaveBeenCalledExactlyOnceWith(verdict, undefined);
});

it('warns about an unanswered batch and unsent comments', () => {
  const view = render(<CloseReviewDialog activeBatch={true} openComments={2} onCloseReview={async () => true} onClose={() => undefined} />);
  expect(screen.getByText('The agent has not answered the current batch. It will stop without answering.')).toBeTruthy();
  expect(screen.getByText('2 open comments were not sent.')).toBeTruthy();
  view.rerender(<CloseReviewDialog activeBatch={false} openComments={1} onCloseReview={async () => true} onClose={() => undefined} />);
  expect(screen.queryByText(/has not answered/)).toBeNull();
  expect(screen.getByText('1 open comment was not sent.')).toBeTruthy();
  view.rerender(<CloseReviewDialog activeBatch={false} openComments={0} onCloseReview={async () => true} onClose={() => undefined} />);
  expect(screen.queryByText(/not sent/)).toBeNull();
});

it('stays open with its choice when closing fails, and is disabled while busy', async () => {
  const onCloseReview = vi.fn(async () => false);
  const onClose = vi.fn();
  const view = render(<CloseReviewDialog activeBatch={false} openComments={0} onCloseReview={onCloseReview} onClose={onClose} />);
  fireEvent.click(screen.getByLabelText('Approve'));
  await act(async () => { fireEvent.click(closeButton()); });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>('Approve').checked).toBe(true);
  view.rerender(<CloseReviewDialog busy activeBatch={false} openComments={0} onCloseReview={onCloseReview} onClose={onClose} />);
  expect(closeButton().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClose).toHaveBeenCalledOnce();
});
