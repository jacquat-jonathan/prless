import type { Comment, Mode } from './types';
import { changesCommentStatus, threadBefore } from './comment';
import { fenced, suggestionOf } from './suggestion';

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

/** Whether a ref is a full commit ID, as the page uses to show commits. */
export const isSha = (ref: string) => /^(?:[\da-f]{40}|[\da-f]{64})$/.test(ref);
/** A ref for people: a full commit ID is cut to ten characters. */
export const shortRef = (ref: string) => (isSha(ref) ? ref.slice(0, 10) : ref);

function describeMode(ctx: PromptContext): string {
  if (ctx.mode === 'uncommitted') {
    return ctx.head ? `working tree against stack layer ${ctx.head} (its uncommitted changes and every commit since that layer)` : 'uncommitted changes against HEAD';
  }
  if (ctx.head && isSha(ctx.head)) return `commits up to ${ctx.head.slice(0, 10)}, from ${shortRef(ctx.base ?? 'their base')}`;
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
  if (open.some((c) => c.label)) {
    parts.push('Labels: [blocking] must be fixed, [nit] is optional polish, [question] wants an answer rather than a change.');
  }

  // A reply carries what it answers: the earlier comments of its thread may not be open, so they are not in the prompt.
  const say = (c: Comment) => {
    const thread = threadBefore(c, comments);
    const labelled = c.label ? `[${c.label}] ${c.text}` : c.text;
    const text = suggestionOf(c) ? `${labelled}\n(Replace the lines above with exactly the code in the suggestion block.)` : labelled;
    if (thread.length === 0) return text;
    return `${text}\n(In reply to: ${thread.map((entry) => `"${entry.text}"`).join(', then ')})`;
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
