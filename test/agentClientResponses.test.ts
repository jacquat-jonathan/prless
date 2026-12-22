import { PROTOCOL } from '../src/adapters/out/local/server-info';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkoutRoot } from '../src/adapters/out/git/git';
import { createAgentClient } from '../src/adapters/out/http/agent-cli-client';
import { lineComment } from './fixtures/review-http';

const deps = { checkoutRoot, openBrowser: async () => ({ status: 'opened' as const }) };

it('refuses wrong-review response identities before writing bindings or feedback', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reviewer-agent-response-'));
  const id = randomUUID();
  const batch = randomUUID();
  const token = 'a'.repeat(43);
  const joinTarget = { target: { mode: 'uncommitted' }, branch: 'main', notesWanted: false, pageOpen: false };
  let result: unknown;
  let error = false;
  let calls = 0;
  const server = createServer((request, response) => {
    if (request.url !== '/api/agent/health') calls++;
    if (request.url === '/api/agent/health') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ protocol: PROTOCOL, pid: process.pid }));
    } else if (error) {
      response.writeHead(502);
      response.end('gateway unavailable');
    } else {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(result));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  try {
    await writeFile(join(directory, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    const client = createAgentClient(directory, deps);
    result = { reviewId: id, agentToken: token, url: `${origin}/?review=${randomUUID()}`, repoId: 'repo', repoPath: '/repo', ...joinTarget };
    await expect(client.join('/repo')).rejects.toThrow('invalid review URL');
    expect(await readdir(directory)).toEqual(['server-key', 'server.json']);
    result = { reviewId: id, agentToken: token, url: `${origin}/?review=${id}`, repoId: 'repo', repoPath: '/repo', ...joinTarget };
    await expect(client.join('/repo')).resolves.toEqual({
      reviewId: id, url: `${origin}/?review=${id}`, reused: false, invited: false, activeBatchId: null, browser: { status: 'opened' },
      target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
    });

    // The binding now exists: status and link answers are checked as strictly.
    const status = {
      reviewId: randomUUID(), repoId: 'repo', repoPath: '/repo', branch: 'main', createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z', closed: false, activeBatchId: null, batchDelivered: false,
      rounds: 0, openComments: 0, reviewerConnected: false, notesWanted: false, target: { mode: 'uncommitted' },
    };
    result = status;
    await expect(client.list({ all: true })).rejects.toThrow('different review');
    result = { ...status, reviewId: id, rounds: -1 };
    await expect(client.list({ all: true })).rejects.toThrow('invalid agent response');
    error = true;
    await expect(client.list({ all: true })).rejects.toThrow('HTTP 502');
    error = false;
    result = { reviewId: randomUUID(), url: `${origin}/?review=${id}`, pageOpen: false };
    await expect(client.reopen(id, { open: false })).rejects.toThrow('different review');
    result = { reviewId: id, url: `http://127.0.0.1:1/?review=${id}`, pageOpen: false };
    await expect(client.reopen(id, { open: false })).rejects.toThrow('invalid review URL');
    const link = `${origin}/?review=${id}`;
    result = { reviewId: id, url: link, pageOpen: false };
    await expect(client.reopen(id, { open: false })).resolves.toEqual({ reviewId: id, url: link, browser: { status: 'skipped', reason: 'disabled' } });
    for (const missing of ['repoId', 'repoPath', 'branch']) {
      result = { reviewId: id, agentToken: token, url: `${origin}/?review=${id}`, repoId: 'repo', repoPath: '/repo', ...joinTarget, [missing]: '' };
      await expect(client.join('/repo')).rejects.toThrow('invalid agent response');
    }

    result = { kind: 'superseded', reviewId: id };
    calls = 0;
    await expect(client.wait(id, new AbortController().signal)).resolves.toEqual({ kind: 'superseded', reviewId: id });
    expect(calls).toBe(1);
    result = { kind: 'superseded', reviewId: randomUUID() };
    await expect(client.wait(id, new AbortController().signal)).rejects.toThrow('different review');
    result = { kind: 'superseded' };
    await expect(client.wait(id, new AbortController().signal)).rejects.toThrow('invalid agent response');

    result = { kind: 'batch', reviewId: id, batch: { id: '../unrelated', revisionId: randomUUID(), comments: [] } };
    await expect(client.wait(id, new AbortController().signal)).rejects.toThrow('invalid agent response');
    result = {
      kind: 'batch', reviewId: id,
      batch: { id: batch, revisionId: randomUUID(), comments: [{ ...lineComment, anchor: undefined }] },
    };
    await expect(client.wait(id, new AbortController().signal)).rejects.toThrow('invalid agent response');
    result = { kind: 'batch', reviewId: randomUUID(), batch: { id: batch, revisionId: randomUUID(), comments: [] } };
    await expect(client.wait(id, new AbortController().signal)).rejects.toThrow('different review');
    expect(await readdir(directory)).not.toContain('agent-feedback');

    result = { kind: 'submitted', reviewId: id, batchId: randomUUID(), revisionId: randomUUID() };
    await expect(client.submit(id, batch, [])).rejects.toThrow('different review or batch');
    error = true;
    await expect(client.submit(id, batch, [])).rejects.toThrow('HTTP 502');
  } finally {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
});

it('sends the replies with their outcomes and the summary, and passes the warning back', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reviewer-agent-submit-'));
  const id = randomUUID();
  const batch = randomUUID();
  const bodies: unknown[] = [];
  const answer = { kind: 'submitted', reviewId: id, batchId: batch, revisionId: randomUUID(), warning: 'HEAD moved' };
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/agent/health') {
      response.end(JSON.stringify({ protocol: PROTOCOL, pid: process.pid }));
      return;
    }
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      bodies.push(JSON.parse(raw));
      response.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await writeFile(join(directory, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    await mkdir(join(directory, 'agent-bindings'));
    await writeFile(join(directory, 'agent-bindings', `${id}.json`), JSON.stringify({ reviewId: id, agentToken: 'a'.repeat(43) }));
    const client = createAgentClient(directory, deps);
    const replies = [{ commentId: randomUUID(), text: 'Renamed', outcome: 'fixed' as const }];
    expect(await client.submit(id, batch, replies, 'Renamed the helper.')).toEqual(answer);
    expect(await client.submit(id, batch, [{ commentId: replies[0].commentId, text: 'Plain' }])).toEqual(answer);
    expect(bodies).toEqual([
      { batchId: batch, replies, summary: 'Renamed the helper.' },
      { batchId: batch, replies: [{ commentId: replies[0].commentId, text: 'Plain' }] },
    ]);
  } finally {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
});

it('closes from the agent side and reports the closure as a closed result', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reviewer-agent-close-'));
  const id = randomUUID();
  const requests: [string | undefined, unknown][] = [];
  let answer: unknown;
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/agent/health') {
      response.end(JSON.stringify({ protocol: PROTOCOL, pid: process.pid }));
      return;
    }
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      requests.push([request.url, JSON.parse(raw)]);
      response.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await writeFile(join(directory, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    await mkdir(join(directory, 'agent-bindings'));
    await writeFile(join(directory, 'agent-bindings', `${id}.json`), JSON.stringify({ reviewId: id, agentToken: 'a'.repeat(43) }));
    const client = createAgentClient(directory, deps);
    answer = { closed: true, closure: { by: 'agent', verdict: null, note: 'Stopping', at: '2026-01-01T00:00:00.000Z' } };
    expect(await client.close(id, 'Stopping')).toStrictEqual({ kind: 'closed', reviewId: id, closedBy: 'agent', verdict: null, note: 'Stopping' });
    answer = { closed: true, closure: { by: 'reviewer', verdict: 'approved', note: null, at: '2026-01-01T00:00:00.000Z' } };
    expect(await client.close(id)).toStrictEqual({ kind: 'closed', reviewId: id, closedBy: 'reviewer', verdict: 'approved', note: null });
    expect(requests).toEqual([[`/api/agent/reviews/${id}/agent-close`, { note: 'Stopping' }], [`/api/agent/reviews/${id}/agent-close`, {}]]);
    answer = { closed: true };
    await expect(client.close(id)).rejects.toThrow('invalid agent response');
    answer = { closed: true, closure: { by: 'agent', verdict: 'approved', note: null, at: null } };
    await expect(client.close(id)).rejects.toThrow('invalid agent response');
    await expect(client.close('invalid')).rejects.toThrow('Invalid review ID');
  } finally {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
});

it('refuses a malformed invitation, or one with a new review or a range, before any request, and explains a refused claim', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reviewer-agent-invite-response-'));
  const reviewId = randomUUID();
  const invitation = `${reviewId}.${'c'.repeat(43)}`;
  const requests: string[] = [];
  let answer: { status: number; body: unknown } = { status: 404, body: { error: 'Unknown agent route', code: 'agent_review_missing' } };
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/agent/health') return response.end(JSON.stringify({ protocol: PROTOCOL, pid: process.pid }));
    response.writeHead(answer.status);
    response.end(JSON.stringify(answer.body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await writeFile(join(directory, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    const client = createAgentClient(directory, deps);
    for (const bad of [reviewId, `${reviewId}.short`, `review.${'c'.repeat(43)}`, '']) {
      await expect(client.join('/repo', { invite: bad })).rejects.toThrow('Invalid invitation: copy it again from the review page');
    }
    for (const options of [{ forceNew: true }, { target: { mode: 'uncommitted' as const } }]) {
      await expect(client.join('/repo', { invite: invitation, ...options }))
        .rejects.toThrow('An invitation joins the review as it is: it takes no new review, base or head');
    }
    expect(requests).toEqual([]);

    await expect(client.join('/repo', { invite: invitation })).rejects.toThrow(
      'Unknown review on this prless server: run the command as the same user, with the same PRLESS_DATA_DIR as the review page',
    );
    expect(requests).toEqual(['GET /api/agent/health', `POST /api/agent/reviews/${reviewId}/claim`]);
    answer = { status: 403, body: { error: 'Invalid or used invitation', code: 'agent_review_forbidden' } };
    const refused = client.join('/repo', { invite: invitation });
    await expect(refused).rejects.toThrow(/^Invalid or used invitation\. An invitation works once, on the prless server of the review page: run the command as the same user, with the same PRLESS_DATA_DIR, or ask the reviewer for a new one\.$/);
    answer = { status: 409, body: { error: 'This invitation is for /other; run the command in that checkout', code: 'agent_review_conflict' } };
    await expect(client.join('/repo', { invite: invitation })).rejects.toThrow('This invitation is for /other; run the command in that checkout');
    answer = {
      status: 200,
      body: { reviewId: randomUUID(), agentToken: 'a'.repeat(43), repoId: 'repo', repoPath: '/repo', target: { mode: 'uncommitted' }, branch: 'main' },
    };
    await expect(client.join('/repo', { invite: invitation })).rejects.toThrow('Reviewer server returned a different review');
    answer = { status: 200, body: { reviewId } };
    await expect(client.join('/repo', { invite: invitation })).rejects.toThrow('invalid agent response');
    expect(await readdir(directory)).toEqual(['server.json']);
  } finally {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
});
