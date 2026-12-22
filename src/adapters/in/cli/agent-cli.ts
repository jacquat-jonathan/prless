import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import type { AgentStatus, AgentSubmission, AgentSubmissionInput } from '../../../application/agent-review';
import { areChecks, describeTarget, isReplyOutcome, type AgentReplyInput, type ClosedResult } from '../../../domain/agent-review';
import type { AgentNoteInput } from '../../../domain/notes';
import type { Check, CompareTarget, Verdict } from '../../../domain/types';
import { decodeNotes } from '../../../contracts/http/agent-value';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';

type AgentWaitResult =
  | { kind: 'batch'; reviewId: string; batchId: string; revisionId: string; feedbackPath: string }
  | ClosedResult
  | { kind: 'superseded'; reviewId: string };

/** Whether the browser opened, or why it was not opened. */
type Browser = { status: 'opened' } | { status: 'skipped' | 'failed'; reason: string };

type AgentClient = {
  join(path: string, options: { forceNew: boolean; open: boolean; target?: CompareTarget; invite?: string }): Promise<{
    reviewId: string; url: string | null; reused: boolean; invited: boolean; activeBatchId: string | null; browser: Browser;
    target: CompareTarget; targetMismatch: boolean; branch: string; notesWanted: boolean;
  }>;
  list(options: { path: string; all: boolean }): Promise<AgentStatus[]>;
  reopen(reviewId: string, options: { open: boolean }): Promise<{ reviewId: string; url: string; browser: Browser }>;
  wait(reviewId: string, signal: AbortSignal): Promise<AgentWaitResult>;
  submit(reviewId: string, batchId: string, replies: AgentReplyInput[], summary?: string, checks?: Check[]): Promise<AgentSubmission>;
  note(reviewId: string, notes: AgentNoteInput[]): Promise<{ added: number }>;
  close(reviewId: string, note?: string): Promise<ClosedResult>;
};

/** The reviewer's verdict in the words of the close dialog. */
const VERDICT_WORDS: Record<Verdict, string> = {
  approved: 'Approve', 'approved-commit': 'Approve and commit', dismissed: 'Closed without approving',
};

/** One line for the human on how a review closed; the JSON on stdout carries the same. */
function closedLine(closed: ClosedResult): string {
  if (closed.closedBy === 'agent') return 'The agent closed the review.';
  const verdict = closed.verdict ? `: ${VERDICT_WORDS[closed.verdict]}` : '';
  return `The reviewer closed the review${verdict}.${closed.note ? ` Note: ${closed.note}` : ''}`;
}

function print(value: unknown) {
  console.log(JSON.stringify(value));
}

/** stdout carries one JSON result; the reviewer URL and the browser outcome go to stderr, for the human. */
function reportBrowser(browser: Browser) {
  if (browser.status === 'opened') console.error('Opened in your browser.');
  else if (browser.reason === 'page-open') console.error('Shown in the prless page that is open in your browser.');
  else console.error(`Browser not opened (${browser.reason}). Open the URL above.`);
}

async function printWait(client: AgentClient, reviewId: string, signal: AbortSignal) {
  const result = await client.wait(reviewId, signal);
  if (result.kind === 'superseded') console.error('Another wait on this review took over; this one stops without feedback.');
  if (result.kind === 'closed') console.error(closedLine(result));
  print(result);
}

/** A replies file holds the old bare array of replies, or `{ replies, summary?, checks? }`. */
async function repliesFrom(file: string): Promise<AgentSubmissionInput> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'));
  const input = Array.isArray(value) ? { replies: value, summary: undefined, checks: undefined } : isRecord(value) ? value : {};
  if (!Array.isArray(input.replies) || (input.summary !== undefined && typeof input.summary !== 'string')) {
    throw new Error('Reply file must contain an array of replies or an object with replies and an optional summary');
  }
  const { checks } = input;
  if (checks !== undefined && !areChecks(checks)) throw new Error('checks must be at most 20 { name, status, detail? }, status passed, failed or skipped');
  const replies = input.replies.map((entry: unknown) => {
    if (!isRecord(entry) || !isNonemptyString(entry.commentId) || typeof entry.text !== 'string' || !entry.text.trim()) {
      throw new Error('Each reply must provide a commentId and nonempty text');
    }
    const { outcome } = entry;
    if (outcome !== undefined && !isReplyOutcome(outcome)) throw new Error('outcome must be fixed, wont-fix or question');
    return { commentId: entry.commentId, text: entry.text, ...(outcome === undefined ? {} : { outcome }) };
  });
  return { replies, ...(input.summary === undefined ? {} : { summary: input.summary }), ...(checks === undefined ? {} : { checks }) };
}

async function notesFrom(file: string): Promise<AgentNoteInput[]> {
  const notes = decodeNotes(JSON.parse(await readFile(file, 'utf8')));
  if (!notes) throw new Error('Note file must contain an array of { path, line, endLine?, side?, text }');
  return notes;
}

async function interruptible(action: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  const stop = () => controller.abort(new Error('Waiting interrupted. Resume with prless --agent wait <review-id>.'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await action(controller.signal);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

export function createAgentCommand(client: AgentClient) {
  const root = new Command('prless --agent')
    .description('Join a dedicated review and exchange batches with a reviewer. The reviewer closes it with a verdict; close ends it from the agent side.')
    .addHelpText('after', '\nSet PRLESS_NO_OPEN=1 to never open a browser. Over SSH, in CI or without a display the URL is only printed.')
    .showHelpAfterError('Run prless --agent --help for usage.')
    .helpCommand(false)
    .exitOverride();

  const join: Command = root.command('join')
    .description('Join the open review of the selected Git checkout, or start one, and open it in the browser. The reviewer URL goes to stderr.')
    .argument('[path]', 'Git checkout to review', '.')
    .option('--wait', 'Wait for the first batch or for review closure')
    .option('--new', 'Start a new review even if this checkout has an open one')
    .option('--no-open', 'Print the reviewer URL without opening the browser')
    .option('--base <branch>', 'Review the branch against this base branch, committed work included; commit your fixes on the branch')
    .option('--head <ref>', 'With --base, review a stack layer: the commits from base to this ref, without the working tree')
    .option('--invite <invitation>', 'Join the review the reviewer started in the page, with the invitation it shows; takes no --new, --base or --head')
    .showHelpAfterError('Run prless --agent join --help for usage.')
    .addHelpText('after', '\nA second join on the same checkout returns its open review (reused: true). If a reviewer tab is\nalready connected, no new URL is printed: run prless --agent open REVIEW_ID for a fresh link.\n\nExamples:\n  prless --agent join . --wait\n  prless --agent join . --base main\n  prless --agent join . --new --no-open\n  prless --agent join --invite INVITATION --wait\nWithout --base the review shows uncommitted changes only: do not commit while it is open.\nOutput: one joined, batch or closed JSON result on stdout.')
    .action(async (path: string, options: { wait?: boolean; new?: boolean; open: boolean; base?: string; head?: string; invite?: string }) => interruptible(async signal => {
      if (options.invite !== undefined && (options.new || options.base !== undefined || options.head !== undefined)) {
        join.error('--invite takes no --new, --base or --head');
      }
      if (options.head !== undefined && options.base === undefined) join.error('--head needs --base');
      const target: CompareTarget | undefined = options.base === undefined ? undefined
        : { mode: 'branch', base: options.base, ...(options.head === undefined ? {} : { head: options.head }) };
      const joined = await client.join(path, {
        forceNew: options.new ?? false, open: options.open, ...(target ? { target } : {}), ...(options.invite === undefined ? {} : { invite: options.invite }),
      });
      const { reviewId, url, reused, invited, activeBatchId, browser } = joined;
      if (url) {
        console.error(`Review ${reviewId} (${invited ? 'invited' : reused ? 'reused' : 'new'}): ${url}`);
        reportBrowser(browser);
      } else if (invited) {
        console.error(`Joined review ${reviewId} by invitation. It is open in your browser.`);
      } else {
        console.error(`Review ${reviewId} (reused) is already open in your browser. For a fresh link run: prless --agent open ${reviewId}`);
      }
      console.error(`Comparing ${describeTarget(joined.target, joined.branch)}.`);
      if (joined.targetMismatch && target) {
        console.error(`Review ${reviewId} compares ${describeTarget(joined.target, joined.branch)}, not ${describeTarget(target, joined.branch)}. Ask the reviewer to switch it, or pass --new to start another.`);
      }
      if (joined.notesWanted) {
        console.error(`The user asks for notes on your changes before they review: write them to a JSON file and run prless --agent note ${reviewId} --notes <file>.`);
      }
      signal.throwIfAborted();
      if (options.wait) await printWait(client, reviewId, signal);
      else print({ kind: 'joined', reviewId, reused, invited, activeBatchId, browser, target: joined.target, targetMismatch: joined.targetMismatch, notesWanted: joined.notesWanted });
    }));

  const list = root.command('list')
    .description('List the open reviews of the selected Git checkout, newest first.')
    .argument('[path]', 'Git checkout whose reviews to list', '.')
    .option('--all', 'List every review this agent joined, in any checkout, closed ones included')
    .showHelpAfterError('Run prless --agent list --help for usage.')
    .addHelpText('after', '\nExample: prless --agent list\nOutput: {"kind":"reviews","reviews":[...]} on stdout.')
    .action(async (path: string, options: { all?: boolean }) => {
      print({ kind: 'reviews', reviews: await client.list({ path, all: options.all ?? false }) });
    });

  const open = root.command('open')
    .description('Mint a fresh reviewer link for a review and open it, for a tab that was closed or lost. The URL goes to stderr.')
    .argument('<review-id>', 'ID printed by join or list')
    .option('--no-open', 'Print the reviewer URL without opening the browser')
    .showHelpAfterError('Run prless --agent open --help for usage.')
    .addHelpText('after', '\nExample: prless --agent open REVIEW_ID\nOutput: {"kind":"link","reviewId":...,"browser":...} on stdout.')
    .action(async (reviewId: string, options: { open: boolean }) => {
      const link = await client.reopen(reviewId, { open: options.open });
      console.error(`Review ${link.reviewId}: ${link.url}`);
      reportBrowser(link.browser);
      print({ kind: 'link', reviewId: link.reviewId, browser: link.browser });
    });

  const wait = root.command('wait')
    .description('Wait for a batch or review closure. Ctrl-C exits the command while the review stays open.')
    .argument('<review-id>', 'ID printed by join; reuse it to resume an interrupted wait')
    .showHelpAfterError('Run prless --agent wait --help for usage.')
    .addHelpText('after', '\nExample: prless --agent wait REVIEW_ID\nOutput: one batch, closed or superseded JSON result on stdout. superseded means a newer\nwait on the same review took over: stop waiting here. closed carries closedBy, the reviewer\'s verdict\n(approved, approved-commit or dismissed; null when the agent closed it) and their note.')
    .action(async (reviewId: string) => interruptible(async signal => {
      await printWait(client, reviewId, signal);
    }));

  const note = root.command('note')
    .description('Point out risky or unclear parts of your own changes, on lines of the diff, before the reviewer reads them.')
    .argument('<review-id>', 'ID printed by join')
    .requiredOption('--notes <file>', 'JSON array of { path, line, endLine?, side?, text }')
    .showHelpAfterError('Run prless --agent note --help for usage.')
    .addHelpText('after', '\nOnly when the user turned self-review notes on in the page settings: join then prints notesWanted: true.\nline and endLine count in the new file, or in the old one with "side": "old", and must be lines the diff shows.\n\nExample notes file:\n  [{"path":"src/a.ts","line":12,"text":"Retries are not bounded here."}]\nOutput: {"kind":"noted","reviewId":...,"added":1} on stdout.')
    .action(async (reviewId: string, options: { notes: string }) => {
      const { added } = await client.note(reviewId, await notesFrom(options.notes));
      print({ kind: 'noted', reviewId, added });
    });

  const submit = root.command('submit')
    .description('Capture the updated checkout and publish replies for the specified batch.')
    .argument('<review-id>', 'Review that issued the batch')
    .requiredOption('--batch <batch-id>', 'Batch to answer')
    .requiredOption('--replies <file>', 'JSON array of { commentId, text, outcome? }, or { "replies": [...], "summary": "...", "checks": [...] }. Use [] to publish code without replies.')
    .option('--wait', 'Continue to wait for the next batch or closure')
    .showHelpAfterError('Run prless --agent submit --help for usage.')
    .addHelpText('after', '\noutcome says what you did about a thread: fixed, wont-fix or question. Omit it for a plain answer.\nsummary is a short Markdown summary of the round for the reviewer, at most 4000 characters.\nchecks lists what you ran, each { name, status, detail? } with status passed, failed or skipped.\n\nExample replies file:\n  {"replies":[{"commentId":"...","text":"Renamed it.","outcome":"fixed"}],"summary":"Renamed the helper.","checks":[{"name":"npm test","status":"passed"}]}\n\nExample: prless --agent submit REVIEW_ID --batch BATCH_ID --replies ./replies.json --wait\nOutput: one submitted, batch or closed JSON result on stdout.')
    .action(async (reviewId: string, options: { batch: string; replies: string; wait?: boolean }) => interruptible(async signal => {
      const { replies, summary, checks } = await repliesFrom(options.replies);
      const submitted = await client.submit(reviewId, options.batch, replies, summary, ...(checks ? [checks] : []));
      if (submitted.warning) console.error(`Warning: ${submitted.warning}`);
      if (options.wait) {
        console.error(`Submitted batch ${submitted.batchId} at revision ${submitted.revisionId}.`);
        signal.throwIfAborted();
        await printWait(client, reviewId, signal);
      } else {
        print(submitted);
      }
    }));
  const close = root.command('close')
    .description('End the review from the agent side. It never approves the work; the reviewer sees that the agent closed it.')
    .argument('<review-id>', 'Review to close')
    .option('--note <text>', 'A short note for the reviewer, at most 4000 characters')
    .showHelpAfterError('Run prless --agent close --help for usage.')
    .addHelpText('after', '\nClose only when the user asks you to stop. If the reviewer already closed the review, their closure is kept and printed.\n\nExamples:\n  prless --agent close REVIEW_ID\n  prless --agent close REVIEW_ID --note "The user asked me to stop."\nOutput: {"kind":"closed","reviewId":...,"closedBy":...,"verdict":...,"note":...} on stdout.')
    .action(async (reviewId: string, options: { note?: string }) => {
      const closed = await client.close(reviewId, options.note);
      console.error(closed.closedBy === 'agent'
        ? `Review ${reviewId} closed.`
        : `Review ${reviewId} was already closed by the reviewer (${closed.verdict ?? 'no verdict'}).`);
      print(closed);
    });
  for (const command of [join, list, open, wait, note, submit, close]) command.exitOverride();
  return root;
}
