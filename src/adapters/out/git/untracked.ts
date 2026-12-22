import { createHash } from 'node:crypto';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { quotePath } from './quote';

/** Larger untracked files are shown as binary: their text would not be readable in a review anyway. */
const MAX_TEXT_BYTES = 20 * 1024 * 1024;
/** Git calls a file binary when one of its first bytes is NUL. */
const BINARY_PROBE_BYTES = 8000;

/** The patch `git diff --no-index /dev/null <file>` prints for one untracked file, built without starting git.
 *  Empty for a folder (an untracked repository) and for a file removed since it was listed. */
export async function newFilePatch(repo: string, path: string, attribute: string | undefined): Promise<string> {
  let content: Buffer;
  let mode: string;
  try {
    const file = join(repo, path);
    const stat = await lstat(file);
    if (stat.isSymbolicLink()) {
      mode = '120000';
      content = await readlink(file, { encoding: 'buffer' });
    } else if (stat.isFile()) {
      mode = stat.mode & 0o100 ? '100755' : '100644';
      if (stat.size > MAX_TEXT_BYTES) return binary(path, mode, '0000000');
      content = await readFile(file);
    } else {
      return '';
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
  const oid = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex').slice(0, 7);
  const isBinary = attribute === 'unset' || (attribute !== 'set' && content.subarray(0, BINARY_PROBE_BYTES).includes(0));
  if (isBinary) return binary(path, mode, oid);
  const head = header(path, mode, oid);
  if (content.length === 0) return head;
  const text = content.toString('utf8');
  const complete = text.endsWith('\n');
  const lines = (complete ? text.slice(0, -1) : text).split('\n');
  const range = lines.length === 1 ? '+1' : `+1,${lines.length}`;
  return `${head}--- /dev/null\n+++ ${quotePath(`b/${path}`)}${path.includes(' ') ? '\t' : ''}\n@@ -0,0 ${range} @@\n+${lines.join('\n+')}\n${complete ? '' : '\\ No newline at end of file\n'}`;
}

function header(path: string, mode: string, oid: string): string {
  return `diff --git ${quotePath(`a/${path}`)} ${quotePath(`b/${path}`)}\nnew file mode ${mode}\nindex 0000000..${oid}\n`;
}

function binary(path: string, mode: string, oid: string): string {
  return `${header(path, mode, oid)}Binary files /dev/null and ${quotePath(`b/${path}`)} differ\n`;
}
