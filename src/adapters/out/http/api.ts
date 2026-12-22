import type { CommentStatusAction } from '../../../domain/comment';
import type { CommentStatus } from '../../../domain/types';
import type { NewComment, Query } from '../../../contracts/http/review-contract';
import { isComment } from '../../../contracts/review-value';
import { isAgentInvitation } from '../../../contracts/http/agent-value';
import { decodeHttpError, isAck, isBranches, isDiff, isEdited, isFileLines, isPickedRepo, isRegistered, isRepos } from '../../../contracts/http/review-response';
export type { Branches, DiffResponse, NewComment, Query, RepoInfo } from '../../../contracts/http/review-contract';

/** The server's key, given to the page in its link; kept in memory here and added to every request. */
let key: string | null = null;
export function setServerKey(value: string | null) {
  key = value;
}

export async function call<T>(url: string, valid: (body: unknown) => body is T, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (key !== null) headers.set('x-prless-key', key);
  const res = await fetch(url, key === null ? init : { ...init, headers });
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) throw decodeHttpError(body, res.status, res.statusText);
  if (!valid(body)) throw new Error('Reviewer server returned an invalid response.');
  return body;
}
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const qs = (q: Query) =>
  `?mode=${q.mode}${q.base ? `&base=${encodeURIComponent(q.base)}` : ''}${q.head ? `&head=${encodeURIComponent(q.head)}` : ''}`;
const r = (id: string) => `/api/repos/${id}`;

const statusByAction = {
  confirmCopy: 'sent',
  resolve: 'resolved',
  reopen: 'open',
} satisfies Record<CommentStatusAction, CommentStatus>;

export const api = {
  repos: () => call('/api/repos', isRepos),
  addRepo: (path: string) => call('/api/repos', isRegistered, json('POST', { path })),
  pickRepo: () => call('/api/repos/pick', isPickedRepo, json('POST', {})),
  branches: (id: string) => call(`${r(id)}/branches`, isBranches),
  diff: (id: string, q: Query) => call(`${r(id)}/diff${qs(q)}`, isDiff),
  fileLines: (id: string, path: string, ref?: string) =>
    call(`${r(id)}/file?path=${encodeURIComponent(path)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`, isFileLines),
  addComment: (id: string, q: Query, c: NewComment) => call(`${r(id)}/comments${qs(q)}`, isComment, json('POST', c)),
  editComment: (id: string, q: Query, cid: string, text: string) =>
    call(`${r(id)}/comments/${cid}${qs(q)}`, isEdited, json('PATCH', { text })),
  deleteComment: (id: string, q: Query, cid: string) =>
    call(`${r(id)}/comments/${cid}${qs(q)}`, isAck, { method: 'DELETE' }),
  changeCommentStatus: (id: string, q: Query, ids: string[], action: CommentStatusAction) =>
    call(`${r(id)}/comments/status${qs(q)}`, isAck, json('POST', { ids, status: statusByAction[action] })),
  setViewed: (id: string, q: Query, path: string, hash: string | null) =>
    call(`${r(id)}/viewed${qs(q)}`, isAck, json('POST', { path, hash })),
  inviteAgent: (id: string, q: Query) => call(`${r(id)}/agent-review${qs(q)}`, isAgentInvitation, json('POST', {})),
};

/** Calls onChange whenever the server reports that the repo changed. Returns an unsubscribe function. */
export function subscribe(repoId: string, onChange: () => void): () => void {
  const es = new EventSource(`${r(repoId)}/events${key === null ? '' : `?${new URLSearchParams({ key })}`}`);
  es.addEventListener('changed', () => onChange());
  // The initial open closes the race between the first read and establishing the stream;
  // subsequent opens reconcile changes missed while disconnected.
  es.addEventListener('open', () => onChange());
  return () => es.close();
}
