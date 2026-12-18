// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { SendBatchDialog } from '../../src/adapters/in/preact/components/SendBatchDialog';
import type { Comment } from '../../src/domain/types';

afterEach(cleanup);

describe('SendBatchDialog', () => {
  const comments: Comment[] = [
    { id: 'c1', scope: 'overall', text: 'General note', status: 'open', outdated: false, createdAt: '2026-01-01' },
    { id: 'c2', scope: 'file', path: 'src/a.ts', text: 'File note', status: 'open', outdated: false, createdAt: '2026-01-01' },
    { id: 'c3', scope: 'line', text: 'Line note', status: 'open', outdated: false, createdAt: '2026-01-01', anchor: { path: 'src/a.ts', side: 'new', startLine: 1, endLine: 1, code: ['x'] } },
  ];

  it('groups comments, allows unchecking, and sends only selected IDs', () => {
    const onSend = vi.fn();
    const onClose = vi.fn();
    render(<SendBatchDialog comments={comments} onSend={onSend} onClose={onClose} />);
    expect(screen.getByText('General')).toBeTruthy();
    expect(screen.getByText('src/a.ts')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('File note'));
    fireEvent.click(screen.getByRole('button', { name: 'Send batch (2)' }));
    expect(onSend).toHaveBeenCalledWith(['c1', 'c3']);
  });

  it('stays open with its selection when sending fails', async () => {
    const onClose = vi.fn();
    render(<SendBatchDialog comments={comments} onSend={async () => false} onClose={onClose} />);
    fireEvent.click(screen.getByLabelText('File note'));
    fireEvent.click(screen.getByRole('button', { name: 'Send batch (2)' }));
    await Promise.resolve();
    await Promise.resolve();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send batch (2)' })).toBeTruthy();
  });
});
