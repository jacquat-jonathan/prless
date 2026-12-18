import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { highlightLine } from '../../src/adapters/in/preact/highlight';

const css = readFileSync(resolve('src/adapters/in/preact/theme.css'), 'utf8');

/** One sample line per language, chosen to produce the tokens reviewers see most. */
const SAMPLES: Record<string, string[]> = {
  'a.ts': [
    "import { readFile } from 'node:fs/promises';",
    'export async function load(path: string, limit = 100): Promise<User[]> {',
    'const users = JSON.parse(raw) as User[]; // parse',
    'return users.filter((u) => u.name.length > 0).slice(0, limit);',
    'class Cart extends Base { private total = 0; }',
    'const s = `Hello ${name}`;',
  ],
  'A.kt': ['class Greeter(private val name: String) {', '@Composable fun greet(): String = "Hello, $name"'],
  'a.css': ['.card { color: #333; padding: 12px; }', '@media (max-width: 900px) { .x { top: 0 } }'],
  'a.py': ['def load(path: str) -> list[int]:', '    return [int(x) for x in open(path)]  # ints'],
  'a.html': ['<div class="card" id="main">Hi</div>'],
  'a.json': ['{ "name": "demo", "count": 3, "ok": true }'],
  'a.yml': ['name: build', '  - run: npm test'],
  'a.sh': ['export PATH="$HOME/bin:$PATH" && echo done'],
};

function tokenClasses(): Set<string> {
  const found = new Set<string>();
  for (const [path, lines] of Object.entries(SAMPLES)) {
    for (const line of lines) {
      for (const m of highlightLine(path, line).matchAll(/class="([^"]+)"/g)) {
        const cls = m[1].split(' ').find((c) => c.startsWith('hljs-'));
        if (cls) found.add(cls);
      }
    }
  }
  return found;
}

/** Whether some rule whose selector list names `.cls` (as a whole class) sets a colour. */
function hasColour(cls: string): boolean {
  const name = cls.replace(/[-]/g, '\\-');
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = m[1].split(',').map((s) => s.trim());
    if (selectors.some((s) => new RegExp(`\\.${name}(?![\\w-])`).test(s)) && /(^|;)\s*color:/.test(m[2])) return true;
  }
  return false;
}

describe('code token colours', () => {
  it('gives every token class the highlighter emits for common languages a colour', () => {
    const classes = tokenClasses();
    expect(classes.size).toBeGreaterThan(8);
    expect([...classes].filter((c) => !hasColour(c))).toEqual([]);
  });

  it('defines every token colour variable for both the light and the dark theme', () => {
    const light = /:root \{([^}]*)\}/.exec(css)![1];
    const dark = /:root\[data-theme='dark'\] \{([^}]*)\}/.exec(css)![1];
    const used = new Set([...css.matchAll(/var\((--tok-[\w-]+)\)/g)].map((m) => m[1]));
    for (const v of used) {
      expect(light, `${v} in light`).toContain(`${v}:`);
      expect(dark, `${v} in dark`).toContain(`${v}:`);
    }
  });
});
