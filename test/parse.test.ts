import { describe, it, expect } from 'vitest';
import { parseDiff } from '../src/adapters/out/git/parse';

const modified = `diff --git a/src/A.kt b/src/A.kt
index 111..222 100644
--- a/src/A.kt
+++ b/src/A.kt
@@ -1,3 +1,3 @@ fun x()
 keep
-old
+new
 tail
`;

describe('parseDiff', () => {
  it('parses modified file with line numbers on both sides', () => {
    const [f] = parseDiff(modified);
    expect(f.path).toBe('src/A.kt');
    expect(f.status).toBe('modified');
    expect([f.added, f.removed]).toEqual([1, 1]);
    expect(f.hunks[0].lines).toEqual([
      { kind: 'context', oldNo: 1, newNo: 1, text: 'keep' },
      { kind: 'del', oldNo: 2, text: 'old' },
      { kind: 'add', newNo: 2, text: 'new' },
      { kind: 'context', oldNo: 3, newNo: 3, text: 'tail' },
    ]);
  });

  it('labels added, deleted and renamed files', () => {
    const raw = `diff --git a/n.txt b/n.txt
new file mode 100644
--- /dev/null
+++ b/n.txt
@@ -0,0 +1 @@
+hi
diff --git a/d.txt b/d.txt
deleted file mode 100644
--- a/d.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/o.txt b/p.txt
similarity index 100%
rename from o.txt
rename to p.txt
`;
    const f = parseDiff(raw);
    expect(f.map((x) => [x.path, x.status])).toEqual([
      ['n.txt', 'added'],
      ['d.txt', 'deleted'],
      ['p.txt', 'renamed'],
    ]);
    expect(f[2].oldPath).toBe('o.txt');
  });

  it('marks binary files status binary with no hunks', () => {
    const [f] = parseDiff(`diff --git a/i.png b/i.png
index 1..2 100644
Binary files a/i.png and b/i.png differ
`);
    expect(f.status).toBe('binary');
    expect(f.path).toBe('i.png');
    expect(f.hunks).toEqual([]);
  });

  it('detects the binary patch form and ignores preamble text', () => {
    const [file] = parseDiff('Preamble\ndiff --git a/img.bin b/img.bin\nGIT binary patch\nliteral 0');
    expect(file).toMatchObject({ path: 'img.bin', status: 'binary', hunks: [] });
    expect(parseDiff('No file headers')).toEqual([]);
  });

  it('uses the destination on unequal-length headers and the rename metadata when present', () => {
    const [file] = parseDiff('diff --git a/a b/long\nrename from a\nrename to long');
    expect(file).toMatchObject({ path: 'long', oldPath: 'a', status: 'renamed' });
  });

  it('handles no newline at end of file', () => {
    const [f] = parseDiff(`diff --git a/a b/a
--- a/a
+++ b/a
@@ -1 +1 @@
-x
\\ No newline at end of file
+y
\\ No newline at end of file
`);
    expect(f.hunks[0].lines.map((l) => l.text)).toEqual(['x', 'y']);
  });

  it('handles CRLF content without dropping the \\r', () => {
    const [f] = parseDiff('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\r\n+y\r\n'.replace('-x\r\n', '-x\r\n'));
    expect(f.hunks[0].lines.map((l) => l.text)).toEqual(['x\r', 'y\r']);
  });

  it('handles paths with spaces', () => {
    const [f] = parseDiff(`diff --git a/dir x/h w.txt b/dir x/h w.txt
Binary files a/dir x/h w.txt and b/dir x/h w.txt differ
`);
    expect(f.path).toBe('dir x/h w.txt');
  });

  it('collapses pbxproj and lockfiles by default', () => {
    const mk = (p: string) =>
      parseDiff(`diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-a\n+b\n`)[0].collapsedByDefault;
    expect(mk('App.xcodeproj/project.pbxproj')).toBe(true);
    expect(mk('package-lock.json')).toBe(true);
    expect(mk('Podfile.lock')).toBe(true);
    expect(mk('src/A.kt')).toBe(false);
  });

  it('collapses files with more than 1500 changed lines', () => {
    const body = Array.from({ length: 1501 }, (_, i) => `+l${i}`).join('\n');
    const [f] = parseDiff(`diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n@@ -0,0 +1,1501 @@\n${body}\n`);
    expect(f.collapsedByDefault).toBe(true);
  });

  it('hash changes when the file diff changes', () => {
    const a = parseDiff(modified)[0].hash;
    const b = parseDiff(modified.replace('+new', '+newer'))[0].hash;
    expect(a).not.toBe(b);
    expect(parseDiff(modified)[0].hash).toBe(a);
  });

  it('returns an empty list for empty input', () => {
    expect(parseDiff('')).toEqual([]);
  });

  it('reads the paths git quotes, on either side', () => {
    const files = parseDiff([
      'diff --git "a/we\\"ird\\t\\303\\251.txt" "b/we\\"ird\\t\\303\\251.txt"', 'new file mode 100644', '',
      'diff --git a/plain.txt "b/ta\\tb.txt"', 'similarity index 100%', 'rename from plain.txt', 'rename to "ta\\tb.txt"', '',
    ].join('\n'));
    expect(files.map(({ path, oldPath }) => [path, oldPath])).toEqual([['we"ird\té.txt', undefined], ['ta\tb.txt', 'plain.txt']]);
  });
});
