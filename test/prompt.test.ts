import { describe, it, expect } from 'vitest';
import { buildPrompt } from '../src/domain/prompt';
import type { Comment } from '../src/domain/types';

const ctx = { repoName: 'migrosapp', mode: 'uncommitted' as const };
const base = { status: 'open' as const, outdated: false, createdAt: 'x' };
const line = (id: string, text: string, code = ['val x = 1'], path = 'src/A.kt', status: Comment['status'] = 'open'): Comment => ({
  ...base, id, status, scope: 'line', text, anchor: { path, side: 'new', startLine: 40, endLine: 39 + code.length, code },
});
const overall = (text: string): Comment => ({ ...base, id: 'o', scope: 'overall', text });
const fileC = (text: string): Comment => ({ ...base, id: 'f', scope: 'file', path: 'src/B.kt', text });

describe('buildPrompt', () => {
  it('includes only open comments', () => {
    const p = buildPrompt(ctx, [line('1', 'fix me'), line('2', 'already sent', ['y'], 'src/A.kt', 'sent'), line('3', 'done', ['z'], 'src/A.kt', 'resolved')]);
    expect(p).toContain('fix me');
    expect(p).not.toContain('already sent');
    expect(p).not.toContain('done');
  });

  it('states repo, mode and base', () => {
    expect(buildPrompt(ctx, [overall('x')])).toContain('migrosapp');
    expect(buildPrompt(ctx, [overall('x')])).toContain('uncommitted changes against HEAD');
    const b = buildPrompt({ repoName: 'migrosapp', mode: 'branch', branch: 'feature/cart', base: 'develop' }, [overall('x')]);
    expect(b).toContain('feature/cart');
    expect(b).toContain('develop');
  });

  it('renders file range and code for line comments', () => {
    const p = buildPrompt(ctx, [line('1', 'handle discounts', ['a', 'b'])]);
    expect(p).toContain('src/A.kt');
    expect(p).toContain('Lines 40-41 (new)');
    expect(p).toContain('```\na\nb\n```');
    expect(p).toContain('handle discounts');
  });

  it('includes a historical line comment without inventing a location', () => {
    const comment = { ...line('legacy', 'Keep this review feedback'), anchor: undefined };
    expect(buildPrompt(ctx, [comment])).toContain('## Unplaced line comments\n- Keep this review feedback');
  });

  it('renders a single line as "Line N"', () => {
    expect(buildPrompt(ctx, [line('1', 't')])).toContain('Line 40 (new)');
  });

  it('renders overall comments before file comments', () => {
    const p = buildPrompt(ctx, [fileC('whole file note'), line('1', 'line note'), overall('general note')]);
    expect(p.indexOf('general note')).toBeLessThan(p.indexOf('whole file note'));
    expect(p.indexOf('general note')).toBeLessThan(p.indexOf('line note'));
    expect(p).toContain('src/B.kt');
  });

  it('returns empty string with no open comments', () => {
    expect(buildPrompt(ctx, [])).toBe('');
    expect(buildPrompt(ctx, [line('1', 'x', ['a'], 'src/A.kt', 'sent')])).toBe('');
  });

  it('fences code containing backticks safely', () => {
    const p = buildPrompt(ctx, [line('1', 't', ['val s = ```'])]);
    expect(p).toContain('````\nval s = ```\n````');
  });

  it('wraps the prompt in the reviewer\'s own text, trimmed, and leaves empty text out', () => {
    const p = buildPrompt(ctx, [overall('x')], { before: '  You are careful.\n', after: 'Run the tests.  ' });
    expect(p.startsWith('You are careful.\n\nPlease address')).toBe(true);
    expect(p.endsWith('- x\n\nRun the tests.\n')).toBe(true);
    expect(buildPrompt(ctx, [overall('x')], { before: '   ', after: '' })).toBe(buildPrompt(ctx, [overall('x')]));
  });

  it('can name the lines without quoting the code', () => {
    const p = buildPrompt(ctx, [line('1', 'handle discounts', ['a', 'b']), { ...line('2', 'moved', ['c']), outdated: true }], { includeCode: false });
    expect(p).toContain('Lines 40-41 (new):\nComment: handle discounts');
    expect(p).toContain('Line 40 (new):\nOutdated: the code may have moved or changed since this comment was written.\nComment: moved');
    expect(p).not.toContain('```');
    expect(buildPrompt(ctx, [line('1', 'x')], { includeCode: true })).toContain('```\nval x = 1\n```');
  });

  it('adds nothing when there are no open comments, whatever the reviewer\'s text', () => {
    expect(buildPrompt(ctx, [], { before: 'b', after: 'a' })).toBe('');
  });
});

it('quotes what a reply answers, since its parent is no longer open', () => {
  const asked = { id: 'q', scope: 'overall' as const, text: 'Why this name?', status: 'answered' as const, outdated: false, createdAt: '2026-01-01' };
  const reply = { ...asked, id: 'r', text: 'Which API?', status: 'open' as const, parentId: 'q' };
  const text = buildPrompt({ repoName: 'demo', mode: 'uncommitted' }, [asked, reply]);
  expect(text).toContain('- Which API?\n(In reply to: "Why this name?")');
  expect(text).not.toContain('- Why this name?');
});
