import type { Comment, Mode } from './types';
import { changesCommentStatus, threadBefore } from './comment';

export type PromptContext = { repoName: string; mode: Mode; base?: string; head?: string; branch?: string };

/** The reviewer's own additions to every prompt. */
export type PromptOptions = {
  /** Text put before the generated prompt, such as the role or rules the AI tool should follow. */
  before?: string;
  /** Text put after it, such as "Run the tests once everything is fixed." */
  after?: string;
  /** Quote the commented code under each line comment (the default). Without it the prompt only names the lines. */
  includeCode?: boolean;
};

function fenced(code: string[]): string {
  const longest = Math.max(0, ...code.flatMap((l) => [...l.matchAll(/`+/g)].map((m) => m[0].length)));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${code.join('\n')}\n${fence}`;
}

function describeMode(ctx: PromptContext): string {
  if (ctx.mode === 'uncommitted') {
    return ctx.head ? `working tree against stack layer ${ctx.head} (its uncommitted changes and every commit since that layer)` : 'uncommitted changes against HEAD';
  }
  if (ctx.head) return `stack layer ${ctx.head} (base: ${ctx.base ?? 'its base'})`;
  return `branch ${ctx.branch ?? '(current)'} against ${ctx.base ?? 'its base'}`;
}

export function commentsForPrompt(comments: Comment[]): Comment[] {
  return comments.filter((comment) => changesCommentStatus(comment.status, 'confirmCopy'));
}

/** Turn the open comments into a prompt the developer pastes into an AI tool. */
export function buildPrompt(ctx: PromptContext, comments: Comment[], options: PromptOptions = {}): string {
  const open = commentsForPrompt(comments);
  if (open.length === 0) return '';
  const { includeCode = true } = options;
  const before = options.before?.trim();
  const after = options.after?.trim();

  const parts: string[] = [];
  if (before) parts.push(before);
  parts.push(
    `Please address the following review comments on the ${describeMode(ctx)} in ${ctx.repoName}.`,
  );

  // A reply carries what it answers: the earlier comments of its thread may not be open, so they are not in the prompt.
  const say = (c: Comment) => {
    const thread = threadBefore(c, comments);
    if (thread.length === 0) return c.text;
    return `${c.text}\n(In reply to: ${thread.map((entry) => `"${entry.text}"`).join(', then ')})`;
  };

  const overall = open.filter((c) => c.scope === 'overall');
  if (overall.length) parts.push(['## General', ...overall.map((c) => `- ${say(c)}`)].join('\n'));

  const unplaced = open.filter((c) => c.scope === 'line' && !c.anchor);
  if (unplaced.length) parts.push(['## Unplaced line comments', ...unplaced.map((c) => `- ${say(c)}`)].join('\n'));

  const byFile = new Map<string, Comment[]>();
  for (const c of open) {
    if (c.scope === 'overall') continue;
    const path = c.scope === 'file' ? c.path : c.anchor?.path;
    if (path === undefined) continue;
    byFile.set(path, [...(byFile.get(path) ?? []), c]);
  }
  for (const [path, list] of byFile) {
    const blocks = [...list.filter((c) => c.scope === 'file'), ...list.filter((c) => c.scope === 'line')].map((c) => {
      if (c.scope === 'file') return `Whole file:\nComment: ${say(c)}`;
      const a = c.anchor!;
      const range = a.startLine === a.endLine ? `Line ${a.startLine}` : `Lines ${a.startLine}-${a.endLine}`;
      const note = c.outdated
        ? `Outdated: the code${includeCode ? ' below' : ''} may have moved or changed since this comment was written.\n`
        : '';
      const code = includeCode ? `${fenced(a.code)}\n` : '';
      return `${range} (${a.side}):\n${note}${code}Comment: ${say(c)}`;
    });
    parts.push([`## ${path}`, ...blocks].join('\n\n'));
  }
  if (after) parts.push(after);
  return parts.join('\n\n') + '\n';
}
