import type { FileDiff } from './types';

export function currentViewed(viewed: Record<string, string>, files: FileDiff[]): Record<string, string> {
  const hashes = new Map(files.map((file) => [file.path, file.hash]));
  const entries = Object.entries(viewed);
  const current = entries.filter(([path, hash]) => hashes.get(path) === hash);
  return current.length === entries.length ? viewed : Object.fromEntries(current);
}
