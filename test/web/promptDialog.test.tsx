// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { PromptDialog } from '../../src/adapters/in/preact/components/PromptDialog';

afterEach(cleanup);

it('shows the prompt, focuses Copy and closes once copied', async () => {
  const onClose = vi.fn();
  let finish!: (ok: boolean) => void;
  const onCopy = vi.fn(() => new Promise<boolean>((r) => { finish = r; }));
  render(<PromptDialog text={'line one\nline two'} count={1} onCopy={onCopy} onClose={onClose} />);
  expect(screen.getByRole('dialog', { name: 'Prompt preview' })).toBeTruthy();
  expect(screen.getByLabelText('Prompt').textContent).toBe('line one\nline two');
  expect(screen.getByText(/1 comment · 2 lines/)).toBeTruthy();
  expect(document.activeElement?.textContent).toBe('Copy to clipboard');
  fireEvent.click(screen.getByText('Copy to clipboard'));
  expect((screen.getByText('Copying…') as HTMLButtonElement).disabled).toBe(true);
  finish(true);
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
});

it('stays open when copying fails so the reviewer can retry', async () => {
  const onClose = vi.fn();
  const onCopy = vi.fn(async () => false);
  render(<PromptDialog text="x" count={2} onCopy={onCopy} onClose={onClose} />);
  expect(screen.getByText(/2 comments · 1 line ·/)).toBeTruthy();
  fireEvent.click(screen.getByText('Copy to clipboard'));
  await waitFor(() => expect(screen.getByText('Copy to clipboard')).toBeTruthy());
  expect(onClose).not.toHaveBeenCalled();
});

it('closes on Escape, the close button and a click outside, but not a click inside', () => {
  const onClose = vi.fn();
  const opener = document.createElement('button');
  document.body.append(opener);
  opener.focus();
  const view = render(<PromptDialog text="x" count={1} onCopy={vi.fn(async () => true)} onClose={onClose} />);
  fireEvent.keyDown(document, { key: 'Enter' });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByLabelText('Close'));
  fireEvent.mouseDown(screen.getByRole('dialog'));
  fireEvent.mouseDown(document.querySelector('.modal-backdrop')!);
  expect(onClose).toHaveBeenCalledTimes(3);
  view.unmount();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

it('offers to edit the prompt settings when it can', () => {
  const onEditTemplate = vi.fn();
  const view = render(<PromptDialog text="x" count={1} onCopy={vi.fn(async () => true)} onClose={vi.fn()} />);
  expect(screen.queryByText('Edit prompt settings')).toBeNull();
  view.rerender(<PromptDialog text="x" count={1} onCopy={vi.fn(async () => true)} onClose={vi.fn()} onEditTemplate={onEditTemplate} />);
  fireEvent.click(screen.getByText('Edit prompt settings'));
  expect(onEditTemplate).toHaveBeenCalledOnce();
});

it('explains how to add comments instead of offering to copy an empty prompt', () => {
  const onClose = vi.fn(); const onCopy = vi.fn(async () => true);
  render(<PromptDialog text="" count={0} onCopy={onCopy} onClose={onClose} />);
  expect(screen.getByRole('dialog', { name: 'Prompt preview' }).textContent).toContain('No open comments yet');
  expect(screen.queryByText('Copy to clipboard')).toBeNull();
  const close = screen.getAllByRole('button', { name: 'Close' }).at(-1)!;
  expect(document.activeElement).toBe(close);
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalled();
  expect(onCopy).not.toHaveBeenCalled();
});
