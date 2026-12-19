// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { InviteAgentDialog } from '../../src/adapters/in/preact/components/InviteAgentDialog';
import { InvitationPanel } from '../../src/adapters/in/preact/components/InvitationPanel';
import { invitationCommand, invitationMessage } from '../../src/application/session';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('InviteAgentDialog', () => {
  it.each([
    [2, '2 unresolved comments go with it and are marked as sent here. Resolved comments stay here.'],
    [1, '1 unresolved comment goes with it and is marked as sent here. Resolved comments stay here.'],
    [0, 'No comments yet: you can write them in the agent review.'],
  ])('says what an agent review of the range takes with it (%i comments)', (count, sentence) => {
    render(<InviteAgentDialog target="feature against main" count={count} onInvite={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Invite an agent' })).toBeTruthy();
    expect(screen.getByText(/^Start an agent review of feature against main in this checkout\./).textContent).toBe(
      'Start an agent review of feature against main in this checkout. Your AI agent joins it, gets your comments when you click Send to agent, and replies on each thread.',
    );
    expect(screen.getByText(sentence)).toBeTruthy();
  });

  it('starts the review once, shows the failure and stays open, and cancels', async () => {
    const pending = deferred<string | null>();
    const onInvite = vi.fn(() => pending.promise);
    const onClose = vi.fn();
    render(<InviteAgentDialog target="uncommitted changes" count={1} onInvite={onInvite} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start agent review' }));
    const starting = screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement;
    expect(starting.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(starting);
    expect(onInvite).toHaveBeenCalledOnce();
    pending.resolve('This checkout already has an open agent review (x).');
    expect((await screen.findByRole('alert')).textContent).toBe('This checkout already has an open agent review (x).');
    expect(onClose).not.toHaveBeenCalled();
    const start = screen.getByRole('button', { name: 'Start agent review' }) as HTMLButtonElement;
    expect(start.disabled).toBe(false);
    onInvite.mockResolvedValueOnce(null);
    fireEvent.click(start);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    render(<InviteAgentDialog target="uncommitted changes" count={1} onInvite={onInvite} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('InvitationPanel', () => {
  const invitation = `00000000-0000-4000-8000-000000000001.${'c'.repeat(43)}`;

  it('shows the message to give the agent and copies it, or the command, saying so for a moment', async () => {
    vi.useFakeTimers();
    const onCopy = vi.fn(async (_text: string) => true);
    const onCancel = vi.fn();
    render(<InvitationPanel invitation={invitation} busy={false} onCopy={onCopy} onCancel={onCancel} />);
    const panel = screen.getByRole('region', { name: 'Invite an agent' });
    expect(panel.querySelector('h2')?.textContent).toBe('Waiting for an agent to join');
    expect(screen.getByText('Paste this to your AI agent, working in this repository. The invitation works once.')).toBeTruthy();
    expect(panel.querySelector('pre')?.textContent).toBe(invitationMessage(invitation));
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
    expect(onCopy).toHaveBeenLastCalledWith(invitationMessage(invitation));
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(onCopy).toHaveBeenLastCalledWith(invitationCommand(invitation));
    await vi.waitFor(() => expect(screen.getAllByRole('button', { name: 'Copied' })).toHaveLength(2));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    onCopy.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel invitation' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('explains a lost invitation and holds the cancel button while busy', () => {
    render(<InvitationPanel invitation={null} busy onCopy={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText('The invitation is shown in the tab that started this review. If it is lost, cancel and invite again from the classic review.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy message' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Cancel invitation' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
