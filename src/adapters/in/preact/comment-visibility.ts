import type { Comment } from '../../../domain/types';

export const visibleComments = (comments: Comment[], showResolved: boolean): Comment[] =>
  showResolved ? comments : comments.filter((c) => c.status !== 'resolved');
