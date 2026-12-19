# Connecting AI Agents to prless (`prless mcp`)

prless supports two ways for an AI coding agent to receive your review comments as a single batch and reply to each thread:

1. **MCP server (`prless mcp`)**: recommended for **Claude Code**, **OpenCode**, **Antigravity**, **Cursor**, **Codex**, and any stdio MCP client.
2. **CLI loop (`prless --agent`)**: works in any shell or script without MCP.

Both start a dedicated agent review of the checkout in the local prless server (started on demand) and give you its URL to open in the browser.

Comments you write in the browser are saved locally as `open` and are **not** sent to the agent on every save. They are sent all at once when you click **Send to agent** (or press `s`); unless you turned the confirmation off in the settings, a dialog lets you pick which open comments go in the batch.

---

## Available MCP Tools

When connected via `prless mcp`, the agent gets three tools. Each returns its result as JSON text.

| Tool | Purpose |
|---|---|
| `start_review({ path? })` | Starts a live review of the Git repository at `path` (default `"."`) and returns `{ reviewId, url }`. |
| `wait_for_feedback({ reviewId, timeoutSeconds? })` | Waits until you click **Send to agent** or close the review. Returns `{ kind: "batch", reviewId, batchId, revisionId, feedback }`, where `feedback` is the batch with its `comments` inline, or `{ kind: "closed", reviewId }`. After `timeoutSeconds` (default 50, at most 600, so a call fits within MCP clients' tool call limits) it returns `{ kind: "pending", reviewId, hint }`, and the agent calls it again. |
| `submit_replies({ reviewId, batchId, replies })` | Captures the updated checkout and publishes the replies, an array of `{ commentId, text }` (may be empty to publish code changes only). Returns `{ kind: "submitted", reviewId, batchId, revisionId }`. |

The agent token that authorizes these calls stays in a private file in the prless data directory; the tools never return it to the model.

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
# 1. Start a review and wait for the first batch
#    stderr: Review <review-id>: <url>
#    stdout: {"kind":"batch",...} or {"kind":"closed",...}
#    (without --wait it prints {"kind":"joined","reviewId":"..."} and returns at once)
prless --agent join . --wait

# 2. Wait for a batch, or resume waiting after Ctrl-C (the review stays open)
prless --agent wait <review-id>

# 3. Publish fixes and per-thread replies, then wait for the next batch
prless --agent submit <review-id> --batch <batch-id> --replies replies.json --wait
```

A batch result is `{"kind":"batch","reviewId":"...","batchId":"...","revisionId":"...","feedbackPath":"..."}`; read the comments from the JSON file at `feedbackPath`. The CLI wait has no time limit: it returns only on a batch or when you close the review.

`--replies` takes a file holding a JSON array of `{ "commentId": "...", "text": "..." }`; use `[]` to publish code changes without replies. Without `--wait`, `submit` prints `{"kind":"submitted","reviewId":"...","batchId":"...","revisionId":"..."}`; with `--wait` it reports the submission on stderr and prints the next batch or closed result on stdout.

Run `prless --agent --help`, or `--help` on a subcommand, for the full options.
