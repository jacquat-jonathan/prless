# Connecting AI Agents to prless (`prless mcp`)

prless supports two ways for an AI coding agent to receive your review comments as a single batch and reply to each thread:

1. **MCP server (`prless mcp`)**: recommended for **Claude Code**, **OpenCode**, **Antigravity**, **Cursor**, **Codex**, and any stdio MCP client.
2. **CLI loop (`prless --agent`)**: works in any shell or script without MCP.

Both join a dedicated agent review of the checkout in the local prless server (started on demand), reusing the checkout's open review if there is one, and open it in your browser.

Comments you write in the browser are saved locally as `open` and are **not** sent to the agent on every save. They are sent all at once when you click **Send to agent** (or press `s`); unless you turned the confirmation off in the settings, a dialog lets you pick which open comments go in the batch.

---

## Available MCP Tools

When connected via `prless mcp`, the agent gets seven tools. Each returns its result as JSON text.

| Tool | Purpose |
|---|---|
| `start_review({ path?, new?, openBrowser?, base?, head?, invite? })` | Joins the open review of the Git checkout at `path` (default `"."`), or starts one, and opens it in your browser. Without `base` the review compares uncommitted changes; with `base` it compares the branch (or `head`) with that base (see [Reviewing a branch or a stack](#reviewing-a-branch-or-a-stack)). With `invite`, it joins the review you started in the page instead (see [Inviting an agent from the page](#inviting-an-agent-from-the-page)); `invite` takes no `new`, `base` or `head`. Returns `{ reviewId, reused, invited, url, browser, activeBatchId, target, next }`. `reused` is `true` when an open review of the same checkout was found; `new: true` always starts a new one. `invited` is `true` when the agent joined with an invitation. `url` is `null` when the review is already open in a connected browser tab (see below). `browser` is `{ status: "opened" }`, `{ status: "skipped", reason }` or `{ status: "failed", reason }`. `activeBatchId` names a batch that is already waiting. `next` is a short hint for the agent. `openBrowser: false` only returns the URL. |
| `list_reviews({ path?, all? })` | Lists the open reviews of the checkout at `path` (default `"."`), newest first, as `{ reviews }`. With `all: true` it lists every review this agent joined, in any checkout, closed ones included. Each review is `{ reviewId, repoId, repoPath, branch, createdAt, updatedAt, closed, target, activeBatchId, batchDelivered, rounds, openComments, reviewerConnected }`. |
| `open_review({ reviewId, openBrowser? })` | Mints a fresh reviewer link for a review and opens it, for a tab that was closed or lost. Returns `{ reviewId, url, browser }`. |
| `add_notes({ reviewId, notes })` | Marks places in the agent's own changes that deserve a closer look, when you turned that on (see [Notes on the agent's own changes](#notes-on-the-agents-own-changes)). |
| `wait_for_feedback({ reviewId, timeoutSeconds? })` | Waits until you click **Send to agent** or close the review. Returns `{ kind: "batch", reviewId, batchId, revisionId, feedback }`, where `feedback` is the batch with its `comments` inline, or `{ kind: "closed", reviewId, closedBy, verdict, note, hint }` (see [Closing a review](#closing-a-review)). After `timeoutSeconds` it returns `{ kind: "pending", reviewId, hint }`, and the agent calls it again. If another wait on the same review starts, the earlier one returns `{ kind: "superseded", reviewId, hint }` without feedback, and the agent stops that wait. |
| `submit_replies({ reviewId, batchId, replies, summary?, checks? })` | Captures the updated checkout and publishes the replies, an array of `{ commentId, text, outcome? }` (may be empty to publish code changes only). `outcome` is `fixed`, `wont-fix` or `question`; `summary` is a short Markdown summary of the round (see [Outcomes and round summaries](#outcomes-and-round-summaries)), and `checks` what the agent ran (see [Checks](#checks)). Returns `{ kind: "submitted", reviewId, batchId, revisionId }`, plus a `warning` when the agent's commits are not in the diff (see below). |
| `close_review({ reviewId, note? })` | Ends the review from the agent side, for example when the user asks it to stop. It never approves the work and takes no verdict. Returns `{ kind: "closed", reviewId, closedBy, verdict, note }`; if you had already closed the review, that is your closure, with your verdict. |

The agent token that authorizes these calls stays in a private file in the prless data directory; the tools never return it to the model.

### Same checkout, same review

A second `start_review` (or `prless --agent join`) on the same checkout returns its open review instead of a new one, so an agent that lost its context does not leave you with two tabs. "Same checkout" means the repository top level with symlinks resolved: a subdirectory joins the review of its top level, and two Git worktrees are two checkouts. A closed review is never reused; among several open ones the most recently updated wins.

When a reused review has no reviewer tab connected, the agent gets a fresh link and the browser opens it. When a tab asked for the review in the last 90 seconds, no new link is minted and nothing opens: `url` is `null` and the review is already in your browser. If you closed that tab, ask the agent to call `open_review` (or run `prless --agent open <review-id>`). Each review keeps its ten newest reviewer links; an older tab then shows how to get a fresh one.

### Inviting an agent from the page

Already reviewing in the classic page (`prless <path>`)? **Invite agent**, next to **Copy as prompt**, starts an agent review of the same checkout and the same range (uncommitted changes, or the branch against its base) and takes the tab there. While an agent holds an open review of the checkout, the invite is refused: the dialog names that review and the commands to get its link or end it, `prless --agent open <review-id>` and `prless --agent close <review-id>`. An earlier invitation no agent claimed does not block a new one.

What the new review takes with it:

- every unresolved comment of the classic review (`open`, `sent` or `answered`), as `open`, so you can send it to the agent;
- the resolved comments those comments reply to, as resolved, so a reply keeps its thread; other resolved comments stay behind;
- your viewed files.

The carried comments are copies with new ids. In the classic review they stay where they are and are marked `sent`, as **Copy as prompt** does. Comments you write in the classic review afterwards stay there: the agent review does not follow it.

Until an agent joins, the review shows **Waiting for an agent to join** with a message to paste to your agent, and copy buttons for the message and for the command alone:

```text
Join my prless review with invitation <review-id>.<code>. Run `prless --agent join --invite <review-id>.<code>` in this repository, or call start_review with invite "<review-id>.<code>" if you have the prless MCP tools.
```

The agent runs `prless --agent join --invite <invitation>` (or calls `start_review({ invite })`) in that checkout. The invitation works once, in the review's checkout only, and only on the prless server of the page, so the agent must run as the same user with the same `PRLESS_DATA_DIR`. The agent's own token is created when it joins and goes only to its private binding file; neither the page nor the invitation ever holds it. From then on the review is an ordinary agent review: the agent's `list`, `open`, `wait`, `submit` and `close` find it, and only you give the verdict. Run twice, the join finds the review it already holds. A used invitation, a wrong one and the invitation of a cancelled review are all refused with `Invalid or used invitation`.

You can send comments before the agent joins: the batch waits for its first wait. **Cancel invitation** closes the review without approving it, with the note `Cancelled before an agent joined.`, and takes you back to the classic review, where you can invite again. The invitation is shown only in the tab that started the review; if that tab is lost, cancel and invite again.

The page starts the review with `POST /api/repos/<repo>/agent-review?mode=&base=&head=` and the agent claims it with `POST /api/agent/reviews/<review-id>/claim`.

### Reviewing a branch or a stack

Each review compares one range of the checkout, its **target**:

| Target | What the diff shows | Where the agent puts its fixes |
|---|---|---|
| `{ mode: "uncommitted" }` (the default) | Uncommitted changes against `HEAD` | In the working tree. Do not commit: a commit leaves the diff. |
| `{ mode: "branch", base }` (`base` given) | The checked-out branch against `base`, working tree included | Commit on the branch under review, or leave them in the working tree. |
| `{ mode: "branch", base, head }` (a stack layer) | The commits of `head` against `base` only | Commit on `head`. Working-tree edits do not show. |

The agent sets the target when it starts the review (`start_review({ base: "main" })` or `prless --agent join . --base main`). Joining an open review with a different target keeps the review's target, and the result says so: ask the reviewer to switch it, or start another review with `new: true` (`--new`). In the page the reviewer changes the target with the compare bar or the stack bar between rounds; while a batch is out, or once the review is closed, those controls are locked. The target is pinned on each batch, so a submit captures the same range the reviewer sent.

When the agent commits in an uncommitted review, its commits drop out of the diff. `submit_replies` (and `prless --agent submit`) still publish the replies, and return a `warning` that says so; tell the user, who can switch the review to compare the branch with its base.

If the base or head branch is deleted or renamed while a review compares it, the diff cannot be read: sending a batch fails in the page and a submit fails with Git's message. Recreate the branch, or close the review and start another.

### Outcomes and round summaries

Each reply can say what the agent did about its thread with an `outcome`:

| `outcome` | Meaning | What you see on the thread |
|---|---|---|
| `fixed` | The agent changed the code | A **Fixed** badge on the reply; the thread reads "fixed" |
| `wont-fix` | The agent left it as it is, and says why | A **Won't fix** badge; the thread reads "won't fix" in the warning style |
| `question` | The agent needs an answer from you | A **Question** badge; the thread reads "needs your reply" and its reply box asks you to answer the question |
| none | A plain answer, as before outcomes existed | The thread reads "answered" |

Every thread the agent answers is `answered`, whatever the outcome; the thread's badge follows the latest answer. Your reply to a thread goes to the agent in the next batch, as any reply does, and its `thread` carries the agent's earlier answers with their outcome (`{ author: "agent", text, outcome }`).

A submission can also carry a `summary` of the round, in Markdown. It is trimmed, a blank one counts as none, and one over 4000 characters is refused (never cut). The page shows a **Rounds** card above the general comments: the latest answered round as "Round N · Agent" with its outcome counts ("2 fixed · 1 won't fix · 1 question") and summary, and earlier rounds collapsed. Summaries, notes and replies are shown as plain Markdown elements, never as HTML.

The old reply shape `{ commentId, text }` still works everywhere; an `outcome` other than the three values is refused.

### Labels and suggested changes

A comment can have a `label`:

| `label` | What the reviewer means |
|---|---|
| `blocking` | Must be fixed before approval |
| `nit` | Optional polish |
| `question` | Wants an answer rather than a change |

A comment that proposes exact code carries a `suggestion`: `{ path, startLine, endLine, original, replacement }`. The lines `startLine` to `endLine` of `path` should become `replacement`, unchanged; an empty `replacement` deletes them. `original` is what those lines held when the comment was written, to find them again when they moved. An agent that disagrees with a suggestion says so in its reply instead of applying something else.

### Notes on the agent's own changes

With **Settings → Ask agents to annotate their changes** on (it is off by default), `start_review` and `join` return `notesWanted: true` for a review without notes. The agent then marks risky or unclear places before you read them, with `add_notes` or `prless --agent note <review-id> --notes <file>`. A note is `{ path, line, endLine?, side?, text }`: its lines must be in the diff, counted in the new file, or in the old one with `side: "old"`. A review holds at most 50. While the setting is off, notes are refused.

You see each note under its line, with **Comment** to answer it and **Dismiss** to put it away. A note whose code changed is no longer shown.

### Checks

A submission can report what the agent ran, as `checks`: `[{ name, status, detail? }]` with the status `passed`, `failed` or `skipped`, at most 20. The Rounds card shows them. They are the agent's word: prless runs nothing itself.

### Closing a review

You close a review from the page with the **Close review** menu in the top bar: pick a verdict, then confirm it with an optional note to the agent (at most 4000 characters):

| Verdict | In the menu | What the agent should do |
|---|---|---|
| `approved` | Approve | Report to the user and stop; do not commit unless the user asks. |
| `approved-commit` | Approve and ask the agent to commit | Commit the reviewed changes, then stop. |
| `dismissed` | Close without approving | Stop; change nothing else unless the user asks. |

A waiting agent then gets `{ kind: "closed", reviewId, closedBy: "reviewer", verdict, note }`. Over MCP the result also has a `hint` saying what to do, and "Their note: see note." when there is a note. A review closed before verdicts existed has `verdict: null`.

The agent can end a review too, with `close_review` or `prless --agent close`, for example when the user asks it to stop. That closure is recorded as `closedBy: "agent"` with `verdict: null`, and the page says "The agent closed this review" with the agent's note. The agent can never give a verdict: the tool and the command have no verdict argument, and the server refuses one. The first close wins: a later close from either side returns the existing closure. Closing is allowed with a batch out; the agent then stops without answering it.

### Opening the browser

`start_review`, `open_review`, `prless --agent join` and `prless --agent open` open the review in your browser (`open` on macOS, `rundll32` on Windows, `xdg-open` elsewhere). They skip it, report the reason and still return or print the URL when:

| Reason | When |
|---|---|
| `disabled` | `openBrowser: false`, `--no-open`, or the environment variable `PRLESS_NO_OPEN=1` |
| `ci` | `CI` is set |
| `ssh` | `SSH_CONNECTION` or `SSH_TTY` is set. The URL points at `127.0.0.1` on the remote machine: forward the port (for example `ssh -L <port>:127.0.0.1:<port>`) to open it locally. |
| `no-display` | Linux without `DISPLAY` or `WAYLAND_DISPLAY` |
| `page-open` | A prless page is open and shows new reviews itself (Settings → Show new agent reviews in this tab). `url` still works. |
| `reviewer-connected` | A reused review whose tab is already connected (`url` is `null`) |

A failed opener (not installed, non-zero exit) gives `{ status: "failed", reason }`. `PRLESS_NO_OPEN=1` also stops the classic `prless` command from opening a browser.

### How long a wait lasts

`wait_for_feedback` returns `pending` after `timeoutSeconds`, at most 3600. The default depends on the client that started `prless mcp`: **1500 seconds for Claude Code**, which allows long tool calls on stdio servers, and **50 seconds for every other client**, so a call fits within shorter tool call limits. prless applies the longer default when the client reports the name `claude-code` as it connects; a client that reports any other name gets 50 seconds and can pass `timeoutSeconds`.

While waiting, prless sends a progress notification every 15 seconds when the client asked for progress on the call, so the client can see the call is alive.

Clients with a short tool call limit can pass a longer `timeoutSeconds` after raising that limit. For Codex, raise `tool_timeout_sec` (60 seconds by default) for the `prless` server in `~/.codex/config.toml`:

```toml
[mcp_servers.prless]
command = "npx"
args = ["-y", "prless", "mcp"]
tool_timeout_sec = 1800
```

---

## Setup by Client

The examples run prless through `npx -y prless mcp`. If prless is installed and on your `PATH`, you can use `prless` with the argument `mcp` instead.

`prless mcp` always starts the MCP server, even in a project that has a folder named `mcp`. To review such a folder, run `prless ./mcp`.

`prless setup` installs the bundled `local-review` skill for Claude Code (and OpenCode, when `~/.config/opencode` exists) and prints the MCP commands below; `prless setup --project` installs the skill into `.claude/skills` of the current directory instead. `prless doctor` checks Node, Git, the data directory, the server, the skill and recent log errors; `prless doctor --fix` removes a stale or corrupt `server.json`.

### Claude Code

Run once in your terminal:

```bash
claude mcp add --scope user prless -- npx -y prless mcp
```

Or add to `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "prless": {
      "command": "npx",
      "args": ["-y", "prless", "mcp"]
    }
  }
}
```

### OpenCode

Add `prless` under `mcp` in `~/.config/opencode/opencode.json` (global) or `opencode.json` (project):

```json
{
  "mcp": {
    "prless": {
      "type": "local",
      "command": ["npx", "-y", "prless", "mcp"],
      "enabled": true
    }
  }
}
```

### Antigravity

Add `prless` to `~/.gemini/antigravity/mcp_config.json`:

```json
{
  "mcpServers": {
    "prless": {
      "command": "npx",
      "args": ["-y", "prless", "mcp"]
    }
  }
}
```

### Cursor / Codex / Other stdio MCP Clients

Configure a local stdio MCP server named `prless` with:

- **Command:** `npx`
- **Args:** `["-y", "prless", "mcp"]`

---

## CLI Protocol (`prless --agent`)

For agents without MCP. Each command prints one JSON result on stdout; the review URL and progress messages go to stderr.

```bash
# 1. Join the open review of this checkout, or start one, open it in the browser,
#    and wait for the first batch
#    stderr: Review <review-id> (new|reused): <url>
#            Opened in your browser.   or   Browser not opened (<reason>). Open the URL above.
#    stdout: {"kind":"batch",...} or {"kind":"closed",...} (see below)
#    (without --wait it prints {"kind":"joined","reviewId":"...","reused":false,"invited":false,"activeBatchId":null,"browser":{"status":"opened"},...}
#    and returns at once)
prless --agent join . --wait

# 2. Wait for a batch, or resume waiting after Ctrl-C (the review stays open)
prless --agent wait <review-id>

# Only when join printed "notesWanted": true, and before waiting: notes on your own changes
#    stdout: {"kind":"noted","reviewId":"...","added":1}
prless --agent note <review-id> --notes notes.json

# 3. Publish fixes and per-thread replies, then wait for the next batch
prless --agent submit <review-id> --batch <batch-id> --replies replies.json --wait

# Or join the review the user started in the page, with the invitation it shows
#    stderr: Joined review <review-id> by invitation. It is open in your browser.
#            (or Review <review-id> (invited): <url> when no page is connected)
#    stdout: {"kind":"joined","reviewId":"...","reused":true,"invited":true,"activeBatchId":null,...}
prless --agent join --invite <invitation>

# 4. Only when the user asks you to stop: end the review from the agent side (never an approval)
#    stderr: Review <review-id> closed.
#    stdout: {"kind":"closed","reviewId":"...","closedBy":"agent","verdict":null,"note":"..."}
prless --agent close <review-id> [--note <text>]
```

`join` options: `--base <branch>` compares the checked-out branch with `<branch>` instead of the uncommitted changes, and `--head <ref>` (with `--base`) compares that branch instead of the checked-out one; stderr then says what the review compares, for example `Comparing feature against main.`. `--new` starts a new review even if the checkout has an open one; `--no-open` prints the URL without opening the browser. `--invite <invitation>` joins the review the reviewer started in the page (see [Inviting an agent from the page](#inviting-an-agent-from-the-page)) and takes no `--new`, `--base` or `--head`. When the review is reused and a reviewer tab is already connected, stderr says `Review <review-id> (reused) is already open in your browser. For a fresh link run: prless --agent open <review-id>`, and no URL is printed.

To find a review again, or get a fresh link after the tab was closed:

```bash
# Open reviews of this checkout, newest first; --all lists every review, closed ones included
#    stdout: {"kind":"reviews","reviews":[{"reviewId":"...","repoPath":"...","closed":false,...}]}
prless --agent list [path] [--all]

# A fresh reviewer link, opened in the browser (--no-open to only print it)
#    stderr: Review <review-id>: <url>
#    stdout: {"kind":"link","reviewId":"...","browser":{"status":"opened"}}
prless --agent open <review-id> [--no-open]
```

A batch result is `{"kind":"batch","reviewId":"...","batchId":"...","revisionId":"...","feedbackPath":"..."}`; read the comments from the JSON file at `feedbackPath`. The CLI wait has no time limit: it returns only on a batch or when the review is closed. A closed result is `{"kind":"closed","reviewId":"...","closedBy":"reviewer","verdict":"approved-commit","note":"Squash before pushing"}`, and stderr says it in words, for example `The reviewer closed the review: Approve and commit. Note: Squash before pushing` or `The agent closed the review.` If another wait on the same review starts, the earlier one prints `{"kind":"superseded","reviewId":"..."}` and exits with status 0: stop that wait.

`--replies` takes a JSON file holding either an array of replies, or an object with the replies, an optional round summary and optional checks:

```json
{
  "replies": [
    { "commentId": "...", "text": "Renamed it.", "outcome": "fixed" },
    { "commentId": "...", "text": "Should this be JSON?", "outcome": "question" }
  ],
  "summary": "Renamed the helper; one question about the format.",
  "checks": [{ "name": "npm test", "status": "passed" }]
}
```

Each reply is `{ "commentId": "...", "text": "...", "outcome"?: "fixed" | "wont-fix" | "question" }`; use `[]` (or `"replies": []`) to publish code changes without replies. Without `--wait`, `submit` prints `{"kind":"submitted","reviewId":"...","batchId":"...","revisionId":"..."}`; with `--wait` it reports the submission on stderr and prints the next batch or closed result on stdout. When the agent's commits are not in the diff (an uncommitted review whose `HEAD` moved), the result carries a `warning` and stderr prints `Warning: <warning>`.

`close` takes an optional `--note` and no verdict. If you had already closed the review, it prints your closure and stderr says `Review <review-id> was already closed by the reviewer (<verdict>).`, or `(no verdict)` for a review closed before verdicts existed.

Run `prless --agent --help`, or `--help` on a subcommand, for the full options.
