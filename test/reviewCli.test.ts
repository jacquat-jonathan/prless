import { expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { createCli } from '../src/adapters/in/cli/review-cli';
import type { ReviewOperation } from '../src/application/review-launch';

it('runs the MCP server for `review mcp` alone, and reviews a folder named mcp by its path', async () => {
  const review = vi.fn<ReviewOperation>(async () => ({ url: 'http://127.0.0.1:1/', port: 1, repoId: 'r', reused: true }));
  const runMcp = vi.fn(async () => {});
  const cliProcess = { on: vi.fn(), exit: vi.fn() };
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const run = createCli(review, () => new Command(), runMcp, { version: '0.0.0-test' });

  await run(['mcp'], cliProcess);
  expect(runMcp).toHaveBeenCalledOnce();
  expect(review).not.toHaveBeenCalled();

  await run(['./mcp', '--no-open'], cliProcess);
  expect(runMcp).toHaveBeenCalledOnce();
  expect(review).toHaveBeenCalledWith('./mcp', { open: false });
});

it('prints the version it is given for --version', async () => {
  const review = vi.fn<ReviewOperation>();
  const cliProcess = { on: vi.fn(), exit: vi.fn() };
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    await createCli(review, () => new Command(), undefined, { version: '9.8.7-test' })(['--version'], cliProcess);
    expect(stdout).toHaveBeenCalledWith('9.8.7-test\n');
    expect(cliProcess.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(review).not.toHaveBeenCalled();
  } finally {
    stdout.mockRestore();
  }
});
