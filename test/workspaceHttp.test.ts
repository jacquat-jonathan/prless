import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createPresence } from '../src/adapters/in/http/presence';
import { createPreferences } from '../src/adapters/out/filesystem/preferences';
import { createApp } from '../src/bootstrap/server';
import { isChangesSince, isCommits, isDiff, isImage, isLookedAt } from '../src/contracts/http/review-response';
import { isExport, isHistory, isOpenedReview, isWorkspace } from '../src/contracts/http/workspace-value';
import { makeTmpRepo } from './helpers/tmpRepo';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function setup() {
  const repo = await makeTmpRepo({ 'a.txt': 'one\n', 'logo.png': 'old' });
  await repo.write('a.txt', 'two\nthree\n');
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-data-'));
  const app = createApp({ key: null, dataDir });
  const base = `http://127.0.0.1:${await app.start(0)}`;
  closers.push(() => app.close());
  const id = await app.registerRepo(repo.dir);
  const api = async (method: string, path: string, body?: unknown, token?: string) => {
    const response = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const join_ = async () => {
    const { body } = await api('POST', '/api/agent/reviews', { path: repo.dir, protocol: 4 });
    return body as { reviewId: string; agentToken: string; url: string; notesWanted: boolean; pageOpen: boolean };
  };
  return { repo, dataDir, id, api, join: join_ };
}

it('counts a page as open until it leaves or goes quiet', () => {
  let now = 0;
  const presence = createPresence(() => now);
  expect(presence.anyOpen()).toBe(false);
  presence.seen('one');
  presence.seen('two');
  presence.left('one');
  now = 90_000;
  expect(presence.anyOpen()).toBe(true);
  now = 90_001;
  expect(presence.anyOpen()).toBe(false);
});

it('keeps preferences, and starts from the defaults when the file is unreadable', async () => {
  const dataDir = join(await mkdtemp(join(tmpdir(), 'reviewer-data-')), 'new');
  const preferences = createPreferences(dataDir);
  expect(preferences.read()).toEqual({ agentNotes: false });
  expect(preferences.write({ agentNotes: true })).toEqual({ agentNotes: true });
  expect(createPreferences(dataDir).read()).toEqual({ agentNotes: true });
  for (const broken of ['{', '[]', '{"agentNotes":"yes"}']) {
    await writeFile(join(dataDir, 'preferences.json'), broken);
    expect(preferences.read()).toEqual({ agentNotes: false });
  }
});

it('lists everything to review, tells a joining agent that a page is open, and opens a review for the page', async () => {
  const { id, api, join: joinReview } = await setup();
  expect((await joinReview()).pageOpen).toBe(false);
  const { status, body } = await api('GET', '/api/workspace?page=p1');
  expect(status).toBe(200);
  expect(isWorkspace(body)).toBe(true);
  expect(body.repos).toMatchObject([{ id }]);
  expect(body.reviews).toHaveLength(1);
  const joined = await joinReview();
  expect(joined.pageOpen).toBe(true);
  const opened = await api('POST', `/api/workspace/reviews/${joined.reviewId}/open`, {});
  expect(isOpenedReview(opened.body)).toBe(true);
  expect((await api('GET', `/api/agent/reviews/${joined.reviewId}`, undefined, opened.body.reviewerToken)).status).toBe(200);
  expect((await api('POST', '/api/workspace/reviews/00000000-0000-4000-8000-000000000000/open', {})).status).toBe(404);
  await api('POST', '/api/workspace/leave', { page: 'p1' });
  expect((await api('POST', '/api/workspace/leave', {})).status).toBe(200);
  expect((await joinReview()).pageOpen).toBe(false);
  expect((await api('GET', '/api/workspace/other')).status).toBe(404);
});

it('takes notes only once the user turned them on, shows them, and lets the reviewer dismiss them', async () => {
  const { api, join: joinReview, id } = await setup();
  const first = await joinReview();
  expect(first.notesWanted).toBe(false);
  const notes = [{ path: 'a.txt', line: 2, text: 'Is this needed?' }];
  const route = (review: string) => `/api/agent/reviews/${review}/notes`;
  expect((await api('POST', route(first.reviewId), { notes }, first.agentToken)).status).toBe(409);
  expect((await api('PUT', '/api/preferences', { agentNotes: 'yes' })).status).toBe(400);
  expect((await api('PUT', '/api/preferences', { agentNotes: true })).body).toEqual({ agentNotes: true });
  expect((await api('GET', '/api/preferences')).body).toEqual({ agentNotes: true });

  const review = await joinReview();
  expect(review.notesWanted).toBe(true);
  for (const bad of [undefined, [], ['x'], [{ path: 'a.txt', line: 0, text: 'x' }], [{ path: 'a.txt', line: 1.5, text: 'x' }], [{ path: 'a.txt', line: 1, side: 'left', text: 'x' }], [{ path: 'a.txt', line: 1 }], [{ path: 'a.txt', line: 9, text: 'x' }]]) {
    expect((await api('POST', route(review.reviewId), { notes: bad }, review.agentToken)).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await api('POST', route(review.reviewId), { notes }, review.agentToken)).status).toBe(200);
  const { reviewerToken } = (await api('POST', `/api/workspace/reviews/${review.reviewId}/open`, {})).body;
  const diff = async () => (await api('GET', `/api/repos/${id}/diff?review=${review.reviewId}`, undefined, reviewerToken)).body;
  const shown = await diff();
  expect(isDiff(shown)).toBe(true);
  expect(shown.notes).toMatchObject([{ text: 'Is this needed?', anchor: { startLine: 2, code: ['three'] } }]);
  await api('POST', `/api/agent/reviews/${review.reviewId}/dismiss-notes`, { ids: [shown.notes[0].id] }, reviewerToken);
  expect((await diff()).notes).toEqual([]);
});

it('serves commits, images, the last look and the history of a classic review', async () => {
  const { api, id, repo, dataDir } = await setup();
  const at = `/api/repos/${id}`;
  const commits = await api('GET', `${at}/commits?mode=uncommitted`);
  expect(isCommits(commits.body) && commits.body).toHaveLength(1);
  await repo.write('logo.png', 'new');
  const image = await api('GET', `${at}/image?mode=uncommitted&path=logo.png&side=new`);
  expect(isImage(image.body)).toBe(true);
  expect(Buffer.from(image.body.data, 'base64').toString()).toBe('new');
  for (const query of ['path=logo.png', 'side=new', 'path=logo.png&side=left', 'path=a.txt&side=new']) {
    expect((await api('GET', `${at}/image?mode=uncommitted&${query}`)).status, query).toBe(400);
  }
  expect((await api('GET', `${at}/since?mode=uncommitted`)).body).toBeNull();
  const marked = await api('POST', `${at}/looked-at?mode=uncommitted`, {});
  expect(isLookedAt(marked.body)).toBe(true);
  await repo.write('new.txt', 'x\n');
  const since = await api('GET', `${at}/since?mode=uncommitted`);
  expect(isChangesSince(since.body)).toBe(true);
  expect(since.body.files.map((file: { path: string }) => file.path)).toEqual(['new.txt']);
  expect((await api('GET', `${at}/diff?mode=uncommitted`)).body.lookedAt).toBe(marked.body.at);

  const added = await api('POST', `${at}/comments?mode=uncommitted`, { scope: 'overall', text: 'Find me', label: 'question' });
  expect(added.body.label).toBe('question');
  const edit = (label: unknown) => api('PATCH', `${at}/comments/${added.body.id}?mode=uncommitted`, { text: 'Find me', label });
  expect((await edit('nit')).body.label).toBe('nit');
  expect((await edit(undefined)).body.label).toBe('nit');
  expect((await edit('urgent')).status).toBe(400);
  expect((await edit(null)).body).not.toHaveProperty('label');
  expect((await api('POST', `${at}/comments?mode=uncommitted`, { scope: 'overall', text: 'x', label: 'urgent' })).status).toBe(400);

  const history = await api('GET', '/api/history?search=find');
  expect(isHistory(history.body)).toBe(true);
  expect(history.body).toMatchObject([{ kind: 'classic', repoPath: repo.dir, match: 'Find me' }]);
  const exported = await api('GET', `/api/history/classic/${history.body[0].id}`);
  expect(isExport(exported.body)).toBe(true);
  expect(exported.body.markdown).toContain('Find me');
  expect((await api('GET', '/api/history/agent/none')).status).toBe(404);
  expect((await api('GET', '/api/history?search=nothing')).body).toEqual([]);
  // The history needs no repository, only what prless stored.
  expect(await readFile(join(dataDir, 'repos', `${history.body[0].id}.json`), 'utf8')).toContain('Find me');
});
