# Changelog

All notable changes to `prless` will be documented in this file.

## [Unreleased]

### Added
- A second agent join on the same checkout returns its open review (`reused: true`); `--new` (CLI) or `new: true` (MCP) starts another.
- `prless --agent list [path] [--all]` and `prless --agent open <review-id>`, and the MCP tools `list_reviews` and `open_review`, to find a review again and get a fresh reviewer link after the tab was closed.
- Agent joins open the review in the browser; `--no-open`, `openBrowser: false` or `PRLESS_NO_OPEN=1` turn it off, and it is skipped over SSH, in CI and without a display.
- `wait_for_feedback` waits 1500 s by default for Claude Code (50 s for other clients, at most 3600 s) and reports progress while it waits.
- Branch and stack agent reviews: `prless --agent join --base <branch> [--head <ref>]` and `start_review({ base, head })` compare a branch with its base, committed work included; the reviewer can switch the range between rounds.
- Reply outcomes (`fixed`, `wont-fix`, `question`) and a Markdown round summary on agent submissions, shown as badges, "needs your reply" and a Rounds card in the page.
- Closing a review with a verdict (approve, approve and ask the agent to commit, or close without approving) and an optional note, which the waiting agent receives.
- `prless --agent close <review-id> [--note <text>]` and the MCP tool `close_review` end a review from the agent side; they never approve.
- Round changes: the reviewer page can show only what the agent changed during one round (send to answer), read-only, from a picker in the sub-bar, the Rounds card or `d`.
- A notice when the agent answers: in the page, in the tab title while the tab is in the background, and as a desktop notification once allowed; the "Tell me when the agent answers" setting turns the title mark and notification off.
- `GET /api/agent/reviews/<id>/rounds/<batch>` serves a round's changes to the reviewer page.
- Invite an agent into a classic review: **Invite agent** starts an agent review of the same range with the unresolved comments and viewed files; the agent joins with `prless --agent join --invite <invitation>` or `start_review({ invite })`.
- One tab for every repository and agent review: a menu to switch between them, notices for new reviews and answers elsewhere, and unsent text that survives switching. Agents no longer open a tab while a page is open; a setting restores that.
- Suggested changes, which the agent gets as an exact replacement, and the comment labels `blocking`, `nit` and `question`.
- Review by commit: one commit or a range of a branch, with next and previous.
- "Mark as looked at" and "New since" in classic reviews.
- Review history: search, reopen, and export as Markdown or JSON.
- Notes by the agent on its own changes, off by default (`add_notes`, `prless --agent note`).
- Checks the agent ran, shown with its round (`checks` in a submission).
- Ignoring whitespace changes, image comparison, highlighting of comments and strings over several lines, and about twenty more languages.
- Links that open files and lines in your editor.
- `prless clean` lists finished reviews older than 30 days (`--days`); `--yes` deletes them with their snapshots.
- Removing a repository from the list in the page, also one whose folder is gone.
- `POST /api/repos/<repo>/agent-review` and `POST /api/agent/reviews/<id>/claim`.

### Changed
- A second wait on the same review takes over; the earlier one returns `superseded`.
- A reviewer tab without a valid token says how to get a fresh link.
- Closing a review from the page asks for a verdict, picked in the top bar's close menu.
- The top bar shows the agent's state as a dot, uses icons for sending and closing, and says which branch is compared against which.
- Code is 12px by default, from 10 to 15px; a larger size saved earlier becomes 15px.
- Even spacing in the top bar, the sidebar and around the files.
- Batches and answers also record a snapshot of the reviewed code under the data directory (`agent-snapshots/`), written without touching the repository; rounds recorded earlier cannot be shown.
- Stored agent reviews upgrade to format version 3 when they are next saved, and the agent server speaks protocol 4. Run `prless stop` after upgrading so the old agent server is replaced.
- Node 22.22 or later is required.
- The server answers only requests with its private key, which the page gets in its link; stored files are readable by you alone, and pages are served with strict security headers.

### Fixed
- Works from a global install on Windows, and with Git configurations that change how diffs are printed.
- Reviews in Git worktrees refresh, many untracked files load fast, and `prless stop` stops only a prless server.
- A repository reached both through a symlink and by its real path is listed once.
- The path of a changed file whose name holds ` b/` was cut short.
- The top bar no longer overlaps or clips its buttons in a narrow window: **Invite agent** is a bordered button that shrinks to its icon, and **Notify me** moves to Settings below 800 px.
- The agent's state is shown in words beside its dot (connected, not waiting, not joined, the closing verdict), and red is kept for a review that could not be loaded.
- Agent summaries, notes and comments render Markdown headings and quotes, and their long words wrap instead of running off the page; the invitation wraps at spaces.
- A round whose changes cannot be shown says so in words, in the Rounds card and the changes picker, and the locked compare controls say why they are locked.
- The close note has the padding of the other text areas, and a fixed thread's badge is green like its reply's.

## [0.1.0] - 2026-12-18

### Added
- Local PR-style Git diff reviewer for uncommitted changes, branch vs base, and stacked PR layers.
- Inline word-diff merging in Unified view and side-by-side Split view.
- Live AI agent review protocol over both CLI (`prless --agent`) and MCP (`prless mcp`).
- Inline reply boxes on answered threads, collapsible resolved comment bars, and file-tree resolved indicators.
- Keyboard shortcuts (`c`, `a`, `s`, `j`/`k`, `n`/`p`, `v`, `l`, `[`, `⌘K`, `?`) and configurable direct send without confirmation modal.
- Onboarding & diagnostics CLI commands: `prless --version`, `prless doctor [--fix]`, `prless setup [--project]`, `prless status`, `prless stop`, and `prless logs`.
- Bundled `local-review` AI skill (`skills/local-review/SKILL.md`).
- Cross-platform data directory support (macOS, Linux XDG, Windows LocalAppData).
