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

const LANGUAGES = {
  kotlin, swift, xml, json, yaml, markdown, groovy, typescript, javascript, css, scss,
  python, java, go, rust, bash, sql, ini, properties, dockerfile,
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
};

export function langFor(path: string): string | null {
  const name = path.split('/').pop() ?? '';
  if (/^Dockerfile(\.|$)/.test(name)) return 'dockerfile';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return BY_EXT[ext] ?? null;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Highlight a single line of code (HTML-safe). Lines are highlighted on their own, so a
 *  token that spans several lines, such as a block comment, is only coloured per line. */
export function highlightLine(path: string, text: string): string {
  if (!text) return '';
  const language = langFor(path);
  if (!language) return escapeHtml(text);
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(text);
  }
}
