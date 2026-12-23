---
name: local-review
description: Launch, open, or join a local prless review session to review uncommitted or branch changes of a Git repo without a PR. Use when the user asks to review changes locally, start/open prless, or join a local review session.
---

# Local Review with prless

`prless` is a local PR-style review page for Git changes without a PR. It never modifies the reviewed repository; comments and viewed state live in the prless data directory: `$PRLESS_DATA_DIR` when set, otherwise `~/Library/Application Support/prless` on macOS, `%LOCALAPPDATA%\prless` on Windows, and `$XDG_DATA_HOME/prless` (default `~/.local/share/prless`) on Linux and other systems.

## Joining an Agent Review Session (default when user asks to "join" or review interactively)

### Joining a review the user started (an invitation)
If the user gives you an invitation (text with `--invite <review-id>.<code>` or "invitation <review-id>.<code>"), join that review instead of starting one: `start_review({ path: "<repo-path>", invite: "<invitation>" })` or `prless --agent join <repo-path> --invite <invitation>` (without `--wait`, then wait in the background as in Option B). Do not pass `new`, `base` or `head`. Run it in the checkout the user is reviewing. The review already holds the user's comments; they arrive when the user clicks Send to agent (`activeBatchId` set means they already did). An invitation works once: if joining says it is used, call `list_reviews` and resume the open review.

### Option A — MCP tools (preferred when `prless` MCP is configured)
1. Call `start_review({ path: "<repo-path>" })`. It reuses the checkout's open review if there is one (`reused: true`) and opens it in the user's browser. Follow its `next` hint:
   - `browser.status` is `"opened"`: tell the user the review is open in their browser and give the `reviewId`.
   - The browser did not open (`skipped` or `failed`) and `url` is set: **send the `url` and `reviewId` to the user immediately**.
   - `url` is `null`: the review is already open in the user's browser. If they lost the tab, call `open_review({ reviewId })` for a fresh link.
   - `browser.reason` is `"page-open"`: the review announced itself in the prless page the user has open. Say so and give the `reviewId`.
   - `notesWanted` is `true`: first do [Notes on your own changes](#notes-on-your-own-changes).
2. Call `wait_for_feedback({ reviewId })` in a loop:
   - If it returns `{ kind: "pending" }`, call `wait_for_feedback` again.
   - If it returns `{ kind: "batch", batchId, feedback }`, address each comment in `feedback.comments`, then call `submit_replies({ reviewId, batchId, replies, summary })` (see [Replies](#replies-outcomes-and-a-summary)) and resume waiting.
   - If it returns `{ kind: "closed" }`, follow its `hint` (see [When the review closes](#when-the-review-closes)).
   - If it returns `{ kind: "superseded" }`, another wait on this review took over: stop this loop, do not call it again from here.

### Option B — CLI (`prless --agent`)
1. Run `prless --agent join <repo-path>` **without `--wait`** in the foreground. It reuses the checkout's open review if there is one and opens it in the browser; stderr has the review URL (or says the review is already open in the browser) and whether the browser opened; stdout has `{"kind":"joined","reviewId":"...","reused":...,"activeBatchId":...,"browser":{...}}`.
   If it has `"notesWanted": true`, first do [Notes on your own changes](#notes-on-your-own-changes).
2. Start `prless --agent wait <reviewId>` **in the background** (`run_in_background: true`).
3. **Send the review URL and `reviewId` to the user only if the browser did not open.** With the reason `page-open`, the review announced itself in the page the user has open. Otherwise tell them the review is open in their browser.
4. When a batch arrives (`{"kind":"batch",...,"feedbackPath":"..."}`), read `feedbackPath`, address the comments, write a replies file `{"replies":[{"commentId":"...","text":"...","outcome":"fixed"}],"summary":"..."}`, run `prless --agent submit <reviewId> --batch <batchId> --replies <file>`, and resume `prless --agent wait <reviewId>` in the background.
5. If `wait` prints `{"kind":"closed",...}`, see [When the review closes](#when-the-review-closes).
6. If `wait` prints `{"kind":"superseded",...}`, another wait took over: do not restart it.

### Notes on your own changes
Only when `notesWanted` is `true`; the user turned it on. Read your diff as a reviewer would and mark the few places that deserve a closer look: risk, an assumption, a trade-off. Do not describe what the code plainly does.
Call `add_notes({ reviewId, notes })`, or write `notes` to a file and run `prless --agent note <reviewId> --notes <file>`. Each note is `{ path, line, endLine?, side?, text }` on lines the diff shows. Then wait for feedback.

### Reading a batch
- `label: "blocking"` must be fixed, `"nit"` is optional, `"question"` wants an answer rather than a change.
- `suggestion: { path, startLine, endLine, original, replacement }` is an exact change: replace those lines with `replacement`, character for character. Use `original` to find them if they moved. If you disagree, change nothing there and reply why.

### Replies, outcomes and a summary
- Give every reply an `outcome`: `fixed` when you changed the code, `wont-fix` when you leave it as it is (say why), `question` when you need the reviewer's answer before you can act.
- After a `question`, expect the reviewer's answer as a reply in the next batch; its `thread` holds your question.
- Send a one-paragraph Markdown `summary` of the round with each submission: what you changed and what is left. At most 4000 characters.
- If you ran tests, lint or a build, report them truthfully as `checks: [{ name, status, detail? }]` with status `passed`, `failed` or `skipped`. Never list a check you did not run.

### When the review closes
The closed result has `closedBy`, `verdict` and `note`. Read the `note` when there is one, then:
- `verdict: "approved"`: report to the user and stop. Do not commit unless the user asks.
- `verdict: "approved-commit"`: commit the reviewed changes, then report and stop.
- `verdict: "dismissed"`: stop. Change nothing else unless the user asks.
- `closedBy: "agent"`, or no verdict: stop.

Call `close_review({ reviewId, note })` (or `prless --agent close <reviewId> --note "..."`) only when the user asks you to stop reviewing. It never approves the work.

### What to compare, and when to commit
- Reviewing work on a branch: pass the base, `start_review({ path, base: "main" })` or `prless --agent join <repo-path> --base main`. Without a base the review compares uncommitted changes.
- Reviewing one layer of a stack: pass the layer's parent branch as the base and the layer as the head, `start_review({ path, base: "<parent-branch>", head: "<layer-branch>" })` or `prless --agent join <repo-path> --base <parent-branch> --head <layer-branch>`. The head needs a base, and only committed work shows.
- If joining reports that the open review compares something else, tell the user; they can switch it in the page, or you can start another review with `new: true` (`--new`).
- In an uncommitted review, do not commit your fixes. In a branch review, commit them on the branch under review. If the target has a `head` (a stack layer), commit on that branch: working-tree edits do not show.
- If a submit returns a `warning`, tell the user what it says.

### After losing context
Do not start a new review. Call `list_reviews({ path: "<repo-path>" })` (or run `prless --agent list <repo-path>`) to find the open review, then resume waiting on its `reviewId`. If the user lost the browser tab, call `open_review({ reviewId })` (or run `prless --agent open <reviewId>`) for a fresh link.

## Launching Classic Mode (when user only asks to open/start prless)

Run in the background (`run_in_background: true`):

```sh
prless <repo-path>
```

Share the printed URL with the user.
