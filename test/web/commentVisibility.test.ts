import { describe, it, expect } from 'vitest';
import { visibleComments } from '../../src/adapters/in/preact/comment-visibility';
import type { Comment } from '../../src/domain/types';

const c = (id: string, status: Comment['status']): Comment => ({
  id, scope: 'overall', text: id, status, outdated: false, createdAt: 'x',
});

describe('comment visibility', () => {
  it('resolved comments are hidden unless shown', () => {
    const list = [c('a', 'open'), c('b', 'resolved'), c('c', 'sent')];
    expect(visibleComments(list, false).map((x) => x.id)).toEqual(['a', 'c']);
    expect(visibleComments(list, true).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
});
