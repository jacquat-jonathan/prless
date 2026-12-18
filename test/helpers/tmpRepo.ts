import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const run = promisify(execFile);

export async function makeTmpRepo(files: Record<string, string> = {}, opts: { commit?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-repo-'));
  const git = async (...args: string[]) =>
    (await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir })).stdout;
  const write = async (p: string, c: string) => {
    await mkdir(dirname(join(dir, p)), { recursive: true });
    await writeFile(join(dir, p), c);
  };
  await git('init', '-q', '-b', 'main');
  for (const [p, c] of Object.entries(files)) await write(p, c);
  if (opts.commit !== false && Object.keys(files).length) {
    await git('add', '-A');
    await git('commit', '-q', '-m', 'init');
  }
  return { dir, git, write };
}
