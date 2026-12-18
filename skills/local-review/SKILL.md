---
name: local-review
description: Launch, open, or join a local prless review session to review uncommitted or branch changes of a Git repo without a PR. Use when the user asks to review changes locally, start/open prless, or join a local review session.
---

# Local Review with prless

`prless` is a local PR-style review page for Git changes without a PR. It never modifies the reviewed repository; comments and viewed state live in the prless data directory: `$PRLESS_DATA_DIR` when set, otherwise `~/Library/Application Support/prless` on macOS, `%LOCALAPPDATA%\prless` on Windows, and `$XDG_DATA_HOME/prless` (default `~/.local/share/prless`) on Linux and other systems.

## Joining an Agent Review Session (default when user asks to "join" or review interactively)

### Option A — MCP tools (preferred when `prless` MCP is configured)
1. Call `start_review({ path: "<repo-path>" })` to get `reviewId` and the browser `url`.
2. **Send the `url` and `reviewId` to the user immediately** so they can open the session.
3. Call `wait_for_feedback({ reviewId })` in a loop:
   - If it returns `{ kind: "pending" }`, call `wait_for_feedback` again.
   - If it returns `{ kind: "batch", batchId, feedback }`, address each comment in `feedback.comments`, then call `submit_replies({ reviewId, batchId, replies })` and resume waiting.
   - If it returns `{ kind: "closed" }`, stop.

### Option B — CLI (`prless --agent`)
1. Run `prless --agent join <repo-path>` **without `--wait`** in the foreground so it immediately prints the review URL (stderr) and `{"kind":"joined","reviewId":"..."}` (stdout).
2. Start `prless --agent wait <reviewId>` **in the background** (`run_in_background: true`).
3. **Send the review URL and `reviewId` to the user immediately.**
4. When a batch arrives (`{"kind":"batch",...,"feedbackPath":"..."}`), read `feedbackPath`, address the comments, write a JSON array of `{"commentId":"...","text":"..."}` replies, run `prless --agent submit <reviewId> --batch <batchId> --replies <file>`, and resume `prless --agent wait <reviewId>` in the background.

## Launching Classic Mode (when user only asks to open/start prless)

Run in the background (`run_in_background: true`):

```sh
prless <repo-path>
```

Share the printed URL with the user.
