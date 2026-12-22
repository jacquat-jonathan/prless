// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/preact';
import { AgentRounds } from '../../src/adapters/in/preact/components/AgentRounds';
import { UNAVAILABLE_ROUND_REASON } from '../../src/adapters/in/preact/components/RoundPicker';
import type { AgentReply, AgentRound } from '../../src/domain/agent-review';
import type { ReplyOutcome } from '../../src/domain/types';

afterEach(cleanup);

const round = (number: number, summary: string | null, submitted = true): AgentRound => ({
  batchId: `batch-${number}`, number, sentRevisionId: `sent-${number}`, submittedRevisionId: submitted ? `answer-${number}` : null, summary,
  sentAt: '2026-01-01T10:00:00.000Z', answeredAt: submitted ? '2026-01-01T10:05:00.000Z' : null, replies: 0, comparable: submitted, checks: [],
});
let next = 0;
const reply = (batch: number, outcome?: ReplyOutcome): AgentReply => ({
  id: `reply-${++next}`, commentId: `comment-${next}`, batchId: `batch-${batch}`, revisionId: `answer-${batch}`, author: 'agent', text: 'Text',
  ...(outcome ? { outcome } : {}),
});

it('renders nothing before a round is answered', () => {
  const view = render(<AgentRounds rounds={[]} replies={[]} />);
  expect(view.container.innerHTML).toBe('');
  view.rerender(<AgentRounds rounds={[round(1, null, false)]} replies={[]} />);
  expect(view.container.innerHTML).toBe('');
});

it('shows the latest answered round in full with its outcome counts and summary', () => {
  render(
    <AgentRounds
      rounds={[round(1, 'Renamed the **helper**.'), round(2, null, false)]}
      replies={[reply(1, 'fixed'), reply(1, 'fixed'), reply(1, 'wont-fix'), reply(1, 'question'), reply(1), reply(2, 'fixed')]}
    />,
  );
  const section = screen.getByRole('region', { name: 'Agent rounds' });
  expect(section.querySelector('.round-title')?.textContent).toBe('Round 1 · Agent');
  expect(section.querySelector('.round-counts')?.textContent).toBe("2 fixed · 1 won't fix · 1 question · 1 answered");
  expect(section.querySelector('.round-summary strong')?.textContent).toBe('helper');
  expect(section.querySelector('details')).toBeNull();
});

it('says when a round has no summary and leaves out empty counts', () => {
  render(<AgentRounds rounds={[round(1, null)]} replies={[reply(1, 'question')]} />);
  expect(document.querySelector('.round-counts')?.textContent).toBe('1 question');
  expect(screen.getByText('No summary.').className).toBe('round-summary muted');
  render(<AgentRounds rounds={[round(1, null)]} replies={[]} />);
  expect(document.querySelectorAll('.round-counts')).toHaveLength(1);
});

it('collapses earlier rounds, newest first, under a count', () => {
  render(
    <AgentRounds
      rounds={[round(1, 'First'), round(2, 'Second'), round(3, 'Third')]}
      replies={[reply(1, 'fixed'), reply(2, 'wont-fix'), reply(3, 'question')]}
    />,
  );
  const latest = screen.getByRole('region', { name: 'Agent rounds' }).querySelector(':scope > .round');
  expect(latest?.querySelector('.round-title')?.textContent).toBe('Round 3 · Agent');
  const earlier = document.querySelector('details')!;
  expect(earlier.open).toBe(false);
  expect(earlier.querySelector('summary')?.textContent).toBe('Earlier rounds (2)');
  expect([...earlier.querySelectorAll('.round-title')].map((el) => el.textContent)).toEqual(['Round 2 · Agent', 'Round 1 · Agent']);
  expect([...earlier.querySelectorAll('.round-counts')].map((el) => el.textContent)).toEqual(["1 won't fix", '1 fixed']);
});

it('renders a summary as elements only, so markup cannot inject HTML or script', () => {
  const hostile = '<img src=x onerror="alert(1)"> <script>alert(2)</script>\n\n[link](javascript:alert(3)) `<b>code</b>`';
  render(<AgentRounds rounds={[round(1, hostile)]} replies={[]} />);
  const summary = document.querySelector('.round-summary')!;
  expect(summary.querySelector('img, script, b')).toBeNull();
  expect(summary.querySelector('a')).toBeNull();
  expect(summary.textContent).toContain('<script>alert(2)</script>');
  expect(summary.querySelector('code')?.textContent).toBe('<b>code</b>');
});

it('says in words that a round\'s changes are not available, with the reason one click or key away', () => {
  const onShowChanges = vi.fn();
  render(<AgentRounds rounds={[{ ...round(1, null), comparable: false }, round(2, null)]} replies={[]} onShowChanges={onShowChanges} />);
  expect(screen.getByRole('button', { name: 'View round 2 changes' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'View round 1 changes' })).toBeNull();
  const unavailable = screen.getByText('Changes not available');
  expect(unavailable.tagName).toBe('SUMMARY');
  expect(unavailable.parentElement?.textContent).toContain(UNAVAILABLE_ROUND_REASON);
  expect(onShowChanges).not.toHaveBeenCalled();
});
