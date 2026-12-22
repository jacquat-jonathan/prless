// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { RoundPicker, clockTime, UNAVAILABLE_ROUND } from '../../src/adapters/in/preact/components/RoundPicker';
import { RoundBody } from '../../src/adapters/in/preact/components/RoundBody';
import { DEFAULT_SETTINGS } from '../../src/adapters/in/preact/settings';
import type { AgentRound } from '../../src/domain/agent-review';
import type { RoundView } from '../../src/application/session';
import type { FileDiff } from '../../src/domain/types';

afterEach(cleanup);

const round = (number: number, { answered = true, comparable = answered, replies = 2 }: { answered?: boolean; comparable?: boolean; replies?: number } = {}): AgentRound => ({
  batchId: `batch-${number}`, number, sentRevisionId: `sent-${number}`, submittedRevisionId: answered ? `answer-${number}` : null, summary: null,
  sentAt: `2026-01-01T1${number}:02:00.000Z`, answeredAt: answered ? `2026-01-01T1${number}:09:00.000Z` : null, replies, comparable, checks: [],
});

const file: FileDiff = {
  path: 'src/b.ts', status: 'modified', added: 1, removed: 1, collapsedByDefault: false, hash: 'h',
  hunks: [{ header: '@@ -1,2 +1,2 @@', lines: [
    { kind: 'context', oldNo: 1, newNo: 1, text: 'keep' },
    { kind: 'del', oldNo: 2, text: 'old' },
    { kind: 'add', newNo: 2, text: 'new' },
  ] }],
};

const view = (patch: Partial<RoundView> = {}): RoundView => ({ batchId: 'batch-2', number: 2, status: 'ready', files: [file], error: null, ...patch });

function body(round: RoundView, info: AgentRound | null = { ...round2, summary: 'Renamed **b**.' }) {
  const handlers = { onBack: vi.fn(), onRetry: vi.fn(), onOpenInFull: vi.fn() };
  render(<RoundBody round={round} info={info ?? undefined} settings={DEFAULT_SETTINGS} onSettings={vi.fn()} {...handlers} />);
  return handlers;
}
const round2 = round(2);

it('has no picker before a round is answered', () => {
  const { container } = render(<RoundPicker rounds={[round(1, { answered: false })]} current={null} onPick={vi.fn()} />);
  expect(container.innerHTML).toBe('');
});

it('lists all changes, then the answered rounds newest first, and disables a round that cannot be shown', () => {
  const onPick = vi.fn();
  render(<RoundPicker rounds={[round(1, { comparable: false }), round(2, { replies: 1 }), round(3, { answered: false })]} current={null} onPick={onPick} />);
  const trigger = screen.getByRole('combobox', { name: 'Changes shown' });
  expect(trigger.textContent).toBe('All changes');
  fireEvent.click(trigger);
  const options = screen.getAllByRole('option');
  expect(options.map((option) => option.textContent)).toEqual([
    'All changes', `Round 2 changesanswered ${clockTime(round(2).answeredAt!)} · 1 reply`, `Round 1 changesChanges not available · answered ${clockTime(round(1).answeredAt!)} · 2 replies`,
  ]);
  const unavailable = options[2] as HTMLButtonElement;
  expect(unavailable.disabled).toBe(true);
  expect(unavailable.title).toBe(UNAVAILABLE_ROUND);
  fireEvent.click(unavailable);
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.click(options[1]);
  expect(onPick).toHaveBeenCalledWith('batch-2');
});

it('names the round shown and goes back to all changes', () => {
  const onPick = vi.fn();
  render(<RoundPicker rounds={[round(1), round(2)]} current="batch-1" onPick={onPick} />);
  const trigger = screen.getByRole('combobox', { name: 'Changes shown' });
  expect(trigger.textContent).toBe('Round 1 changes');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('option', { name: 'All changes' }));
  expect(onPick).toHaveBeenCalledWith(null);
});

it('explains what the round view shows, with the agent\'s summary, and goes back to all changes', () => {
  const { onBack } = body(view());
  const strip = screen.getByRole('region', { name: 'Round changes' });
  expect(strip.textContent).toContain(
    `Round 2 — what changed between sending your comments (${clockTime(round2.sentAt)}) and the agent's answer (${clockTime(round2.answeredAt!)}). Read-only.`,
  );
  expect(strip.querySelector('.round-summary strong')?.textContent).toBe('b');
  fireEvent.click(within(strip).getByRole('button', { name: 'Back to all changes' }));
  expect(onBack).toHaveBeenCalled();
});

it('shows the round read-only: no comment buttons, clickable line numbers, viewed boxes or threads', () => {
  const { onOpenInFull } = body(view());
  expect(screen.getByRole('heading', { name: '1 changed file' })).toBeTruthy();
  expect(document.querySelector('.line-add')).toBeNull();
  expect(document.querySelector('.no.clickable')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Comment on whole file' })).toBeNull();
  expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(document.querySelector('.comment')).toBeNull();
  expect(document.querySelectorAll('.row.add, .row.del, .row.mod').length).toBeGreaterThan(0);
  fireEvent.click(document.querySelector('.no')!);
  fireEvent.click(screen.getByRole('button', { name: 'Open src/b.ts in all changes' }));
  expect(onOpenInFull).toHaveBeenCalledWith('src/b.ts');
});

it('says while it loads, when the agent changed nothing, when the round cannot be shown, and when loading failed', () => {
  body(view({ status: 'loading', files: [] }));
  expect(screen.getByText('Loading round 2…')).toBeTruthy();
  cleanup();
  const empty = body(view({ files: [] }));
  expect(screen.getByText('The agent changed no files in round 2. Its answers are in the comment threads.')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Back to all changes' })[1]);
  expect(empty.onBack).toHaveBeenCalled();
  cleanup();
  body(view({ status: 'unavailable', files: [] }));
  expect(screen.getByText(UNAVAILABLE_ROUND)).toBeTruthy();
  cleanup();
  const failed = body(view({ status: 'error', files: [], error: 'fatal: bad object' }), null);
  expect(screen.getByText('Could not show round 2: fatal: bad object')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Round changes' }).textContent).toContain('Round 2 — what changed while the agent worked on your comments. Read-only.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(failed.onRetry).toHaveBeenCalled();
});
