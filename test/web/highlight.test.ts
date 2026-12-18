import { describe, it, expect } from 'vitest';
import { highlightLine, langFor } from '../../src/adapters/in/preact/highlight';

describe('highlight', () => {
  it('maps extensions to languages', () => {
    expect(langFor('app/Cart.kt')).toBe('kotlin');
    expect(langFor('build.gradle.kts')).toBe('kotlin');
    expect(langFor('Cart.swift')).toBe('swift');
    expect(langFor('AndroidManifest.xml')).toBe('xml');
    expect(langFor('a.json')).toBe('json');
    expect(langFor('ci.yml')).toBe('yaml');
    expect(langFor('ci.yaml')).toBe('yaml');
    expect(langFor('README.md')).toBe('markdown');
    expect(langFor('app/build.gradle')).toBe('groovy');
    expect(langFor('weird.xyz')).toBeNull();
  });

  it('maps common web, scripting and backend extensions to languages', () => {
    expect(langFor('src/app.ts')).toBe('typescript');
    expect(langFor('src/App.tsx')).toBe('typescript');
    expect(langFor('vite.config.mts')).toBe('typescript');
    expect(langFor('index.js')).toBe('javascript');
    expect(langFor('Button.jsx')).toBe('javascript');
    expect(langFor('build.mjs')).toBe('javascript');
    expect(langFor('theme.css')).toBe('css');
    expect(langFor('theme.scss')).toBe('scss');
    expect(langFor('index.html')).toBe('xml');
    expect(langFor('icon.svg')).toBe('xml');
    expect(langFor('tool.py')).toBe('python');
    expect(langFor('Main.java')).toBe('java');
    expect(langFor('main.go')).toBe('go');
    expect(langFor('lib.rs')).toBe('rust');
    expect(langFor('bin/setup.sh')).toBe('bash');
    expect(langFor('query.sql')).toBe('sql');
    expect(langFor('Cargo.toml')).toBe('ini');
    expect(langFor('gradle.properties')).toBe('properties');
    expect(langFor('docker/Dockerfile')).toBe('dockerfile');
  });

  it('colours TypeScript, so those files are not shown as plain text', () => {
    expect(highlightLine('a.ts', 'const x: number = 1;')).toContain('hljs-keyword');
  });

  it('escapes HTML in unknown files', () => {
    expect(highlightLine('weird.xyz', '<b>&"x"</b>')).toBe('&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;');
  });

  it('escapes HTML inside highlighted code too', () => {
    expect(highlightLine('A.kt', 'val s = "<script>"')).not.toContain('<script>');
  });

  it('wraps keywords for known languages and keeps one output line per input line', () => {
    const out = highlightLine('A.kt', 'val x = 1');
    expect(out).toContain('hljs-keyword');
    expect(out).not.toContain('\n');
  });

  it('keeps empty lines empty', () => {
    expect(highlightLine('A.kt', '')).toBe('');
  });
});
