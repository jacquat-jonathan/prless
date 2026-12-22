import { createHash } from 'node:crypto';
import type { FileDiff, Hunk, Line } from '../../../domain/types';
import { unquotePath } from './quote';

const LOCKFILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Podfile\.lock|Package\.resolved|gradle\.lockfile|Cargo\.lock|Gemfile\.lock)$|\.lock$/;
const MAX_LINES = 1500;

function pathsFromHeader(header: string): string {
  // "diff --git a/P b/P" -- for non-renames both sides are the same string
  const rest = header.slice('diff --git '.length);
  // Git quotes each side that needs it on its own: "a/x\ty" "b/x\ty", or a/old "b/ne\tw" for a rename.
  const quoted = /("(?:[^"\\]|\\.)*")$/.exec(rest);
  if (quoted) return unquotePath(quoted[1]).slice(2);
  // "a/" + path + " b/" + path: compared as a whole, since the path itself can hold " b/".
  const path = rest.slice(2, 2 + (rest.length - 5) / 2);
  if (rest === `a/${path} b/${path}`) return path;
  const m = /^a\/(.+) b\/(.+)$/.exec(rest);
  return m ? m[2] : rest;
}

function parseSection(text: string): FileDiff {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let path = pathsFromHeader(lines[0]);
  let oldPath: string | undefined;
  let status: FileDiff['status'] = 'modified';
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let added = 0;
  let removed = 0;

  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (!cur) {
      if (l.startsWith('new file mode')) status = 'added';
      else if (l.startsWith('deleted file mode')) status = 'deleted';
      else if (l.startsWith('rename from ')) {
        status = 'renamed';
        oldPath = unquotePath(l.slice('rename from '.length));
      } else if (l.startsWith('rename to ')) path = unquotePath(l.slice('rename to '.length));
      else if (l.startsWith('Binary files ') || l.startsWith('GIT binary patch')) status = 'binary';
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      cur = { header: l, lines: [] };
      hunks.push(cur);
      oldNo = Number(h[1]);
      newNo = Number(h[2]);
      continue;
    }
    if (!cur || l.startsWith('\\')) continue;
    const c = l[0];
    const body = l.slice(1);
    let line: Line;
    if (c === '+') {
      line = { kind: 'add', newNo: newNo++, text: body };
      added++;
    } else if (c === '-') {
      line = { kind: 'del', oldNo: oldNo++, text: body };
      removed++;
    } else {
      line = { kind: 'context', oldNo: oldNo++, newNo: newNo++, text: body };
    }
    cur.lines.push(line);
  }

  return {
    path,
    ...(oldPath ? { oldPath } : {}),
    status,
    added,
    removed,
    hunks,
    collapsedByDefault: /\.pbxproj$/.test(path) || LOCKFILE.test(path) || added + removed > MAX_LINES,
    hash: createHash('sha1').update(text).digest('hex'),
  };
}

export function parseDiff(raw: string): FileDiff[] {
  if (!raw) return [];
  const sections: string[] = [];
  let start = -1;
  let pos = 0;
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      if (start >= 0) sections.push(raw.slice(start, pos));
      start = pos;
    }
    pos += line.length + 1;
  }
  if (start >= 0) sections.push(raw.slice(start));
  return sections.map(parseSection);
}
