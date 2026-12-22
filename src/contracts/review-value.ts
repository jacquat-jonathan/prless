import type { CommentInput } from '../domain/comment';
import type { Anchor, Comment, CommentLabel } from '../domain/types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isLineNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isAnchor(value: unknown): value is Anchor {
  if (!isRecord(value)) return false;
  const { path, side, startLine, endLine, code } = value;
  return isNonemptyString(path) && (side === 'old' || side === 'new')
    && isLineNumber(startLine) && isLineNumber(endLine) && endLine >= startLine
    && Array.isArray(code) && code.length === endLine - startLine + 1
    && code.every((line: unknown) => typeof line === 'string');
}

const LABELS: readonly unknown[] = ['blocking', 'nit', 'question'];

export function isCommentLabel(value: unknown): value is CommentLabel {
  return LABELS.includes(value);
}

export function decodeCommentInput(value: Record<string, unknown>): CommentInput | undefined {
  const { scope, text, anchor, path, parentId, label } = value;
  if (typeof text !== 'string') return;
  if (parentId !== undefined && !isNonemptyString(parentId)) return;
  if (label !== undefined && !isCommentLabel(label)) return;
  const reply = { ...(parentId === undefined ? {} : { parentId }), ...(label === undefined ? {} : { label }) };
  if (scope === 'overall' && path === undefined && anchor === undefined) return { scope, text, ...reply };
  if (scope === 'file' && isNonemptyString(path) && anchor === undefined) return { scope, text, path, ...reply };
  if (scope === 'line' && path === undefined && isAnchor(anchor)) return { scope, text, anchor, ...reply };
}

function validateComment(value: unknown, allowLegacyLine: boolean): value is Comment {
  if (!isRecord(value)) return false;
  const { id, status, outdated, createdAt } = value;
  // Older text-only edits removed the anchor from persisted line comments.
  const legacyLine = allowLegacyLine && value.scope === 'line' && value.anchor === undefined
    && value.path === undefined && typeof value.text === 'string';
  if (!legacyLine && !decodeCommentInput(value)) return false;
  return isNonemptyString(id) && isNonemptyString(createdAt) && Number.isFinite(Date.parse(createdAt))
    && typeof outdated === 'boolean' && (status === 'open' || status === 'sent' || status === 'answered' || status === 'resolved');
}

export function isComment(value: unknown): value is Comment {
  return validateComment(value, false);
}

export function isSavedComment(value: unknown): value is Comment {
  return validateComment(value, true);
}
