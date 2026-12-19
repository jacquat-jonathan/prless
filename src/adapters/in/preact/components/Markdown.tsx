import type { ComponentChildren } from 'preact';

// `code`, **bold**, *italic* or _italic_ (not inside a word), and [text](https://…) links.
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<!\w)\*([^*\s][^*\n]*?)\*(?!\w)|(?<!\w)_([^_\s][^_\n]*?)_(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;

function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<code>{m[1]}</code>);
    else if (m[2] !== undefined) out.push(<strong>{inline(m[2])}</strong>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<em>{inline(m[3] ?? m[4])}</em>);
    else out.push(<a href={m[6]} target="_blank" rel="noreferrer noopener">{m[5]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const FENCE = /^\s*```/;
const BULLET = /^\s*[-*]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
// `# Title`, with a space after one to six hashes; closing hashes are dropped.
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
/** Lines that start a block of their own, and so end a paragraph. */
const startsBlock = (line: string) => FENCE.test(line) || BULLET.test(line) || NUMBER.test(line) || HEADING.test(line) || QUOTE.test(line);

type Block =
  | { kind: 'code'; text: string }
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'quote'; blocks: Block[] };

/** Split a comment into paragraphs, headings, quotes, lists and fenced code blocks. */
export function parseBlocks(text: string): Block[] {
  const lines = text.split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const takeWhile = (test: (line: string) => boolean) => {
    const taken: string[] = [];
    while (i < lines.length && test(lines[i])) taken.push(lines[i++]);
    return taken;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE.test(line)) {
      i++;
      const code = takeWhile((l) => !FENCE.test(l));
      i++; // the closing fence, if any
      blocks.push({ kind: 'code', text: code.join('\n') });
    } else if (HEADING.test(line)) {
      const [, hashes, heading] = HEADING.exec(line)!;
      i++;
      blocks.push({ kind: 'heading', level: hashes.length, text: heading });
    } else if (QUOTE.test(line)) {
      // A quote holds blocks of its own: its lines, without their marker, are split the same way.
      blocks.push({ kind: 'quote', blocks: parseBlocks(takeWhile((l) => QUOTE.test(l)).map((l) => l.replace(QUOTE, '')).join('\n')) });
    } else if (BULLET.test(line)) {
      blocks.push({ kind: 'ul', items: takeWhile((l) => BULLET.test(l)).map((l) => l.replace(BULLET, '')) });
    } else if (NUMBER.test(line)) {
      blocks.push({ kind: 'ol', items: takeWhile((l) => NUMBER.test(l)).map((l) => l.replace(NUMBER, '')) });
    } else if (!line.trim()) {
      i++;
    } else {
      const paragraph = takeWhile((l) => !!l.trim() && !startsBlock(l));
      blocks.push({ kind: 'p', text: paragraph.join('\n') });
    }
  }
  return blocks;
}

/** A heading in a comment sits below the page's own headings: `#` is an h4, `##` an h5, deeper ones an h6. */
const HEADING_TAGS = ['h4', 'h5', 'h6'] as const;

function render(blocks: Block[]): ComponentChildren[] {
  return blocks.map((b, i) => {
    if (b.kind === 'code') return <pre key={i}><code>{b.text}</code></pre>;
    if (b.kind === 'p') return <p key={i}>{inline(b.text)}</p>;
    if (b.kind === 'heading') {
      const Tag = HEADING_TAGS[Math.min(b.level, HEADING_TAGS.length) - 1];
      return <Tag key={i}>{inline(b.text)}</Tag>;
    }
    if (b.kind === 'quote') return <blockquote key={i}>{render(b.blocks)}</blockquote>;
    const items = b.items.map((item, j) => <li key={j}>{inline(item)}</li>);
    return b.kind === 'ul' ? <ul key={i}>{items}</ul> : <ol key={i}>{items}</ol>;
  });
}

/** A comment's text with basic Markdown: paragraphs, headings, quotes, lists, fenced code and inline styles.
 *  Everything is rendered as elements and text, never as HTML, so a comment cannot inject markup. */
export function Markdown({ text, class: className = 'md' }: { text: string; class?: string }) {
  return <div class={className}>{render(parseBlocks(text))}</div>;
}
