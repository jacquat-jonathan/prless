import { reanchor } from '../domain/anchor';
import { applyCommentCommand, createComment, type CommentCommand, type CommentInput, type CommentResult } from '../domain/comment';
import { currentViewed } from '../domain/viewed';
import type { Branches, Query } from './review-model';
import type { Comment, FileDiff } from '../domain/types';

export type ReviewKey = Query & { branch?: string };
export type ReviewData = { comments: Comment[]; viewed: Record<string, string> };

export interface ReviewGit {
  readDiff(repo: string, query: Query): Promise<FileDiff[]>;
  /** The lines of a working-tree file, or at a specific Git ref for non-working-tree stack layers. */
  readFile(repo: string, path: string, ref?: string): Promise<string[]>;
  currentBranch(repo: string): Promise<string>;
  listBranches(repo: string): Promise<Branches>;
}

export interface ReviewStorage {
  update<T>(
    repo: string,
    key: ReviewKey,
    change: (review: ReviewData) => { review: ReviewData; result: T },
  ): Promise<T>;
}

export function createReviewUseCases(
  git: ReviewGit,
  storage: ReviewStorage,
  newIdentity: () => Pick<Comment, 'id' | 'createdAt'>,
) {
  const identify = (query: Query, branch: string): ReviewKey =>
    query.mode === 'branch' ? { ...query, branch } : { mode: 'uncommitted' };

  async function update<T>(
    repo: string,
    query: Query,
    change: (review: ReviewData) => { review: ReviewData; result: T },
  ): Promise<T> {
    const branch = query.mode === 'branch' ? await git.currentBranch(repo) : '';
    return storage.update(repo, identify(query, branch), change);
  }

  return {
    listBranches: (repo: string) => git.listBranches(repo),

    readFileLines: async (repo: string, path: string, ref?: string) => ({
      lines: await (ref ? git.readFile(repo, path, ref) : git.readFile(repo, path)),
    }),

    async readReview(repo: string, query: Query) {
      const branch = await git.currentBranch(repo);
      const files = await git.readDiff(repo, query);
      return storage.update(repo, identify(query, branch), (review) => {
        const viewed = currentViewed(review.viewed, files);
        return {
          review: viewed === review.viewed ? review : { ...review, viewed },
          result: { files, comments: review.comments.map((comment) => reanchor(comment, files)), viewed, branch },
        };
      });
    },

    /** The stored comments and viewed files of a review, as they are: nothing is read from Git or written. */
    readComments: (repo: string, query: Query): Promise<ReviewData> =>
      update(repo, query, (review) => ({ review, result: review })),

    addComment: (repo: string, query: Query, input: CommentInput) =>
      update(repo, query, (review) => {
        const comment = createComment(input, newIdentity());
        return { review: { ...review, comments: [...review.comments, comment] }, result: comment };
      }),

    changeComments: (repo: string, query: Query, ids: string[], command: CommentCommand) =>
      update(repo, query, (review) => {
        const results = new Map<string, CommentResult>(ids.map((id) => [id, { kind: 'missing' }]));
        let changed = false;
        const comments = review.comments.flatMap((comment) => {
          if (!results.has(comment.id)) return [comment];
          const result = applyCommentCommand(comment, command);
          results.set(comment.id, result);
          changed ||= result.kind === 'updated' || result.kind === 'deleted';
          return 'comment' in result ? [result.comment] : [];
        });
        return { review: changed ? { ...review, comments } : review, result: results };
      }),

    setViewed: (repo: string, query: Query, path: string, hash: string | null) =>
      update(repo, query, (review) => {
        const previous = Object.hasOwn(review.viewed, path) ? review.viewed[path] : null;
        if (previous === hash) return { review, result: undefined };

        const viewed = { ...review.viewed, ...(hash === null ? {} : { [path]: hash }) };
        if (hash === null) delete viewed[path];
        return { review: { ...review, viewed }, result: undefined };
      }),
  };
}
