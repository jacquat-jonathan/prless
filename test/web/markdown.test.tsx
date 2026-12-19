// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/preact';
import { Markdown } from '../../src/adapters/in/preact/components/Markdown';

afterEach(cleanup);

const html = (text: string) => render(<Markdown text={text} />).container.firstElementChild!.innerHTML;

describe('Markdown', () => {
  it('renders inline code, bold, italic and web links', () => {
    expect(html('Use `readFile` here, **not** *that* or _this_: [docs](https://example.com/a?b=1).')).toBe(
      '<p>Use <code>readFile</code> here, <strong>not</strong> <em>that</em> or <em>this</em>: <a href="https://example.com/a?b=1" target="_blank" rel="noreferrer noopener">docs</a>.</p>',
    );
  });

  it('leaves underscores and stars inside words alone', () => {
    expect(html('rename my_long_name and a*b*c')).toBe('<p>rename my_long_name and a*b*c</p>');
  });

  it('keeps everything as text: HTML stays visible and only web links become links', () => {
    expect(html('<img src=x onerror=alert(1)> [x](javascript:alert(1))')).toBe(
      '<p>&lt;img src=x onerror=alert(1)&gt; [x](javascript:alert(1))</p>',
    );
  });

  it('splits paragraphs on blank lines and keeps single line breaks', () => {
    expect(html('one\ntwo\n\nthree')).toBe('<p>one\ntwo</p><p>three</p>');
  });

  it('renders lists and fenced code blocks, the code untouched', () => {
    expect(html('Fix:\n- first `a`\n* second\n\n1. one\n2) two\n```ts\nconst **x** = 1;\n\n  y\n```\nafter')).toBe(
      '<p>Fix:</p><ul><li>first <code>a</code></li><li>second</li></ul><ol><li>one</li><li>two</li></ol>'
      + '<pre><code>const **x** = 1;\n\n  y</code></pre><p>after</p>',
    );
  });

  it('runs an unclosed code fence to the end of the comment', () => {
    expect(html('```\ncode')).toBe('<pre><code>code</code></pre>');
  });

  it('renders headings as modest headings below the page\'s own, with inline styles', () => {
    expect(html('# Title\n## What `changed`\n### Detail ###\n#### Deep')).toBe(
      '<h4>Title</h4><h5>What <code>changed</code></h5><h6>Detail</h6><h6>Deep</h6>',
    );
  });

  it('needs a space after the hashes, and ends a paragraph at a heading', () => {
    expect(html('#hashtag and #1\ntext\n## Next\nmore')).toBe('<p>#hashtag and #1\ntext</p><h5>Next</h5><p>more</p>');
  });

  it('renders a blockquote around its own paragraphs, lists and code', () => {
    expect(html('before\n> A **quoted** note\n> still quoted\n>\n> - item\n>\n> ```\n> code\n> ```\nafter')).toBe(
      '<p>before</p><blockquote><p>A <strong>quoted</strong> note\nstill quoted</p><ul><li>item</li></ul><pre><code>code</code></pre></blockquote><p>after</p>',
    );
  });

  it('keeps HTML and script links as text inside headings and quotes', () => {
    expect(html('## <img src=x onerror=alert(1)> [x](javascript:alert(1))\n> <script>alert(2)</script> [y](javascript:alert(3))\n> # <img src=y onerror=alert(4)>')).toBe(
      '<h5>&lt;img src=x onerror=alert(1)&gt; [x](javascript:alert(1))</h5>'
      + '<blockquote><p>&lt;script&gt;alert(2)&lt;/script&gt; [y](javascript:alert(3))</p><h4>&lt;img src=y onerror=alert(4)&gt;</h4></blockquote>',
    );
  });
});
