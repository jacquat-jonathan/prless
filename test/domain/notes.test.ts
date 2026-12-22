import { expect, it } from 'vitest';
import { areChecks, type ReviewSession } from '../../src/domain/agent-review';
import { addNotes, currentNotes, dismissNotes, MAX_NOTES } from '../../src/domain/notes';
import type { FileDiff } from '../../src/domain/types';

const files: FileDiff[] = [{
  path: 'a.ts', status: 'modified', added: 2, removed: 1, collapsedByDefault: false, hash: 'h',
  hunks: [{ header: '@@', lines: [
    { kind: 'context', oldNo: 4, newNo: 4, text: 'same' }, { kind: 'del', oldNo: 5, text: 'gone' },
    { kind: 'add', newNo: 5, text: 'first' }, { kind: 'add', newNo: 6, text: 'second' },
  ] }],
}];
const review = () => ({} as ReviewSession);
let n = 0;
const identity = () => ({ id: `n${++n}`, createdAt: '2026-01-01T00:00:00.000Z' });

it('adds notes on lines of either side with the code they are about', () => {
  const session = review();
  expect(addNotes(session, [
    { path: 'a.ts', line: 5, endLine: 6, text: '  Look here ' }, { path: 'a.ts', line: 5, side: 'old', text: 'Was needed' },
  ], files, identity)).toBe(2);
  expect(session.notes!.map(({ anchor, text }) => [text, anchor])).toEqual([
    ['Look here', { path: 'a.ts', side: 'new', startLine: 5, endLine: 6, code: ['first', 'second'] }],
    ['Was needed', { path: 'a.ts', side: 'old', startLine: 5, endLine: 5, code: ['gone'] }],
  ]);
  dismissNotes(session, [session.notes![0].id]);
  expect(currentNotes(session.notes!, files).map((note) => [note.text, note.outdated])).toEqual([['Was needed', false]]);
  expect(currentNotes(session.notes!, [])[0].outdated).toBe(true);
});

it.each([
  [{ path: 'a.ts', line: 7, text: 'x' }, 'a.ts:7 (new side) is not in the diff'],
  [{ path: 'a.ts', line: 6, endLine: 7, text: 'x' }, 'a.ts:7 (new side)'],
  [{ path: 'b.ts', line: 5, text: 'x' }, 'b.ts:5'],
  [{ path: 'a.ts', line: 6, side: 'old' as const, text: 'x' }, 'a.ts:6 (old side)'],
  [{ path: 'a.ts', line: 6, endLine: 5, text: 'x' }, 'endLine must not be before line'],
  [{ path: 'a.ts', line: 5, text: '  ' }, 'A note needs text'],
  [{ path: 'a.ts', line: 5, text: 'x'.repeat(4001) }, 'at most 4000 characters'],
])('refuses %o, and every note sent with it', (note, message) => {
  const session = review();
  expect(() => addNotes(session, [{ path: 'a.ts', line: 5, text: 'ok' }, note], files, identity)).toThrow(message);
  expect(session.notes).toBeUndefined();
});

it('holds a limited number of notes', () => {
  const session = review();
  const note = { path: 'a.ts', line: 5, text: 'x' };
  expect(addNotes(session, Array.from({ length: MAX_NOTES }, () => note), files, identity)).toBe(MAX_NOTES);
  expect(() => addNotes(session, [note], files, identity)).toThrow(`at most ${MAX_NOTES}`);
  const empty = review();
  dismissNotes(empty, ['x']);
  expect(empty.notes).toBeUndefined();
});

it('accepts only checks a round can hold', () => {
  const check = { name: 'npm test', status: 'passed' };
  for (const good of [[], [check], [{ ...check, detail: '12 tests' }], Array(20).fill(check), [{ ...check, name: 'x'.repeat(80) }]]) expect(areChecks(good)).toBe(true);
  for (const bad of [
    null, {}, [null], ['x'], Array(21).fill(check), [{ ...check, name: ' ' }], [{ ...check, name: 'x'.repeat(81) }], [{ ...check, status: 'ok' }],
    [{ ...check, detail: '' }], [{ ...check, detail: 'x'.repeat(1001) }], [{ ...check, detail: 3 }], [{ status: 'passed' }],
  ]) expect(areChecks(bad)).toBe(false);
});
