import type { Branches, ChangesSince, Commit, DiffResponse, FileImage, RepoInfo } from '../../application/review-model';
import type { AgentNote } from '../../domain/notes';
import { isAnchor, isNonemptyString, isRecord, isSavedComment } from '../review-value';
import type { Comment, FileDiff, Hunk, Line } from '../../domain/types';

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isLine(value: unknown): value is Line {
  if (!isRecord(value) || typeof value.text !== 'string') return false;
  const { kind, oldNo, newNo } = value;
  if (kind === 'add') return oldNo === undefined && isCount(newNo);
  if (kind === 'del') return isCount(oldNo) && newNo === undefined;
  return kind === 'context' && isCount(oldNo) && isCount(newNo);
}

function isHunk(value: unknown): value is Hunk {
  return isRecord(value) && isNonemptyString(value.header) && Array.isArray(value.lines) && value.lines.every(isLine);
}

const fileStatuses: ReadonlySet<unknown> = new Set<FileDiff['status']>(['added', 'deleted', 'modified', 'renamed', 'binary']);

export function isFileDiff(value: unknown): value is FileDiff {
  return isRecord(value) && isNonemptyString(value.path) && (value.oldPath === undefined || isNonemptyString(value.oldPath))
    && fileStatuses.has(value.status) && isCount(value.added) && isCount(value.removed)
    && Array.isArray(value.hunks) && value.hunks.every(isHunk)
    && typeof value.collapsedByDefault === 'boolean' && isNonemptyString(value.hash);
}

export function isDiff(value: unknown, checkComment = isSavedComment): value is DiffResponse {
  return isRecord(value) && isNonemptyString(value.branch)
    && Array.isArray(value.files) && value.files.every(isFileDiff)
    && Array.isArray(value.comments) && value.comments.every(checkComment)
    && isRecord(value.viewed) && Object.values(value.viewed).every(isNonemptyString)
    && (value.notes === undefined || (Array.isArray(value.notes) && value.notes.every(isNote)))
    && (value.lookedAt === undefined || value.lookedAt === null || isNonemptyString(value.lookedAt));
}

function isNote(value: unknown): value is AgentNote {
  return isRecord(value) && isNonemptyString(value.id) && isNonemptyString(value.text) && isAnchor(value.anchor);
}

export function isLookedAt(value: unknown): value is { at: string } {
  return isRecord(value) && isNonemptyString(value.at);
}

export function isChangesSince(value: unknown): value is ChangesSince | null {
  return value === null || (isRecord(value) && isNonemptyString(value.at) && Array.isArray(value.files) && value.files.every(isFileDiff));
}

function isCommit(value: unknown): value is Commit {
  return isRecord(value) && isNonemptyString(value.sha) && (value.parent === null || isNonemptyString(value.parent))
    && [value.at, value.author, value.subject].every((text) => typeof text === 'string');
}

export function isCommits(value: unknown): value is Commit[] {
  return Array.isArray(value) && value.every(isCommit);
}

export function isImage(value: unknown): value is FileImage | null {
  return value === null || (isRecord(value) && typeof value.type === 'string' && /^image\/[\w.+-]+$/.test(value.type) && typeof value.data === 'string');
}

function isRepo(value: unknown): value is RepoInfo {
  return isRecord(value) && isNonemptyString(value.id) && isNonemptyString(value.name) && isNonemptyString(value.path);
}

export function isRepos(value: unknown): value is RepoInfo[] {
  return Array.isArray(value) && value.every(isRepo);
}

function isStackLayer(value: unknown): boolean {
  return isRecord(value) && isNonemptyString(value.name) && isNonemptyString(value.base)
    && isCount(value.commits) && typeof value.current === 'boolean';
}

export function isBranches(value: unknown): value is Branches {
  return isRecord(value) && Array.isArray(value.local) && value.local.every(isNonemptyString)
    && Array.isArray(value.remote) && value.remote.every(isNonemptyString)
    && (value.defaultBase === null || isNonemptyString(value.defaultBase))
    && (value.stack === undefined || (Array.isArray(value.stack) && value.stack.every(isStackLayer)));
}

export function isRegistered(value: unknown): value is { id: string } {
  return isRecord(value) && isNonemptyString(value.id);
}

export function isPickedRepo(value: unknown): value is { path: string | null } {
  return isRecord(value) && (value.path === null || isNonemptyString(value.path));
}

export function isFileLines(value: unknown): value is { lines: string[] } {
  return isRecord(value) && Array.isArray(value.lines) && value.lines.every((line) => typeof line === 'string');
}

export function isAck(value: unknown): value is { ok: true } {
  return isRecord(value) && value.ok === true;
}

export function isEdited(value: unknown, checkComment = isSavedComment): value is Comment | null {
  return value === null || checkComment(value);
}

export class ReviewHttpError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

export function decodeHttpError(value: unknown, status: number, statusText: string): ReviewHttpError {
  const message = isRecord(value) && isNonemptyString(value.error) ? value.error : statusText || `HTTP ${status}`;
  const code = isRecord(value) && isNonemptyString(value.code) ? value.code : undefined;
  return new ReviewHttpError(message, status, code);
}
