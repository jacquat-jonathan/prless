# Connecting AI Agents to Reviewer (`review mcp`)

Reviewer supports two ways for an AI coding agent to receive your review comments as a single batch and reply to each thread:

1. **MCP server (`review mcp`)** — recommended for **Claude Code**, **OpenCode**, **Antigravity**, **Cursor**, **Codex**, and any stdio MCP client.
2. **CLI loop (`review --agent`)** — works in any shell or script without MCP.

Comments you write in the browser are saved locally as `open` and are **not** sent to the agent on every save. They are dispatched all at once when you click **Send to agent** and confirm in the batch dialog.

---

## Available MCP Tools

When connected via `review mcp`, the agent gets three tools:

| Tool | Purpose |
|---|---|
| `start_review({ path? })` | Starts a live review on the repo and returns `{ reviewId, url }`. |
| `wait_for_feedback({ reviewId, timeoutSeconds? })` | Waits until you click **Send to agent** (returns the full batched comments inline) or close the review. After `timeoutSeconds` (default 50, so it fits within MCP clients' tool call limits) it returns `{ kind: "pending" }`, and the agent calls it again. |
| `submit_replies({ reviewId, batchId, replies })` | Captures the updated diff and posts per-thread replies inline. |

---

## Setup by Client

Make sure `review` is on your `PATH` (or replace `"review"` with the full path to `bin/review`).

`review mcp` always starts the MCP server, even in a project that has a folder named `mcp`. To review such a folder, run `review ./mcp`.

### Claude Code

Run once in your terminal:

```bash
claude mcp add reviewer -- review mcp
```

Or add to `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "reviewer": {
      "command": "review",
      "args": ["mcp"]
    }
  }
}
```

### OpenCode

Add `reviewer` under `mcp` in `~/.config/opencode/opencode.json` (global) or `opencode.json` (project):

```json
{
  "mcp": {
    "reviewer": {
      "type": "local",
      "command": ["review", "mcp"],
      "enabled": true
    }
  }
}
```

### Antigravity

Add `reviewer` to `~/.gemini/antigravity/mcp_config.json`:

```json
{
  "mcpServers": {
    "reviewer": {
      "command": "review",
      "args": ["mcp"]
    }
  }
}
```

### Cursor / Codex / Other stdio MCP Clients

Configure a local stdio MCP server with:

- **Command:** `review`
- **Args:** `["mcp"]`

---

## CLI Protocol (`review --agent`)

For agents without MCP:

```bash
# 1. Start a review and wait for the first batch
review --agent join . --wait

# 2. Resume waiting after Ctrl-C
review --agent wait <review-id>

# 3. Publish fixes and per-thread replies, then wait for the next batch
review --agent submit <review-id> --batch <batch-id> --replies replies.json --wait
```
