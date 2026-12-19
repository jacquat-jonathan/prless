// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/preact';
import { ClosureNote } from '../../src/adapters/in/preact/components/ClosureNote';
import type { Closure } from '../../src/domain/agent-review';

afterEach(cleanup);

it.each([
  [{ by: 'reviewer', verdict: 'approved' }, 'You approved this review.'],
  [{ by: 'reviewer', verdict: 'approved-commit' }, 'You approved this review and asked the agent to commit.'],
  [{ by: 'reviewer', verdict: 'dismissed' }, 'You closed this review without approving.'],
  [{ by: 'agent', verdict: null }, 'The agent closed this review.'],
  [{ by: 'reviewer', verdict: null }, 'This review is closed.'],
] as const)('says how %o closed the review', (part, heading) => {
  const closure: Closure = { ...part, note: null, at: null };
  render(<ClosureNote closure={closure} />);
  const note = screen.getByRole('note');
  expect(note.className).toBe('agent-closure');
  expect(note.querySelector('.closure-heading')?.textContent).toBe(heading);
  expect(note.querySelector('.md')).toBeNull();
});

it('renders the note as elements only, so markup from the agent cannot inject HTML or script', () => {
  render(<ClosureNote closure={{ by: 'agent', verdict: null, note: 'Stopping: **user asked**\n<script>alert(1)</script><img src=x onerror=alert(2)>', at: null }} />);
  const note = screen.getByRole('note');
  expect(note.querySelector('strong')?.textContent).toBe('user asked');
  expect(note.querySelector('script, img')).toBeNull();
  expect(note.textContent).toContain('<script>alert(1)</script>');
});
