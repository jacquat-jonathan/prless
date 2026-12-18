import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import type { AgentSubmission } from '../../../application/agent-review';
import type { AgentReplyInput } from '../../../domain/agent-review';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';

type AgentWaitResult =
  | { kind: 'batch'; reviewId: string; batchId: string; revisionId: string; feedbackPath: string }
  | { kind: 'closed'; reviewId: string }
  | { kind: 'superseded'; reviewId: string };

type AgentClient = {
  join(path: string): Promise<{ reviewId: string; url: string }>;
  wait(reviewId: string, signal: AbortSignal): Promise<AgentWaitResult>;
  submit(reviewId: string, batchId: string, replies: AgentReplyInput[]): Promise<AgentSubmission>;
};

function print(value: unknown) {
  console.log(JSON.stringify(value));
}

async function repliesFrom(file: string): Promise<AgentReplyInput[]> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(value)) throw new Error('Reply file must contain an array of { commentId, text } entries');
  return value.map(entry => {
    if (!isRecord(entry) || !isNonemptyString(entry.commentId) || typeof entry.text !== 'string' || !entry.text.trim()) {
      throw new Error('Each reply must provide a commentId and nonempty text');
    }
    return { commentId: entry.commentId, text: entry.text };
  });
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
    .description('Join a dedicated review and exchange batches with a reviewer.')
    .showHelpAfterError('Run prless --agent --help for usage.')
    .helpCommand(false)
    .exitOverride();

  const join = root.command('join')
    .description('Create a review on the selected Git checkout and print the reviewer URL to stderr.')
    .argument('[path]', 'Git checkout to review', '.')
    .option('--wait', 'Wait for the first batch or for review closure')
    .showHelpAfterError('Run prless --agent join --help for usage.')
    .addHelpText('after', '\nExample: prless --agent join . --wait\nOutput: one joined, batch or closed JSON result on stdout.')
    .action(async (path: string, options: { wait?: boolean }) => interruptible(async signal => {
      const { reviewId, url } = await client.join(path);
      console.error(`Review ${reviewId}: ${url}`);
      signal.throwIfAborted();
      if (options.wait) print(await client.wait(reviewId, signal));
      else print({ kind: 'joined', reviewId });
    }));

  const wait = root.command('wait')
    .description('Wait for a batch or review closure. Ctrl-C exits the command while the review stays open.')
    .argument('<review-id>', 'ID printed by join; reuse it to resume an interrupted wait')
    .showHelpAfterError('Run prless --agent wait --help for usage.')
    .addHelpText('after', '\nExample: prless --agent wait REVIEW_ID\nOutput: one batch or closed JSON result on stdout.')
    .action(async (reviewId: string) => interruptible(async signal => {
      print(await client.wait(reviewId, signal));
    }));

  const submit = root.command('submit')
    .description('Capture the updated checkout and publish replies for the specified batch.')
    .argument('<review-id>', 'Review that issued the batch')
    .requiredOption('--batch <batch-id>', 'Batch to answer')
    .requiredOption('--replies <file>', 'JSON array of { commentId, text }. Use [] to publish code without replies.')
    .option('--wait', 'Continue to wait for the next batch or closure')
    .showHelpAfterError('Run prless --agent submit --help for usage.')
    .addHelpText('after', '\nExample: prless --agent submit REVIEW_ID --batch BATCH_ID --replies ./replies.json --wait\nOutput: one submitted, batch or closed JSON result on stdout.')
    .action(async (reviewId: string, options: { batch: string; replies: string; wait?: boolean }) => interruptible(async signal => {
      const submitted = await client.submit(reviewId, options.batch, await repliesFrom(options.replies));
      if (options.wait) {
        console.error(`Submitted batch ${submitted.batchId} at revision ${submitted.revisionId}.`);
        signal.throwIfAborted();
        print(await client.wait(reviewId, signal));
      } else {
        print(submitted);
      }
    }));
  for (const command of [join, wait, submit]) command.exitOverride();
  return root;
}
