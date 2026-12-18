import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve('src/adapters/in/preact/theme.css'), 'utf8');

/** The declarations of the rule whose selector is exactly `selector` (single-block rules only). */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no CSS rule for ${selector}`);
  return m[1];
}

describe('sticky layout', () => {
  it('a file card does not use overflow hidden, which would turn it into the scroll area of its sticky header', () => {
    const file = rule('.file');
    expect(file).not.toMatch(/overflow:\s*hidden/);
    expect(file).toMatch(/overflow:\s*clip/);
  });

  it('the file header and the sidebar stick just below the top bar, using one shared height', () => {
    expect(css).toMatch(/--topbar-h:\s*\d+px/);
    expect(rule('.topbar')).toMatch(/height:\s*var\(--topbar-h\)/);
    expect(rule('.file-head')).toMatch(/top:\s*var\(--topbar-h\)/);
    expect(rule('.sidebar')).toMatch(/top:\s*var\(--topbar-h\)/);
  });

  it('a comment box leaves room for the sticky bars when it is scrolled into view', () => {
    expect(rule('.comment-box')).toMatch(/scroll-margin-top:/);
  });
});
