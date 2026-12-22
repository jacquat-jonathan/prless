import type { Hunk, Line } from '../../../domain/types';
import hljs from 'highlight.js/lib/core';
import kotlin from 'highlight.js/lib/languages/kotlin';
import swift from 'highlight.js/lib/languages/swift';
import xml from 'highlight.js/lib/languages/xml';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import markdown from 'highlight.js/lib/languages/markdown';
import groovy from 'highlight.js/lib/languages/groovy';
import typescript from 'highlight.js/lib/languages/typescript';
import javascript from 'highlight.js/lib/languages/javascript';
import css from 'highlight.js/lib/languages/css';
import scss from 'highlight.js/lib/languages/scss';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import ini from 'highlight.js/lib/languages/ini';
import properties from 'highlight.js/lib/languages/properties';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import ruby from 'highlight.js/lib/languages/ruby';
import php from 'highlight.js/lib/languages/php';
import dart from 'highlight.js/lib/languages/dart';
import scala from 'highlight.js/lib/languages/scala';
import lua from 'highlight.js/lib/languages/lua';
import perl from 'highlight.js/lib/languages/perl';
import r from 'highlight.js/lib/languages/r';
import powershell from 'highlight.js/lib/languages/powershell';
import graphql from 'highlight.js/lib/languages/graphql';
import makefile from 'highlight.js/lib/languages/makefile';
import protobuf from 'highlight.js/lib/languages/protobuf';
import less from 'highlight.js/lib/languages/less';
import objectivec from 'highlight.js/lib/languages/objectivec';
import elixir from 'highlight.js/lib/languages/elixir';
import haskell from 'highlight.js/lib/languages/haskell';
import diff from 'highlight.js/lib/languages/diff';

const LANGUAGES = {
  kotlin, swift, xml, json, yaml, markdown, groovy, typescript, javascript, css, scss,
  python, java, go, rust, bash, sql, ini, properties, dockerfile,
  c, cpp, csharp, ruby, php, dart, scala, lua, perl, r,
  powershell, graphql, makefile, protobuf, less, objectivec, elixir, haskell, diff,
};
for (const [name, language] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, language);

const BY_EXT: Record<string, string> = {
  kt: 'kotlin', kts: 'kotlin', swift: 'swift', json: 'json',
  yml: 'yaml', yaml: 'yaml', md: 'markdown', gradle: 'groovy',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  css: 'css', scss: 'scss', xml: 'xml', html: 'xml', htm: 'xml', svg: 'xml',
  py: 'python', java: 'java', go: 'go', rs: 'rust', sh: 'bash', bash: 'bash', zsh: 'bash',
  sql: 'sql', toml: 'ini', ini: 'ini', properties: 'properties',
  c: 'c', h: 'cpp', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hh: 'cpp', hpp: 'cpp', hxx: 'cpp', ino: 'cpp', cs: 'csharp', csx: 'csharp',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby', php: 'php', dart: 'dart', scala: 'scala', sbt: 'scala', lua: 'lua', pl: 'perl', pm: 'perl', r: 'r',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', graphql: 'graphql', gql: 'graphql', mk: 'makefile', proto: 'protobuf', less: 'less',
  m: 'objectivec', mm: 'objectivec', ex: 'elixir', exs: 'elixir', hs: 'haskell', diff: 'diff', patch: 'diff',
  vue: 'xml', svelte: 'xml', csproj: 'xml', plist: 'xml', xsd: 'xml', pyi: 'python', jsonc: 'json', json5: 'json', tf: 'ini',
};
const BY_NAME: Record<string, string> = { Makefile: 'makefile', GNUmakefile: 'makefile', Gemfile: 'ruby', Rakefile: 'ruby', Podfile: 'ruby', Containerfile: 'dockerfile' };

export function langFor(path: string): string | null {
  const name = path.split('/').pop() ?? '';
  if (/^Dockerfile(\.|$)/.test(name)) return 'dockerfile';
  if (Object.hasOwn(BY_NAME, name)) return BY_NAME[name];
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return Object.hasOwn(BY_EXT, ext) ? BY_EXT[ext] : null;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Highlight a single line of code (HTML-safe), on its own: a token that began on an earlier line is not known. */
export function highlightLine(path: string, text: string): string {
  return text ? highlighted(path, text) : '';
}

function highlighted(path: string, text: string): string {
  const language = langFor(path);
  if (!language) return escapeHtml(text);
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(text);
  }
}

/** Splits highlighted code into lines, closing the spans open at the end of a line and opening them again on the next. */
export function splitHighlighted(html: string): string[] {
  const open: string[] = [];
  return html.split('\n').map((line) => {
    const before = open.join('');
    for (const [tag] of line.matchAll(/<span[^>]*>|<\/span>/g)) {
      if (tag === '</span>') open.pop();
      else open.push(tag);
    }
    return before + line + '</span>'.repeat(open.length);
  });
}

const hunks = new WeakMap<Hunk, Map<Line, string>>();

/** The highlighted code of every line of a hunk. Each side is highlighted as a whole, so that a comment or a string over
 *  several lines is coloured on all of them; one that began before the hunk is still not known. */
export function highlightHunk(path: string, hunk: Hunk): Map<Line, string> {
  const known = hunks.get(hunk);
  if (known) return known;
  const code = new Map<Line, string>();
  for (const kind of ['del', 'add'] as const) {
    const side = hunk.lines.filter((line) => line.kind === kind || line.kind === 'context');
    const rows = splitHighlighted(highlighted(path, side.map((line) => line.text.replace(/\r$/, '')).join('\n')));
    side.forEach((line, i) => code.set(line, rows[i]));
  }
  hunks.set(hunk, code);
  return code;
}
