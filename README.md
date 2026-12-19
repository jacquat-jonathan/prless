# prless

[![npm version](https://img.shields.io/npm/v/prless)](https://www.npmjs.com/package/prless)
[![npm downloads](https://img.shields.io/npm/dw/prless)](https://www.npmjs.com/package/prless)
[![Validate](https://github.com/jacquat-jonathan/prless/actions/workflows/validate.yml/badge.svg)](https://github.com/jacquat-jonathan/prless/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A PR-style local review page for Git changes, **without a PR**. Review uncommitted work, branch diffs, or stacked PRs in your browser, comment on lines, and either copy comments as a prompt or run a live feedback loop with an AI coding agent over CLI or MCP.

`prless` never writes into the repository you review. Comments and viewed state are stored in your OS application data directory (macOS: `~/Library/Application Support/prless`, Linux: `$XDG_DATA_HOME/prless`, Windows: `%LOCALAPPDATA%\prless`).

![A classic prless review: the changed files on the left, a TypeScript diff on the right, and a line comment under the changed code](docs/images/classic-review.png)

*A classic review: comment on lines of your uncommitted changes, then copy the comments as a prompt.*

![An agent review after one round: the Rounds card with the agent's summary and outcome counts, and a comment thread with the agent's reply marked Fixed](docs/images/agent-review.png)

*An agent review: the agent answers a batch of comments, each reply with its outcome, and sums up the round.*

## Install & Run

```sh
npx prless                      # review the current Git repository
npx prless ./path/to/repo       # review another repository
npx prless . --no-open          # print the URL without opening a browser
```

Or install globally:

```sh
npm install -g prless
prless setup                    # install the bundled local-review AI skill & print MCP config
prless doctor                   # check Node, Git, server health, skill & logs
prless status                   # show whether the local server is running
prless stop                     # stop the running local server
prless logs                     # view recent local logs
```

The first run starts a local server on `127.0.0.1:51000` (or the next free port). Running `prless` for another repository while the server is running adds it to the same instance.

## Agent Reviews (Live Feedback Loop)

`prless` supports interactive review sessions where an AI agent joins your checkout, waits for batched comments, replies inline on each thread, and publishes updated diffs.

After each answer, the changes picker in the sub-bar (or **View changes** on a round, or `d`) shows only what the agent changed during that round, read-only. The page tells you when the agent answers; while the tab is in the background it also marks the tab title, and sends a desktop notification once you allow it (Settings → Review, or **Notify me** while the agent works).

Already reviewing? **Invite agent** in the classic page starts an agent review of the same range with your unresolved comments and shows an invitation to paste to your agent, which joins with `prless --agent join --invite INVITATION` or `start_review({ invite })`.

### MCP Server (Claude Code, OpenCode, etc.)

Start the built-in MCP server with `prless mcp`:

**Claude Code:**
```sh
claude mcp add --scope user prless -- npx -y prless mcp
```

**OpenCode (`~/.config/opencode/opencode.json`):**
```json
{
  "mcp": {
    "prless": {
      "type": "local",
      "command": ["npx", "-y", "prless", "mcp"]
    }
  }
}
```

Exposed MCP tools: `start_review`, `list_reviews`, `open_review`, `wait_for_feedback`, `submit_replies`, and `close_review`.

### CLI Protocol

```sh
prless --agent join .           # joins this checkout's open review or starts one, opens it in the browser
                                # (URL on stderr, reviewId JSON on stdout; --new, --no-open)
prless --agent join . --base main  # reviews the branch against main, committed work included
prless --agent join --invite INVITATION  # joins the review you started with Invite agent in the page
prless --agent wait REVIEW_ID   # waits for a batch of comments, or the closure with your verdict and note
prless --agent submit REVIEW_ID --batch BATCH_ID --replies ./replies.json
                                # replies with an outcome each (fixed, wont-fix, question) and a round summary
prless --agent close REVIEW_ID --note "..."  # ends the review from the agent side; never approves
prless --agent list             # open reviews of this checkout (--all: every review)
prless --agent open REVIEW_ID   # a fresh reviewer link, for a lost tab
```

Run `prless --agent --help` for full subcommand options.

## Keyboard Shortcuts

Press `?` in the app to view all shortcuts, or `⌘K` / `Ctrl+K` for the command palette:

- `j` / `k` — Next / previous file
- `n` / `p` — Next / previous comment
- `v` — Mark current file as viewed
- `c` — Write a general comment
- `a` — Reply to a comment
- `s` — Send open comments to agent
- `d` — Show the latest round's changes / back to all changes
- `l` — Switch between Unified (inline word-diff) and Split layout
- `[` — Toggle file sidebar

## Development & Validation

```sh
npm ci
npm run build
npm test
npm run validate   # typecheck, lint, lint fixtures, build, coverage (>=90%), mutation tests (>=90%), Playwright E2E
```

## License

[MIT](./LICENSE)
