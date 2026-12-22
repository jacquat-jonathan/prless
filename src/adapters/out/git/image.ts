import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { ReviewerError } from '../../../application/review-errors';
import type { FileImage, Query } from '../../../application/review-model';
import { commitsOf, workingFile } from './git';

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** The bytes of a file in a commit, or null when it is not there. */
function blob(repo: string, commit: string, path: string): Promise<Buffer | null> {
  return new Promise((done, fail) => {
    execFile('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: repo, encoding: 'buffer', maxBuffer: MAX_IMAGE_BYTES }, (error, stdout) => {
      if (!error) return done(stdout);
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return fail(new ReviewerError(`${path} is too large to show`));
      done(null);
    });
  });
}

async function onDisk(repo: string, path: string): Promise<Buffer | null> {
  let file: string;
  try {
    file = await workingFile(repo, path);
  } catch {
    return null;
  }
  if ((await stat(file)).size > MAX_IMAGE_BYTES) throw new ReviewerError(`${path} is too large to show`);
  return readFile(file);
}

/** An image as one side of a review shows it, or null when that side has none. */
export async function readImage(repo: string, query: Query, path: string, side: 'old' | 'new'): Promise<FileImage | null> {
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) throw new ReviewerError(`${path} is not an image prless can show`);
  const { base, head } = await commitsOf(repo, query);
  const commit = side === 'old' ? base : head;
  const data = commit ? await blob(repo, commit, path) : side === 'new' ? await onDisk(repo, path) : null;
  return data && { type, data: data.toString('base64') };
}
