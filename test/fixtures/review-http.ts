import type { DiffResponse, ReviewErrorResponse } from '../../src/contracts/http/review-contract';
import type { Comment } from '../../src/domain/types';

export const lineComment: Comment = {
  id: 'legacy-line',
  scope: 'line',
  anchor: { path: 'a.txt', side: 'new', startLine: 1, endLine: 1, code: ['two'] },
  text: 'Original comment',
  status: 'sent',
  outdated: false,
  createdAt: '2026-01-04T12:00:00.000Z',
};

export const diffResponse = {
  branch: 'main',
  files: [{
    path: 'a.txt',
    status: 'modified',
    added: 1,
    removed: 1,
    hunks: [{
      header: '@@ -1 +1 @@',
      lines: [{ kind: 'del', oldNo: 1, text: 'one' }, { kind: 'add', newNo: 1, text: 'two' }],
    }],
    collapsedByDefault: false,
    hash: 'example-content-hash',
  }],
  comments: [lineComment],
  viewed: {},
} satisfies DiffResponse;

export const unsupportedReview = {
  status: 409,
  body: {
    code: 'review_unsupported_version',
    error: 'Saved review uses an unsupported version. The original file was preserved.',
  } satisfies ReviewErrorResponse,
};
