import { describeTarget, reviewRounds, type AgentReply, type AgentRound, type ReviewSession } from '../domain/agent-review';
import type { Comment, CompareTarget, Verdict } from '../domain/types';
import type { ReviewKey } from './review';

/** A classic review as it is stored, with what it is about. */
export type StoredReview = { id: string; repo: string; key: ReviewKey; comments: Comment[]; updatedAt: string };

export type HistoryEntry = {
  kind: 'classic' | 'agent';
  id: string;
  repoPath: string;
  target: CompareTarget;
  /** What the review compares, in words. */
  title: string;
  branch: string | null;
  updatedAt: string;
  comments: number;
  /** Comments not resolved yet. */
  unresolved: number;
  closed: boolean;
  verdict: Verdict | null;
  /** The first text that matches the search, cut around the match; null without a search or when a name matched. */
  match: string | null;
};
/** A whole review for an export: everything said in it, without the patches. */
export type ReviewExport = HistoryEntry & { discussion: { comments: Comment[]; replies: AgentReply[]; rounds: AgentRound[] } };

type Sources = { classic: () => Promise<StoredReview[]>; agent: () => Promise<ReviewSession[]> };

const MATCH_CONTEXT = 60;

function fromStored({ id, repo, key, comments, updatedAt }: StoredReview): ReviewExport {
  const { branch, ...target } = key;
  return {
    kind: 'classic', id, repoPath: repo, target, title: describeTarget(target, branch), branch: branch ?? null, updatedAt,
    comments: comments.length, unresolved: comments.filter((comment) => comment.status !== 'resolved').length,
    closed: false, verdict: null, match: null, discussion: { comments, replies: [], rounds: [] },
  };
}

function fromSession(review: ReviewSession): ReviewExport {
  const { branch } = review.revisions.at(-1)!;
  const times = [
    ...review.revisions.map((revision) => revision.capturedAt), ...review.comments.map((comment) => comment.createdAt), review.closure?.at ?? '',
  ];
  return {
    kind: 'agent', id: review.id, repoPath: review.repoPath, target: review.target, title: describeTarget(review.target, branch), branch,
    updatedAt: times.sort().at(-1)!,
    comments: review.comments.length, unresolved: review.comments.filter((comment) => comment.status !== 'resolved').length,
    closed: review.closure !== null, verdict: review.closure?.verdict ?? null, match: null,
    discussion: { comments: review.comments, replies: review.replies, rounds: reviewRounds(review) },
  };
}

/** Where every word of the search occurs in a review: a text to show, null when only names match, undefined for no match. */
function find({ repoPath, title, branch, discussion }: ReviewExport, words: string[]): string | null | undefined {
  const names = [repoPath, title, branch ?? ''].join(' ').toLowerCase();
  const texts = [
    ...discussion.comments.flatMap((comment) => [comment.text, comment.anchor?.path ?? comment.path ?? '']),
    ...discussion.replies.map((reply) => reply.text), ...discussion.rounds.map((round) => round.summary ?? ''),
  ];
  const all = [names, ...texts.map((text) => text.toLowerCase())];
  if (!words.every((word) => all.some((text) => text.includes(word)))) return undefined;
  for (const text of texts) {
    const at = Math.min(...words.map((word) => text.toLowerCase().indexOf(word)).filter((index) => index >= 0));
    if (!Number.isFinite(at)) continue;
    const start = Math.max(0, at - MATCH_CONTEXT);
    const end = at + MATCH_CONTEXT;
    return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`;
  }
  return null;
}

/** Every review prless still holds, of both kinds. */
export function createHistory({ classic, agent }: Sources) {
  const all = async () => [...(await classic()).map(fromStored), ...(await agent()).map(fromSession)];
  return {
    /** Newest first; with a search, only the reviews in which every word occurs. */
    async list(search = ''): Promise<HistoryEntry[]> {
      const words = search.toLowerCase().split(/\s+/).filter(Boolean);
      const found: HistoryEntry[] = [];
      for (const review of await all()) {
        const match = words.length ? find(review, words) : null;
        const { discussion: _, ...entry } = review;
        if (match !== undefined) found.push({ ...entry, match });
      }
      return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    read: async (kind: HistoryEntry['kind'], id: string): Promise<ReviewExport | undefined> =>
      (await all()).find((review) => review.kind === kind && review.id === id),
  };
}

const VERDICTS: Record<Verdict, string> = { approved: 'Approved', 'approved-commit': 'Approved, commit asked for', dismissed: 'Closed without approving' };
const indent = (text: string) => text.split('\n').map((line) => (line ? `  ${line}` : line)).join('\n');

/** A review as a Markdown document: what it compared, the rounds, and every thread under its file. */
export function exportMarkdown(review: ReviewExport): string {
  const { comments, replies, rounds } = review.discussion;
  const state = review.kind === 'agent' && review.closed ? (review.verdict ? VERDICTS[review.verdict] : 'Closed') : 'Open';
  const parts = [
    `# Review of ${review.repoPath.split(/[\\/]/).at(-1)}: ${review.title}`,
    `- Repository: ${review.repoPath}\n- State: ${state}\n- Last change: ${review.updatedAt}`,
  ];
  for (const { number, summary, checks } of rounds) {
    const ran = checks.map(({ name, status }) => `${name}: ${status}`).join(', ');
    if (summary || ran) parts.push([`## Round ${number}`, summary, ran && `Checks: ${ran}`].filter(Boolean).join('\n\n'));
  }
  const ids = new Set(comments.map((comment) => comment.id));
  const say = (comment: Comment, depth: number): string => {
    const { anchor } = comment;
    const place = depth || !anchor ? '' : ` line${anchor.startLine === anchor.endLine ? ` ${anchor.startLine}` : `s ${anchor.startLine}-${anchor.endLine}`}${anchor.side === 'old' ? ' (old)' : ''}`;
    const tags = [comment.label, depth ? undefined : comment.status].filter(Boolean).join(', ');
    const own = `- **Reviewer**${place}${tags ? ` (${tags})` : ''}:\n\n${indent(comment.text)}`;
    const answers = replies.filter((reply) => reply.commentId === comment.id)
      .map((reply) => `- **Agent**${reply.outcome ? ` (${reply.outcome})` : ''}:\n\n${indent(reply.text)}`);
    const nested = comments.filter((candidate) => candidate.parentId === comment.id).map((candidate) => say(candidate, depth + 1));
    return [own, ...[...answers, ...nested].map(indent)].join('\n\n');
  };
  const threads = new Map<string, string[]>();
  for (const comment of comments.filter((candidate) => !candidate.parentId || !ids.has(candidate.parentId))) {
    const file = comment.anchor?.path ?? comment.path ?? 'General';
    threads.set(file, [...threads.get(file) ?? [], say(comment, 0)]);
  }
  for (const [file, said] of threads) parts.push([`## ${file}`, ...said].join('\n\n'));
  return `${parts.join('\n\n')}\n`;
}
