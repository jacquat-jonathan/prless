const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\' };
const NAMES = new Map(Object.entries(ESCAPES).map(([name, char]) => [char, name]));

/** A path as git writes it in a patch: in C-style quotes when it holds a quote, a backslash or a control character. */
export function quotePath(path: string): string {
  // oxlint-disable-next-line no-control-regex
  const special = /["\\\x00-\x1f\x7f]/g;
  if (!special.test(path)) return path;
  const escaped = path.replace(special, char => `\\${NAMES.get(char) ?? char.charCodeAt(0).toString(8).padStart(3, '0')}`);
  return `"${escaped}"`;
}

/** The path a patch names, without git's quotes. */
export function unquotePath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const bytes: Buffer[] = [];
  for (const [, octal, escape, plain] of raw.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)) {
    if (octal) bytes.push(Buffer.from([Number.parseInt(octal, 8)]));
    else bytes.push(Buffer.from(plain ?? ESCAPES[escape] ?? escape));
  }
  return Buffer.concat(bytes).toString('utf8');
}
