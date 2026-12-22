import { ReviewerError } from '../../../application/review-errors';

/** The file and side an image request names. */
export function imageOf(params: URLSearchParams): { path: string; side: 'old' | 'new' } {
  const path = params.get('path');
  const side = params.get('side');
  if (!path || (side !== 'old' && side !== 'new')) throw new ReviewerError('A file path and a side, old or new, are required');
  return { path, side };
}
