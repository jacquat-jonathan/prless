import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler, runMcpServer, type McpAgentClient } from '../src/adapters/in/mcp/agent-mcp';

function makeClient() {
  const join = vi.fn<McpAgentClient['join']>(async (path: string) => ({
    reviewId: 'rev-1', url: `http://127.0.0.1:4173/#r=${path}`, reused: false, invited: false, activeBatchId: null, browser: { status: 'opened' },
    agentToken: 'secret-token', target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'feature', notesWanted: false,
  }));
  const list = vi.fn<McpAgentClient['list']>(async () => []);
  const reopen = vi.fn<McpAgentClient['reopen']>(async (reviewId: string) => ({
    reviewId, url: 'http://127.0.0.1:4173/?review=rev-1#reviewer=fresh', browser: { status: 'skipped', reason: 'ssh' },
  }));
  const wait = vi.fn<McpAgentClient['wait']>(async () => ({ kind: 'batch' as const, reviewId: 'rev-1', batchId: 'b-1', revisionId: 'r-1', feedbackPath: '/tmp/fb.json' }));
  const submit = vi.fn(async () => ({ kind: 'submitted' as const, reviewId: 'rev-1', batchId: 'b-1', revisionId: 'r-2', replies: 1 }));
  const close = vi.fn<McpAgentClient['close']>(async (reviewId: string, note?: string) => ({
    kind: 'closed' as const, reviewId, closedBy: 'agent' as const, verdict: null, note: note ?? null,
  }));
  const note = vi.fn<McpAgentClient['note']>(async (_reviewId, notes) => ({ added: notes.length }));
  const client: McpAgentClient = { join, list, reopen, wait, submit, close, note };
  return { client, join, list, reopen, wait, submit, close, note };
}

describe('agent MCP server', () => {
  it('starts a branch or stack layer review and says when a reused review compares another range', async () => {
    const { client, join, submit } = makeClient();
    const handle = createMcpHandler(client, '9.8.7-test');
    const signal = new AbortController().signal;
    const call = async (name: string, args: Record<string, unknown>) => {
      const reply = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, signal);
      const result = reply?.result as { isError?: boolean; content: { text: string }[] };
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text) as Record<string, unknown>;
    };
    const listed = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, signal);
    const { tools } = listed!.result as { tools: { name: string; inputSchema: { properties: Record<string, { type: string }> } }[] };
    expect(tools.find(tool => tool.name === 'start_review')?.inputSchema.properties).toMatchObject({
      base: { type: 'string' }, head: { type: 'string' },
    });

    join.mockResolvedValueOnce({
      reviewId: 'rev-1', url: 'http://127.0.0.1:4173/', reused: false, invited: false, activeBatchId: null, browser: { status: 'opened' },
      target: { mode: 'branch', base: 'main' }, targetMismatch: false, branch: 'feature', notesWanted: false,
    });
    expect(await call('start_review', { path: '/repo', base: 'main' })).toMatchObject({ target: { mode: 'branch', base: 'main' } });
    expect(join).toHaveBeenLastCalledWith('/repo', { forceNew: false, open: true, target: { mode: 'branch', base: 'main' } });
    await call('start_review', { base: 'layer-1', head: 'layer-2', new: true });
    expect(join).toHaveBeenLastCalledWith('.', { forceNew: true, open: true, target: { mode: 'branch', base: 'layer-1', head: 'layer-2' } });

    join.mockResolvedValueOnce({
      reviewId: 'rev-1', url: null, reused: true, invited: false, activeBatchId: null, browser: { status: 'skipped', reason: 'reviewer-connected' },
      target: { mode: 'uncommitted' }, targetMismatch: true, branch: 'feature', notesWanted: false,
    });
    expect((await call('start_review', { base: 'main' })).next).toBe(
      'The review is already open in the user\'s browser. If they lost the tab, call open_review for a fresh link. '
      + 'Review rev-1 compares uncommitted changes, not feature against main. Ask the reviewer to switch it, or start another with new: true. '
      + 'Call wait_for_feedback to wait for the reviewer.',
    );

    const calls = join.mock.calls.length;
    expect(await call('start_review', { head: 'layer-2' })).toEqual({ error: 'head needs base' });
    expect(await call('start_review', { base: 3 })).toEqual({ error: 'base must be a string' });
    expect(await call('start_review', { base: 'main', head: false })).toEqual({ error: 'head must be a string' });
    expect(join).toHaveBeenCalledTimes(calls);

    submit.mockResolvedValueOnce({ kind: 'submitted', reviewId: 'rev-1', batchId: 'b-1', revisionId: 'r-2', warning: 'HEAD moved' } as never);
    expect(await call('submit_replies', { reviewId: 'rev-1', batchId: 'b-1', replies: [] })).toMatchObject({ warning: 'HEAD moved' });
  });

  it('takes an outcome per reply and a round summary', async () => {
    const { client, submit } = makeClient();
    const handle = createMcpHandler(client, '1');
    const signal = new AbortController().signal;
    const listed = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, signal);
    type Schema = { properties: Record<string, { type: string; enum?: string[]; items?: Schema }> };
    const { tools } = listed!.result as { tools: { name: string; inputSchema: Schema }[] };
    const schema = tools.find(tool => tool.name === 'submit_replies')!.inputSchema;
    expect(schema.properties.summary).toMatchObject({ type: 'string' });
    expect(schema.properties.replies.items?.properties.outcome).toMatchObject({ type: 'string', enum: ['fixed', 'wont-fix', 'question'] });
    const call = async (args: Record<string, unknown>) => {
      const reply = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'submit_replies', arguments: args } }, signal);
      const result = reply?.result as { isError?: boolean; content: { text: string }[] };
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text) as Record<string, unknown>;
    };
    const replies = [
      { commentId: 'c1', text: 'Renamed', outcome: 'fixed' }, { commentId: 'c2', text: 'Kept', outcome: 'wont-fix' },
      { commentId: 'c3', text: 'Which?', outcome: 'question' }, { commentId: 'c4', text: 'It is the API' },
    ];
    await call({ reviewId: 'rev-1', batchId: 'b-1', replies, summary: 'Renamed the helper.' });
    expect(submit).toHaveBeenLastCalledWith('rev-1', 'b-1', replies, 'Renamed the helper.');
    const calls = submit.mock.calls.length;
    expect(await call({ reviewId: 'rev-1', batchId: 'b-1', replies: [{ commentId: 'c1', text: 'Done', outcome: 'done' }] }))
      .toEqual({ error: 'outcome must be fixed, wont-fix or question' });
    expect(await call({ reviewId: 'rev-1', batchId: 'b-1', replies: [], summary: 7 })).toEqual({ error: 'summary must be a string' });
    expect(submit).toHaveBeenCalledTimes(calls);
  });

  it.each([
    [{ closedBy: 'reviewer', verdict: 'approved', note: null }, 'The reviewer approved. Report to the user and stop; do not commit unless the user asks.'],
    [{ closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash first' }, 'The reviewer approved and asks you to commit the reviewed changes. Commit them, then stop. Their note: see note.'],
    [{ closedBy: 'reviewer', verdict: 'dismissed', note: 'Wrong approach' }, 'The reviewer closed the review without approving. Stop; change nothing else unless the user asks. Their note: see note.'],
    [{ closedBy: 'agent', verdict: null, note: null }, 'This review was closed from the agent side.'],
    [{ closedBy: 'reviewer', verdict: null, note: null }, 'The review is closed. Stop.'],
  ] as const)('tells the agent what to do when a wait returns %o', async (closed, hint) => {
    const { client, wait } = makeClient();
    wait.mockResolvedValueOnce({ kind: 'closed', reviewId: 'rev-1', ...closed });
    const reply = await createMcpHandler(client, '1')({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait_for_feedback', arguments: { reviewId: 'rev-1' } },
    }, new AbortController().signal);
    const result = reply?.result as { isError?: boolean; content: { text: string }[] };
    expect(JSON.parse(result.content[0].text)).toEqual({ kind: 'closed', reviewId: 'rev-1', ...closed, hint });
  });

  it('closes a review from the agent side, never with a verdict', async () => {
    const { client, close } = makeClient();
    const handle = createMcpHandler(client, '1');
    const signal = new AbortController().signal;
    const listed = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, signal);
    const tool = (listed!.result as { tools: { name: string; description: string; inputSchema: { required: string[]; properties: Record<string, unknown> } }[] })
      .tools.find(t => t.name === 'close_review')!;
    expect(tool.description).toBe('End a review from the agent side, for example when the user asks you to stop. It never approves the work. If the reviewer already closed it, returns their verdict.');
    expect(tool.inputSchema.required).toEqual(['reviewId']);
    expect(Object.keys(tool.inputSchema.properties)).toEqual(['reviewId', 'note']);
    const call = async (args: Record<string, unknown>) => {
      const reply = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'close_review', arguments: args } }, signal);
      const result = reply?.result as { isError?: boolean; content: { text: string }[] };
      return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text) as Record<string, unknown>;
    };
    expect(await call({ reviewId: 'rev-1', note: 'The user asked me to stop.' })).toEqual({
      kind: 'closed', reviewId: 'rev-1', closedBy: 'agent', verdict: null, note: 'The user asked me to stop.',
    });
    expect(close).toHaveBeenLastCalledWith('rev-1', 'The user asked me to stop.');
    await call({ reviewId: 'rev-1' });
    expect(close).toHaveBeenLastCalledWith('rev-1', undefined);
    const calls = close.mock.calls.length;
    expect(await call({})).toEqual({ error: 'reviewId is required' });
    expect(await call({ reviewId: 'rev-1', note: 7 })).toEqual({ error: 'note must be a string' });
    expect(await call({ reviewId: 'rev-1', verdict: 'approved' })).toEqual({ error: 'The agent cannot give a verdict' });
    expect(close).toHaveBeenCalledTimes(calls);
    close.mockResolvedValueOnce({ kind: 'closed', reviewId: 'rev-1', closedBy: 'reviewer', verdict: 'approved', note: null });
    expect(await call({ reviewId: 'rev-1' })).toEqual({ kind: 'closed', reviewId: 'rev-1', closedBy: 'reviewer', verdict: 'approved', note: null });
  });

  it('writes nothing but JSON-RPC lines while closing a review over stdio', async () => {
    const { client } = makeClient();
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (chunk) => { out += String(chunk); });
    const done = runMcpServer(client, '1', { input, output });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'close_review', arguments: { reviewId: 'rev-1', note: 'Stop' } } })}\n`);
    input.end();
    await done;
    const lines = out.trim().split('\n');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    expect(JSON.parse(lines[1]).result.content[0].text).toContain('"closedBy": "agent"');
  });

  it('handles initialize, ping, tools/list, and tool calls with inline feedback and replies', async () => {
    const { client, join, submit } = makeClient();
    const handle = createMcpHandler(client, '9.8.7-test', async () => JSON.stringify({ comments: [{ id: 'c1', text: 'Fix this' }] }));
    const signal = new AbortController().signal;

    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' }, signal);
    expect(init?.result).toMatchObject({ serverInfo: { name: 'prless', version: '9.8.7-test' } });
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal)).toBeNull();
    expect(await handle({ jsonrpc: '2.0', id: 2, method: 'ping' }, signal)).toEqual({ jsonrpc: '2.0', id: 2, result: {} });

    const list = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, signal);
    const tools = ((list?.result as { tools: { name: string }[] } | undefined)?.tools ?? []).map((t) => t.name);
    expect(tools).toEqual(['start_review', 'list_reviews', 'open_review', 'wait_for_feedback', 'add_notes', 'submit_replies', 'close_review']);

    const started = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'start_review', arguments: { path: '/repo' } } }, signal);
    expect(join).toHaveBeenCalledWith('/repo', { forceNew: false, open: true });
    const startedText = (started?.result as { content: { text: string }[] } | undefined)?.content[0].text ?? '';
    expect(JSON.parse(startedText)).toEqual({
      reviewId: 'rev-1', reused: false, invited: false, url: 'http://127.0.0.1:4173/#r=/repo', browser: { status: 'opened' }, activeBatchId: null,
      target: { mode: 'uncommitted' }, notesWanted: false,
      next: 'The review is open in the user\'s browser. Call wait_for_feedback to wait for the reviewer.',
    });
    expect(startedText).not.toContain('secret-token');

    const waited = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'wait_for_feedback', arguments: { reviewId: 'rev-1' } } }, signal);
    expect((waited?.result as { content: { text: string }[] } | undefined)?.content[0].text).toContain('Fix this');

    const submitted = await handle({
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'submit_replies', arguments: { reviewId: 'rev-1', batchId: 'b-1', replies: [{ commentId: 'c1', text: 'Done' }] } },
    }, signal);
    expect(submit).toHaveBeenCalledWith('rev-1', 'b-1', [{ commentId: 'c1', text: 'Done' }], undefined);
    expect((submitted?.result as { content: { text: string }[] } | undefined)?.content[0].text).toContain('r-2');

    // Error cases
    const badTool = await handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nope' } }, signal);
    expect(badTool?.error).toMatchObject({ code: -32602 });
    const badArgs = await handle({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'submit_replies', arguments: { reviewId: 'rev-1', batchId: 'b-1', replies: 'bad' } } }, signal);
    expect(badArgs?.result).toMatchObject({ isError: true });
    const badMethod = await handle({ jsonrpc: '2.0', id: 9, method: 'unknown/method' }, signal);
    expect(badMethod?.error).toMatchObject({ code: -32601 });
  });

  it('streams newline-delimited JSON-RPC over stdio and reports parse errors', async () => {
    const { client } = makeClient();
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (chunk) => { out += String(chunk); });

    const done = runMcpServer(client, '9.8.7-test', { input, output });
    input.write('not-json\n');
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize' })}\n`);
    input.end();
    await done;

    const lines = out.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ error: { code: -32700 } });
    expect(lines[1]).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    expect(lines[2]).toMatchObject({ id: 2, result: { serverInfo: { name: 'prless', version: '9.8.7-test' } } });
  });

  it('offers the protocol version the client asks for when it knows it, else its newest', async () => {
    const handle = createMcpHandler(makeClient().client, '9.8.7-test');
    const signal = new AbortController().signal;
    const version = async (protocolVersion: string) =>
      ((await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion } }, signal))?.result as { protocolVersion?: string } | undefined)?.protocolVersion;
    expect(await version('2024-11-05')).toBe('2024-11-05');
    expect(await version('1999-01-01')).toBe('2025-06-18');
  });

  it('returns pending when no feedback arrives in time, so the agent calls again', async () => {
    const { client, wait } = makeClient();
    wait.mockImplementation((_id, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const handle = createMcpHandler(client, '9.8.7-test');
    const reply = await handle(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait_for_feedback', arguments: { reviewId: 'rev-1', timeoutSeconds: 0.02 } } },
      new AbortController().signal,
    );
    const result = reply?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toMatchObject({ kind: 'pending', reviewId: 'rev-1' });
  });

  it('stops a cancelled wait and sends no response for it', async () => {
    const { client, wait } = makeClient();
    let aborted = false;
    wait.mockImplementation((_id, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); });
    }));
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (chunk) => { out += String(chunk); });
    const done = runMcpServer(client, '9.8.7-test', { input, output });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'wait_for_feedback', arguments: { reviewId: 'rev-1' } } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } })}\n`);
    await vi.waitFor(() => expect(aborted).toBe(true));
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' })}\n`);
    input.end();
    await done;
    expect(out.trim().split('\n').map((l) => JSON.parse(l) as { id: number })).toEqual([{ jsonrpc: '2.0', id: 8, result: {} }]);
  });

  const text = (reply: Record<string, unknown> | null) => (reply!.result as { content: { text: string }[] }).content[0].text;
  const call = (name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...extra } });

  it('lists the new tools with their arguments', async () => {
    const list = await createMcpHandler(makeClient().client, '1')({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, new AbortController().signal);
    const tools = (list!.result as { tools: { name: string; inputSchema: { properties: Record<string, { type: string }>; required?: string[] } }[] }).tools;
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema]));
    expect(Object.keys(byName.start_review.properties)).toEqual(['path', 'new', 'openBrowser', 'base', 'head', 'invite']);
    expect(byName.start_review.properties.invite.type).toBe('string');
    expect(byName.start_review.properties.new.type).toBe('boolean');
    expect(Object.keys(byName.list_reviews.properties)).toEqual(['path', 'all']);
    expect(byName.open_review.required).toEqual(['reviewId']);
    expect(Object.keys(byName.open_review.properties)).toEqual(['reviewId', 'openBrowser']);
  });

  it('passes new and openBrowser to start_review and says what to do next', async () => {
    const { client, join } = makeClient();
    const handle = createMcpHandler(client, '1');
    const signal = new AbortController().signal;
    join.mockResolvedValueOnce({ reviewId: 'rev-1', url: 'http://x/', reused: false, invited: false, activeBatchId: null, browser: { status: 'skipped', reason: 'ssh' }, target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false });
    const skipped = JSON.parse(text(await handle(call('start_review', { new: true, openBrowser: false }), signal))) as { next: string };
    expect(join).toHaveBeenCalledWith('.', { forceNew: true, open: false });
    expect(skipped.next).toBe('The browser did not open: share url with the user. Call wait_for_feedback to wait for the reviewer.');
    join.mockResolvedValueOnce({ reviewId: 'rev-1', url: null, reused: true, invited: false, activeBatchId: 'b-1', browser: { status: 'skipped', reason: 'reviewer-connected' }, target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false });
    expect(JSON.parse(text(await handle(call('start_review', {}), signal)))).toEqual({
      reviewId: 'rev-1', reused: true, invited: false, url: null, browser: { status: 'skipped', reason: 'reviewer-connected' }, activeBatchId: 'b-1',
      target: { mode: 'uncommitted' }, notesWanted: false,
      next: 'The review is already open in the user\'s browser. If they lost the tab, call open_review for a fresh link. A feedback batch is waiting: call wait_for_feedback to receive it.',
    });
    const invalid = await handle(call('start_review', { new: 'yes' }), signal);
    expect(invalid?.result).toMatchObject({ isError: true, content: [{ text: 'new must be a boolean' }] });
  });

  it('joins a review the user started in the page with its invitation', async () => {
    const { client, join } = makeClient();
    const handle = createMcpHandler(client, '1');
    const signal = new AbortController().signal;
    const invitation = `00000000-0000-4000-8000-000000000001.${'c'.repeat(43)}`;
    join.mockResolvedValueOnce({
      reviewId: 'rev-1', url: null, reused: true, invited: true, activeBatchId: null, browser: { status: 'skipped', reason: 'reviewer-connected' },
      target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
    });
    expect(JSON.parse(text(await handle(call('start_review', { path: '/repo', invite: invitation }), signal)))).toEqual({
      reviewId: 'rev-1', reused: true, invited: true, url: null, browser: { status: 'skipped', reason: 'reviewer-connected' }, activeBatchId: null,
      target: { mode: 'uncommitted' }, notesWanted: false,
      next: 'You joined the review the user started in the page; it holds their comments. '
        + 'The review is already open in the user\'s browser. If they lost the tab, call open_review for a fresh link. Call wait_for_feedback to wait for the reviewer.',
    });
    expect(join).toHaveBeenCalledWith('/repo', { forceNew: false, open: true, invite: invitation });
    const invalid = await handle(call('start_review', { invite: 7 }), signal);
    expect(invalid?.result).toMatchObject({ isError: true, content: [{ text: 'invite must be a string' }] });
    expect(join).toHaveBeenCalledOnce();
    const listed = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, signal);
    const tool = (listed!.result as { tools: { name: string; description: string }[] }).tools.find(entry => entry.name === 'start_review')!;
    expect(tool.description).toContain('With invite, joins the review the user started in the page.');
  });

  it('lists reviews and reopens one', async () => {
    const { client, list, reopen } = makeClient();
    const handle = createMcpHandler(client, '1');
    const signal = new AbortController().signal;
    expect(JSON.parse(text(await handle(call('list_reviews', { path: '/repo', all: true }), signal)))).toEqual({ reviews: [] });
    expect(list).toHaveBeenCalledWith({ path: '/repo', all: true });
    await handle(call('list_reviews', {}), signal);
    expect(list).toHaveBeenLastCalledWith({ path: '.', all: false });
    expect(JSON.parse(text(await handle(call('open_review', { reviewId: 'rev-1' }), signal)))).toEqual({
      reviewId: 'rev-1', url: 'http://127.0.0.1:4173/?review=rev-1#reviewer=fresh', browser: { status: 'skipped', reason: 'ssh' },
    });
    expect(reopen).toHaveBeenCalledWith('rev-1', { open: true });
    await handle(call('open_review', { reviewId: 'rev-1', openBrowser: false }), signal);
    expect(reopen).toHaveBeenLastCalledWith('rev-1', { open: false });
    expect((await handle(call('open_review', {}), signal))?.result).toMatchObject({ isError: true });
  });

  /** A wait that only ends when its signal aborts, recording when that happened. */
  function hangingWait(wait: ReturnType<typeof makeClient>['wait']) {
    wait.mockImplementation((_id, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
  }
  async function initialized(client: McpAgentClient, clientName?: string, notify?: (message: Record<string, unknown>) => void) {
    const handle = createMcpHandler(client, '1', undefined, notify);
    await handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: clientName ? { clientInfo: { name: clientName } } : {} }, new AbortController().signal);
    return handle;
  }
  async function pendingAfter(handle: ReturnType<typeof createMcpHandler>, args: Record<string, unknown>, seconds: number) {
    const settled = vi.fn();
    const reply = handle(call('wait_for_feedback', { reviewId: 'rev-1', ...args }), new AbortController().signal).then((value) => { settled(); return value; });
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse(text(await reply))).toMatchObject({ kind: 'pending', reviewId: 'rev-1' });
  }

  describe('with fake timers', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('waits 1500 s by default for claude-code, 50 s for other clients, and at most 3600 s', async () => {
      const { client, wait } = makeClient();
      hangingWait(wait);
      await pendingAfter(await initialized(client, 'claude-code'), {}, 1500);
      await pendingAfter(await initialized(client, 'codex'), {}, 50);
      await pendingAfter(await initialized(client), {}, 50);
      await pendingAfter(await initialized(client, 'codex'), { timeoutSeconds: 9999 }, 3600);
      await pendingAfter(await initialized(client, 'claude-code'), { timeoutSeconds: 5 }, 5);
    });

    it('reports progress with the request token every 15 s while waiting, and stops at the response', async () => {
      const { client, wait } = makeClient();
      hangingWait(wait);
      const notify = vi.fn();
      const handle = await initialized(client, 'claude-code', notify);
      const reply = handle(call('wait_for_feedback', { reviewId: 'rev-1', timeoutSeconds: 40 }, { _meta: { progressToken: 'tok' } }), new AbortController().signal);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(notify).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(40_000);
      await reply;
      expect(notify.mock.calls.map(([message]) => message)).toEqual([1, 2].map((progress) => ({
        jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'tok', progress, message: 'Waiting for the reviewer' },
      })));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(notify).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('sends no progress without a token or after a cancel', async () => {
      const { client, wait } = makeClient();
      hangingWait(wait);
      const notify = vi.fn();
      const handle = await initialized(client, 'claude-code', notify);
      const quiet = handle(call('wait_for_feedback', { reviewId: 'rev-1', timeoutSeconds: 40 }), new AbortController().signal);
      await vi.advanceTimersByTimeAsync(40_000);
      await quiet;
      const cancel = new AbortController();
      const cancelled = handle(call('wait_for_feedback', { reviewId: 'rev-1' }, { _meta: { progressToken: 7 } }), cancel.signal).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(notify).toHaveBeenCalledOnce();
      expect(notify.mock.calls[0][0]).toMatchObject({ params: { progressToken: 7, progress: 1 } });
      cancel.abort();
      await cancelled;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(notify).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('passes superseded through with a hint to stop waiting', async () => {
    const { client, wait } = makeClient();
    wait.mockResolvedValueOnce({ kind: 'superseded', reviewId: 'rev-1' });
    const reply = await createMcpHandler(client, '1')(call('wait_for_feedback', { reviewId: 'rev-1' }), new AbortController().signal);
    expect(JSON.parse(text(reply))).toEqual({
      kind: 'superseded', reviewId: 'rev-1',
      hint: 'A newer wait_for_feedback call on this review took over. Stop waiting here; do not call it again for this wait.',
    });
    expect(wait).toHaveBeenCalledOnce();
  });

  it('writes progress notifications to the same stream as responses', async () => {
    const { client, wait } = makeClient();
    let release: () => void = () => undefined;
    wait.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ kind: 'closed', reviewId: 'rev-1', closedBy: 'reviewer', verdict: 'approved', note: null }); }));
    vi.useFakeTimers();
    try {
      const input = new PassThrough();
      const output = new PassThrough();
      let out = '';
      output.on('data', (chunk) => { out += String(chunk); });
      const done = runMcpServer(client, '1', { input, output });
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'wait_for_feedback', arguments: { reviewId: 'rev-1' }, _meta: { progressToken: 'p' } } })}\n`);
      await vi.advanceTimersByTimeAsync(15_000);
      release();
      input.end();
      await vi.advanceTimersByTimeAsync(0);
      await done;
      const lines = out.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(lines.map((line) => line.method ?? line.id)).toEqual(['notifications/progress', 3]);
    } finally {
      vi.useRealTimers();
    }
  });
});
