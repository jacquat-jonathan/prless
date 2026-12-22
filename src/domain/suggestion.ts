import type { Comment } from './types';

/** An opening fence of a suggestion: three or more backticks, then the word. */
const OPENING = /^ {0,3}(`{3,})suggestion[ \t]*$/;

/** The replacement a comment's text proposes for the lines it is on: the lines of its first suggestion block.
 *  An empty list proposes to delete them; undefined means the text has no complete block. */
export function suggestedLines(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => OPENING.test(line));
  if (start < 0) return undefined;
  const fence = OPENING.exec(lines[start])![1].length;
  const end = lines.findIndex((line, i) => i > start && new RegExp(`^ {0,3}\`{${fence},}[ \\t]*$`).test(line));
  return end < 0 ? undefined : lines.slice(start + 1, end);
}

/** A block of code in a fence longer than any run of backticks inside it. */
export function fenced(code: string[], info = ''): string {
  const longest = Math.max(0, ...code.flatMap((line) => [...line.matchAll(/`+/g)].map((match) => match[0].length)));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}${info}`, ...code, fence].join('\n');
}

/** An exact change for the agent to make: the lines `startLine` to `endLine` of `path` become `replacement`. */
export type Suggestion = { path: string; startLine: number; endLine: number; original: string[]; replacement: string[] };

/** The change a comment proposes. Only a comment on lines of the new side can: those are the lines that exist. */
export function suggestionOf({ anchor, text }: Pick<Comment, 'anchor' | 'text'>): Suggestion | undefined {
  if (anchor?.side !== 'new') return undefined;
  const replacement = suggestedLines(text);
  if (!replacement) return undefined;
  const { path, startLine, endLine, code } = anchor;
  return { path, startLine, endLine, original: code, replacement };
}
