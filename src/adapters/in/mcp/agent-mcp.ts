import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { AgentStatus, AgentSubmission } from '../../../application/agent-review';
import { areChecks, describeTarget, isReplyOutcome, type AgentReplyInput, type ClosedResult } from '../../../domain/agent-review';
import type { AgentNoteInput } from '../../../domain/notes';
import type { Check, CompareTarget, Verdict } from '../../../domain/types';
import { decodeNotes } from '../../../contracts/http/agent-value';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';

export type McpAgentWaitResult =
  | { kind: 'batch'; reviewId: string; batchId: string; revisionId: string; feedbackPath: string }
  | ClosedResult
  | { kind: 'superseded'; reviewId: string };

/** Whether the browser opened, or why it was not opened. */
export type McpBrowser = { status: 'opened' } | { status: 'skipped' | 'failed'; reason: string };

export type McpAgentClient = {
  join(path: string, options: { forceNew: boolean; open: boolean; target?: CompareTarget; invite?: string }): Promise<{
    reviewId: string; url: string | null; reused: boolean; invited: boolean; activeBatchId: string | null; browser: McpBrowser;
    target: CompareTarget; targetMismatch: boolean; branch: string; notesWanted: boolean;
  }>;
  list(options: { path: string; all: boolean }): Promise<AgentStatus[]>;
  reopen(reviewId: string, options: { open: boolean }): Promise<{ reviewId: string; url: string; browser: McpBrowser }>;
  wait(reviewId: string, signal: AbortSignal): Promise<McpAgentWaitResult>;
  submit(reviewId: string, batchId: string, replies: AgentReplyInput[], summary?: string, checks?: Check[]): Promise<AgentSubmission>;
  note(reviewId: string, notes: AgentNoteInput[]): Promise<{ added: number }>;
  close(reviewId: string, note?: string): Promise<ClosedResult>;
};

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
};

/** Protocol versions this server speaks; the newest is offered when the client asks for another one. */
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
/** A human review takes minutes, longer than many clients let one tool call run: the wait returns in time and is called again. */
const DEFAULT_WAIT_SECONDS = 50;
/**
 * Claude Code lets a stdio tool call run far longer, and resets its 30-minute idle limit on progress, so one call can
 * cover most of a review. Matched on the name the client reports at initialize; any other client keeps the short default.
 */
const LONG_WAIT_CLIENTS: Record<string, number> = { 'claude-code': 1500 };
const MAX_WAIT_SECONDS = 3600;
/** How often a wait reports progress when the request asked for it, so the client knows the call is alive. */
const PROGRESS_INTERVAL_MS = 15_000;

const TOOLS = [
  {
    name: 'start_review',
    description: 'Join the open review of a Git checkout, or start one, and open it in the user\'s browser. Without base the review shows uncommitted changes only, so do not commit while it is open. Returns { reviewId, reused, invited, url, browser, activeBatchId, target, next }. url is null when the review is already open in a connected browser tab. With invite, joins the review the user started in the page. Follow next.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        new: { type: 'boolean', description: 'Start a new review even if this checkout has an open one (default false)' },
        openBrowser: { type: 'boolean', description: 'Open the review in the user\'s browser (default true)' },
        base: { type: 'string', description: 'Compare the branch with this base branch, for example main; commit your fixes when set' },
        head: { type: 'string', description: 'A stack layer to review; needs base' },
        invite: { type: 'string', description: 'An invitation the user gave you (<review-id>.<code>): join the review they started in the page, with their comments. Takes no new, base or head.' },
      },
    },
  },
  {
    name: 'list_reviews',
    description: 'List the open reviews of a Git checkout, newest first, or with all every review this agent joined. Use it after losing context to resume a review instead of starting a new one.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the Git repository (defaults to ".")' },
        all: { type: 'boolean', description: 'List reviews of every checkout, closed ones included (default false)' },
      },
    },
  },
  {
    name: 'open_review',
    description: 'Mint a fresh reviewer link for a review and open it in the user\'s browser, for a tab that was closed or lost. Returns { reviewId, url, browser }.',
    inputSchema: {
      type: 'object',
      required: ['reviewId'],
      properties: {
        reviewId: { type: 'string', description: 'Review ID from start_review or list_reviews' },
        openBrowser: { type: 'boolean', description: 'Open the link in the user\'s browser (default true)' },
      },
    },
  },
  {
    name: 'wait_for_feedback',
    description: 'Wait until the human reviewer clicks "Send to agent" (returns the full batched feedback) or closes the review. Returns { kind: "pending" } after timeoutSeconds: the human is still reviewing, so call it again. Returns { kind: "superseded" } when a newer wait on the same review took over: stop waiting from this call.',
    inputSchema: {
      type: 'object',
      required: ['reviewId'],
      properties: {
        reviewId: { type: 'string', description: 'Review ID returned by start_review' },
        timeoutSeconds: {
          type: 'number',
          description: `How long to wait before returning { kind: "pending" }; call again to keep waiting (default 1500 for Claude Code, ${DEFAULT_WAIT_SECONDS} for other clients; at most ${MAX_WAIT_SECONDS})`,
        },
      },
    },
  },
  {
    name: 'add_notes',
    description: 'Point out risky or unclear parts of your own changes, on lines of the diff, before the user reads them. Only when start_review says the user wants notes; refused otherwise. Returns { added }.',
    inputSchema: {
      type: 'object',
      required: ['reviewId', 'notes'],
      properties: {
        reviewId: { type: 'string', description: 'Review ID' },
        notes: {
          type: 'array',
          items: {
            type: 'object',
            required: ['path', 'line', 'text'],
            properties: {
              path: { type: 'string', description: 'File as the diff names it, from the repository root' },
              line: { type: 'integer', description: 'A line the diff shows, counted in the new file' },
              endLine: { type: 'integer', description: 'The last line, for a range' },
              side: { type: 'string', enum: ['old', 'new'], description: 'old to count lines in the old file, for removed code (default new)' },
              text: { type: 'string', description: 'What to look at and why, in short Markdown' },
            },
          },
        },
      },
    },
  },
  {
    name: 'submit_replies',
    description: 'Capture the updated checkout and publish replies for a feedback batch, each with what you did about its thread, and a short summary of the round.',
    inputSchema: {
      type: 'object',
      required: ['reviewId', 'batchId', 'replies'],
      properties: {
        reviewId: { type: 'string', description: 'Review ID' },
        batchId: { type: 'string', description: 'Batch ID from wait_for_feedback' },
        replies: {
          type: 'array',
          description: 'Replies to each comment thread (may be empty to publish code changes only)',
          items: {
            type: 'object',
            required: ['commentId', 'text'],
            properties: {
              commentId: { type: 'string' },
              text: { type: 'string' },
              outcome: {
                type: 'string', enum: ['fixed', 'wont-fix', 'question'],
                description: 'What you did about the thread. Omit for a plain answer.',
              },
            },
          },
        },
        summary: { type: 'string', description: 'A short Markdown summary of this round for the reviewer, at most 4000 characters' },
        checks: {
          type: 'array',
          description: 'The checks you ran after your changes, such as tests and lint, with their real results. Leave out checks you did not run.',
          items: {
            type: 'object',
            required: ['name', 'status'],
            properties: {
              name: { type: 'string', description: 'For example the command: npm test' },
              status: { type: 'string', enum: ['passed', 'failed', 'skipped'] },
              detail: { type: 'string', description: 'One line on the result, for example "2 of 310 failed"' },
            },
          },
        },
      },
    },
  },
  {
    name: 'close_review',
    description: 'End a review from the agent side, for example when the user asks you to stop. It never approves the work. If the reviewer already closed it, returns their verdict.',
    inputSchema: {
      type: 'object',
      required: ['reviewId'],
      properties: {
        reviewId: { type: 'string', description: 'Review ID' },
        note: { type: 'string', description: 'A short note for the reviewer, at most 4000 characters' },
      },
    },
  },
] as const;

/** What the agent should do once a review is closed, by who closed it and the reviewer's verdict. */
const CLOSED_HINTS: Record<Verdict, string> = {
  approved: 'The reviewer approved. Report to the user and stop; do not commit unless the user asks.',
  'approved-commit': 'The reviewer approved and asks you to commit the reviewed changes. Commit them, then stop.',
  dismissed: 'The reviewer closed the review without approving. Stop; change nothing else unless the user asks.',
};

function closedHint(closed: ClosedResult): string {
  if (closed.closedBy === 'agent') return 'This review was closed from the agent side.';
  const hint = closed.verdict ? CLOSED_HINTS[closed.verdict] : 'The review is closed. Stop.';
  return closed.note ? `${hint} Their note: see note.` : hint;
}

function parseReplies(raw: unknown): AgentReplyInput[] {
  if (!Array.isArray(raw)) throw new Error('replies must be an array of { commentId, text, outcome? }');
  return raw.map((entry) => {
    if (!isRecord(entry) || !isNonemptyString(entry.commentId) || typeof entry.text !== 'string' || !entry.text.trim()) {
      throw new Error('Each reply must include commentId and nonempty text');
    }
    const { outcome } = entry;
    if (outcome !== undefined && !isReplyOutcome(outcome)) throw new Error('outcome must be fixed, wont-fix or question');
    return { commentId: entry.commentId, text: entry.text, ...(outcome === undefined ? {} : { outcome }) };
  });
}

function waitSeconds(raw: unknown, clientName: string | undefined): number {
  if (raw === undefined) return (clientName !== undefined && LONG_WAIT_CLIENTS[clientName]) || DEFAULT_WAIT_SECONDS;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new Error('timeoutSeconds must be a positive number');
  return Math.min(raw, MAX_WAIT_SECONDS);
}

/** Waits for feedback until the call is cancelled or the time is up; then it resolves null. */
async function waitWithin(client: McpAgentClient, reviewId: string, seconds: number, signal: AbortSignal) {
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(new Error('Wait timed out')), seconds * 1000);
  try {
    return await client.wait(reviewId, AbortSignal.any([signal, timer.signal]));
  } catch (error) {
    if (timer.signal.aborted && !signal.aborted) return null;
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function optionalBoolean(raw: unknown, name: string, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'boolean') throw new Error(`${name} must be a boolean`);
  return raw;
}

function optionalString(raw: unknown, name: string): string | undefined {
  if (raw !== undefined && typeof raw !== 'string') throw new Error(`${name} must be a string`);
  return raw;
}

/** The range asked for with base and head; none without base. */
function targetArgument(args: Record<string, unknown>): CompareTarget | undefined {
  const base = optionalString(args.base, 'base');
  const head = optionalString(args.head, 'head');
  if (base === undefined) {
    if (head !== undefined) throw new Error('head needs base');
    return undefined;
  }
  return { mode: 'branch', base, ...(head === undefined ? {} : { head }) };
}

function pathArgument(raw: unknown): string {
  return typeof raw === 'string' && raw.trim() ? raw : '.';
}

/** What the agent should do after start_review, in a few short sentences. */
function nextStep(joined: Awaited<ReturnType<McpAgentClient['join']>>, requested: CompareTarget | undefined): string {
  const steps: string[] = [];
  if (joined.invited) steps.push('You joined the review the user started in the page; it holds their comments.');
  if (!joined.url) {
    steps.push('The review is already open in the user\'s browser. If they lost the tab, call open_review for a fresh link.');
  } else if (joined.browser.status === 'skipped' && joined.browser.reason === 'page-open') {
    steps.push('The prless page open in the user\'s browser shows the new review: tell them to switch to it there.');
  } else if (joined.browser.status === 'opened') {
    steps.push('The review is open in the user\'s browser.');
  } else {
    steps.push('The browser did not open: share url with the user.');
  }
  if (joined.targetMismatch && requested) {
    steps.push(`Review ${joined.reviewId} compares ${describeTarget(joined.target, joined.branch)}, not ${describeTarget(requested, joined.branch)}. Ask the reviewer to switch it, or start another with new: true.`);
  }
  if (joined.notesWanted) {
    steps.push('The user asks for your notes first: call add_notes with the few places in your changes that deserve a closer look and why.');
  }
  steps.push(joined.activeBatchId
    ? 'A feedback batch is waiting: call wait_for_feedback to receive it.'
    : 'Call wait_for_feedback to wait for the reviewer.');
  return steps.join(' ');
}

type ProgressToken = string | number;

function progressTokenOf(params: Record<string, unknown>): ProgressToken | undefined {
  const meta = isRecord(params._meta) ? params._meta : {};
  const token = meta.progressToken;
  return typeof token === 'string' || typeof token === 'number' ? token : undefined;
}

export function createMcpHandler(
  client: McpAgentClient,
  version: string,
  readFeedback: (path: string) => Promise<string> = (p) => readFile(p, 'utf8'),
  /** Sends a JSON-RPC notification; progress for long waits goes through it. */
  notify: (message: Record<string, unknown>) => void = () => undefined,
) {
  /** The name the client gave at initialize; it chooses the default wait. */
  let clientName: string | undefined;

  /** Reports progress every interval until stopped, never after the call was cancelled. */
  function reportProgress(token: ProgressToken | undefined, signal: AbortSignal): () => void {
    if (token === undefined) return () => undefined;
    let progress = 0;
    const timer = setInterval(() => {
      if (signal.aborted) return;
      progress += 1;
      notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress, message: 'Waiting for the reviewer' } });
    }, PROGRESS_INTERVAL_MS);
    return () => clearInterval(timer);
  }

  return async function handleMessage(msg: JsonRpcRequest, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    if (!msg.method) return null;
    const hasId = msg.id !== undefined && msg.id !== null;

    const ok = (result: unknown) => (hasId ? { jsonrpc: '2.0', id: msg.id, result } : null);
    const err = (code: number, message: string) => (hasId ? { jsonrpc: '2.0', id: msg.id, error: { code, message } } : null);

    if (msg.method === 'initialize') {
      const requested = isRecord(msg.params) ? msg.params.protocolVersion : undefined;
      const info = isRecord(msg.params) && isRecord(msg.params.clientInfo) ? msg.params.clientInfo : {};
      clientName = typeof info.name === 'string' ? info.name : undefined;
      return ok({
        protocolVersion: typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'prless', version },
      });
    }
    if (msg.method === 'notifications/initialized') return null;
    if (msg.method === 'ping') return ok({});
    if (msg.method === 'tools/list') return ok({ tools: TOOLS });

    if (msg.method === 'tools/call') {
      const params = isRecord(msg.params) ? msg.params : {};
      const name = typeof params.name === 'string' ? params.name : '';
      const args = isRecord(params.arguments) ? params.arguments : {};
      try {
        let payload: unknown;
        if (name === 'start_review') {
          // The agent token stays in the private binding file, as with the CLI; the model only needs the ID and URL.
          const target = targetArgument(args);
          const invite = optionalString(args.invite, 'invite');
          const joined = await client.join(pathArgument(args.path), {
            forceNew: optionalBoolean(args.new, 'new', false), open: optionalBoolean(args.openBrowser, 'openBrowser', true),
            ...(target ? { target } : {}), ...(invite === undefined ? {} : { invite }),
          });
          const { reviewId, reused, invited, url, browser, activeBatchId } = joined;
          payload = { reviewId, reused, invited, url, browser, activeBatchId, target: joined.target, notesWanted: joined.notesWanted, next: nextStep(joined, target) };
        } else if (name === 'list_reviews') {
          payload = { reviews: await client.list({ path: pathArgument(args.path), all: optionalBoolean(args.all, 'all', false) }) };
        } else if (name === 'open_review') {
          if (!isNonemptyString(args.reviewId)) throw new Error('reviewId is required');
          payload = await client.reopen(args.reviewId, { open: optionalBoolean(args.openBrowser, 'openBrowser', true) });
        } else if (name === 'wait_for_feedback') {
          if (!isNonemptyString(args.reviewId)) throw new Error('reviewId is required');
          const seconds = waitSeconds(args.timeoutSeconds, clientName);
          const stop = reportProgress(progressTokenOf(params), signal);
          let res: Awaited<ReturnType<typeof waitWithin>>;
          try {
            res = await waitWithin(client, args.reviewId, seconds, signal);
          } finally {
            stop();
          }
          if (!res) {
            payload = { kind: 'pending', reviewId: args.reviewId, hint: 'No feedback yet. Call wait_for_feedback again to keep waiting.' };
          } else if (res.kind === 'batch') {
            const raw = await readFeedback(res.feedbackPath);
            let feedback: unknown = raw;
            try { feedback = JSON.parse(raw); } catch { /* keep raw text */ }
            payload = { kind: 'batch', reviewId: res.reviewId, batchId: res.batchId, revisionId: res.revisionId, feedback };
          } else if (res.kind === 'superseded') {
            payload = { ...res, hint: 'A newer wait_for_feedback call on this review took over. Stop waiting here; do not call it again for this wait.' };
          } else {
            payload = { ...res, hint: closedHint(res) };
          }
        } else if (name === 'submit_replies') {
          if (!isNonemptyString(args.reviewId) || !isNonemptyString(args.batchId)) {
            throw new Error('reviewId and batchId are required');
          }
          const replies = parseReplies(args.replies);
          const { checks } = args;
          if (checks !== undefined && !areChecks(checks)) throw new Error('checks must be at most 20 { name, status, detail? }, status passed, failed or skipped');
          payload = await client.submit(args.reviewId, args.batchId, replies, optionalString(args.summary, 'summary'), ...(checks ? [checks] : []));
        } else if (name === 'add_notes') {
          if (!isNonemptyString(args.reviewId)) throw new Error('reviewId is required');
          const notes = decodeNotes(args.notes);
          if (!notes) throw new Error('notes must be an array of { path, line, endLine?, side?, text }');
          payload = await client.note(args.reviewId, notes);
        } else if (name === 'close_review') {
          if (!isNonemptyString(args.reviewId)) throw new Error('reviewId is required');
          // The agent may end a review but never approve it: a verdict is refused, not ignored.
          if ('verdict' in args) throw new Error('The agent cannot give a verdict');
          payload = await client.close(args.reviewId, optionalString(args.note, 'note'));
        } else {
          return err(-32602, `Unknown tool: ${name}`);
        }
        return ok({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] });
      } catch (e) {
        return ok({
          isError: true,
          content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }],
        });
      }
    }

    return err(-32601, `Method not found: ${msg.method}`);
  };
}

export async function runMcpServer(
  client: McpAgentClient,
  version: string,
  io: { input: Readable; output: Writable } = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const rl = createInterface({ input: io.input, crlfDelay: Infinity });
  const write = (obj: Record<string, unknown>) => {
    io.output.write(`${JSON.stringify(obj)}\n`);
  };
  const handle = createMcpHandler(client, version, undefined, write);

  // Each request in flight, by its ID, so the client can cancel it (a long wait, mostly).
  const inFlight = new Map<string | number, AbortController>();
  const closing = new AbortController();
  const pending = new Set<Promise<void>>();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (parsed.method === 'notifications/cancelled') {
      const requestId = isRecord(parsed.params) ? parsed.params.requestId : undefined;
      if (typeof requestId === 'string' || typeof requestId === 'number') inFlight.get(requestId)?.abort();
      return;
    }
    const id = parsed.id;
    const controller = new AbortController();
    if (id !== undefined && id !== null) inFlight.set(id, controller);
    const task = handle(parsed, AbortSignal.any([closing.signal, controller.signal]))
      .then((reply) => {
        // A cancelled request gets no response.
        if (reply && !controller.signal.aborted) write(reply);
      })
      .finally(() => {
        if (id !== undefined && id !== null && inFlight.get(id) === controller) inFlight.delete(id);
        pending.delete(task);
      });
    pending.add(task);
  });

  await new Promise<void>((resolve) => {
    rl.once('close', () => {
      closing.abort();
      resolve();
    });
  });
  await Promise.allSettled([...pending]);
}
