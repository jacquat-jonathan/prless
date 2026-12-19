// Regenerates the README screenshots in docs/images from the built page: `npm run build`, then `npm run screenshots`.
// It builds a small demo repository in a temporary directory, serves it with prless (its own data directory, no
// browser window), drives the reviewer side in headless Chromium and the agent side through the CLI, and removes
// everything it made except the two images.
import { chromium } from '@playwright/test';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const binary = join(root, 'bin/prless');
const images = join(root, 'docs/images');
const execute = promisify(execFile);

// One viewport for both images; GitHub shows them about 900 px wide, so the page is drawn at twice the density.
const VIEWPORT = { width: 1280, height: 800 };

const BEFORE = {
  'lib/index.ts': `export { slugify } from './slugify';
`,
  'lib/slugify.ts': `/** Turns a title into a URL-safe slug. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/\\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
}
`,
  'test/slugify.test.ts': `import { expect, test } from 'vitest';
import { slugify } from '../lib';

test('joins words with dashes', () => {
  expect(slugify('Hello World')).toBe('hello-world');
});
`,
};

const AFTER = {
  'lib/index.ts': `export { slugify, type SlugOptions } from './slugify';
`,
  'lib/slugify.ts': `export type SlugOptions = {
  /** Longest slug to return; a longer one is cut at a dash. */
  maxLength?: number;
};

/** Turns a title into a URL-safe slug: "Crème brûlée!" becomes "creme-brulee". */
export function slugify(title: string, options: SlugOptions = {}): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return options.maxLength ? truncate(slug, options.maxLength) : slug;
}

function truncate(slug: string, maxLength: number): string {
  if (slug.length <= maxLength) return slug;
  const cut = slug.slice(0, maxLength);
  return cut.slice(0, cut.lastIndexOf('-'));
}
`,
  'test/slugify.test.ts': `import { expect, test } from 'vitest';
import { slugify } from '../lib';

test('joins words with dashes', () => {
  expect(slugify('Hello World')).toBe('hello-world');
});

test('drops accents and punctuation', () => {
  expect(slugify('Crème brûlée!')).toBe('creme-brulee');
});

test('cuts a long slug at a dash', () => {
  expect(slugify('A very long title indeed', { maxLength: 12 })).toBe('a-very-long');
});
`,
};

/** What the agent changes in its round: the truncation keeps a word with no dash, with a test for it. */
const FIXED = {
  'lib/slugify.ts': AFTER['lib/slugify.ts'].replace(
    "  return cut.slice(0, cut.lastIndexOf('-'));",
    "  const dash = cut.lastIndexOf('-');\n  return dash > 0 ? cut.slice(0, dash) : cut;",
  ),
  'test/slugify.test.ts': `${AFTER['test/slugify.test.ts']}
test('cuts a single long word where it must', () => {
  expect(slugify('Supercalifragilistic', { maxLength: 9 })).toBe('supercali');
});

test('returns an empty slug for a title of only punctuation', () => {
  expect(slugify('!!!')).toBe('');
});
`,
};

async function writeFiles(repo, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), text);
  }
}

/** Starts `prless <repo>` as a user would, and resolves with the server process and the page's URL. */
function startServer(repo, env) {
  const server = spawn(binary, [repo, '--no-open'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolveStart, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`prless did not start: ${output}`)), 15_000);
    const collect = (chunk) => {
      output += chunk.toString();
      const match = output.match(/prless: (http:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolveStart({ server, url: match[1] }); }
    };
    server.stdout.on('data', collect);
    server.stderr.on('data', collect);
    server.once('exit', (code) => { clearTimeout(timer); reject(new Error(`prless exited (${code}): ${output}`)); });
  });
}

async function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const stopped = new Promise((done) => server.once('exit', () => done()));
  server.kill('SIGTERM');
  await stopped;
}

async function lineComment(page, file, line, text) {
  const frame = page.locator('section.file').filter({ has: page.locator('.file-head .path', { hasText: file }) });
  await frame.locator('.row').filter({ has: page.getByRole('button', { name: `Comment on new line ${line}`, exact: true }) }).first().hover();
  await frame.getByRole('button', { name: `Comment on new line ${line}`, exact: true }).click();
  await page.locator('textarea').fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
  await page.locator('.comment', { hasText: text.replaceAll('`', '') }).waitFor();
}

/** Puts the thread holding `text` in view, a little below the top bars, without animating. */
async function scrollTo(page, text, offset) {
  await page.locator('.comment', { hasText: text }).first().evaluate((element, gap) => {
    const scroller = document.scrollingElement;
    let parent = element.parentElement;
    while (parent && !(parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY))) parent = parent.parentElement;
    const box = element.getBoundingClientRect();
    (parent ?? scroller).scrollBy({ top: box.top - gap, behavior: 'instant' });
  }, offset);
}

async function settle(page) {
  await page.mouse.move(VIEWPORT.width - 2, VIEWPORT.height - 2);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
}

async function main() {
  if (!existsSync(join(root, 'dist/cli/cli.mjs'))) throw new Error('Build prless first: npm run build');
  await mkdir(images, { recursive: true });
  const dir = await mkdtemp(join(tmpdir(), 'prless-screenshots-'));
  // The folder's name is the repository name the page shows.
  const repo = join(dir, 'slugkit');
  const env = { ...process.env, PRLESS_DATA_DIR: join(dir, 'data'), PRLESS_NO_OPEN: '1' };
  let server;
  let browser;
  try {
    await mkdir(repo);
    const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Demo');
    git('config', 'user.email', 'demo@example.com');
    await writeFiles(repo, BEFORE);
    git('add', '.');
    git('commit', '-qm', 'Add slugify');
    git('checkout', '-qb', 'slug-options');
    await writeFiles(repo, AFTER);

    const started = await startServer(repo, env);
    server = started.server;
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, colorScheme: 'light' });

    // A classic review: the file list, the diff and a line comment.
    const classic = await context.newPage();
    await classic.goto(started.url);
    await classic.locator('.row .code', { hasText: 'lastIndexOf' }).waitFor();
    await lineComment(classic, 'slugify.ts', 21, 'When the first word is longer than `maxLength` there is no dash: `lastIndexOf` returns -1 and this drops the last character instead. Keep `cut` as is in that case?');
    await scrollTo(classic, 'there is no dash', 330);
    await settle(classic);
    await classic.screenshot({ path: join(images, 'classic-review.png') });
    await classic.close();

    // An agent review of the same change: the agent joins through the CLI, the reviewer sends a batch, the agent answers.
    const agent = (...args) => execute(binary, ['--agent', ...args], { cwd: repo, env, timeout: 15_000 });
    const joined = await agent('join', '.', '--new');
    const { reviewId } = JSON.parse(joined.stdout);
    const page = await context.newPage();
    await page.goto(joined.stderr.match(/https?:\/\/\S+/)[0]);
    await page.locator('.row .code', { hasText: 'lastIndexOf' }).waitFor();
    await lineComment(page, 'slugify.ts', 21, 'A first word longer than `maxLength` has no dash, so `lastIndexOf` returns -1 and this drops a character. Keep `cut` as is then?');
    await lineComment(page, 'slugify.ts', 9, 'NFKD also turns `ﬁ` into `fi` and `²` into `2`. Is that what we want in slugs?');
    // A general comment sits right under the rounds card, so its answer is in the picture with the round.
    await page.getByRole('button', { name: 'General comment' }).click();
    await page.locator('textarea').fill('Can you add a test for a title with nothing but punctuation, like `!!!`?');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await page.locator('.comment', { hasText: 'nothing but punctuation' }).waitFor();
    await page.getByRole('button', { name: 'Send to agent (3)' }).click();
    await page.getByRole('button', { name: 'Send batch (3)' }).click();
    const batch = JSON.parse((await agent('wait', reviewId)).stdout);
    const { comments } = JSON.parse(await readFile(batch.feedbackPath, 'utf8'));
    const about = (word) => comments.find((comment) => comment.text.includes(word)).id;
    await writeFiles(repo, FIXED);
    const replies = join(dir, 'replies.json');
    await writeFile(replies, JSON.stringify({
      replies: [
        { commentId: about('punctuation'), outcome: 'fixed', text: 'Added. `slugify(\'!!!\')` returns an empty string, and the new test pins that down.' },
        { commentId: about('lastIndexOf'), outcome: 'fixed', text: 'Good catch. `truncate` now keeps the cut when it has no dash, and a new test covers a single long word.' },
        { commentId: about('NFKD'), outcome: 'wont-fix', text: 'I would keep it: a slug holds only ASCII letters and digits, and `fi` reads better than dropping the ligature.' },
      ],
      summary: 'Fixed the cut of a single long word and added tests for it and for a title of only punctuation. Kept the NFKD normalisation; the reasons are in its thread.',
    }));
    await agent('submit', reviewId, '--batch', batch.batchId, '--replies', replies);
    await page.getByRole('region', { name: 'Agent rounds' }).waitFor({ timeout: 10_000 });
    await page.locator('.agent-reply', { hasText: 'Good catch' }).waitFor();
    const banner = page.getByRole('button', { name: 'Dismiss' });
    if (await banner.isVisible()) await banner.click();
    await settle(page);
    await page.screenshot({ path: join(images, 'agent-review.png') });
  } finally {
    await browser?.close();
    if (server) await stopServer(server);
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
