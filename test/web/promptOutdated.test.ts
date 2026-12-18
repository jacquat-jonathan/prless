import { describe, it, expect } from 'vitest';
import { buildPrompt } from '../../src/domain/prompt';
import type { Comment } from '../../src/domain/types';

const ctx = { repoName: 'migrosapp', mode: 'uncommitted' as const };
const line = (outdated: boolean): Comment => ({
  id: '1', scope: 'line', text: 'fix this', status: 'open', outdated, createdAt: 'x',
  anchor: { path: 'A.kt', side: 'new', startLine: 40, endLine: 40, code: ['val x = 1'] },
});

describe('buildPrompt with outdated comments', () => {
  it('tells the AI that an outdated comment may point at moved or changed code', () => {
    const p = buildPrompt(ctx, [line(true)]);
    expect(p).toMatch(/outdated/i);
    expect(p).toContain('fix this');
    expect(p).toContain('val x = 1');
  });

  it('adds no such note to a comment that still matches the code', () => {
    expect(buildPrompt(ctx, [line(false)])).not.toMatch(/outdated/i);
  });
});
