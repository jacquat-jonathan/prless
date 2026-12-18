# Reviewer: a PR-style diff review page without PRs

Status: approved by the developer on 2026-12-03, including the comment lifecycle (confirmed the same day). Date: 2026-12-03.

## Intent and why

The mobile teams (`migrosapp`, `foodonline-app`) do not use pull requests. More and more of their code is written by AI, so the developer needs a good place to review what the AI changed before committing. Today they use Fork (text too small) and Android Studio (too compact, not beautiful enough).

Reviewer is a local web page that shows a git diff the way a PR review page does, lets the developer comment on lines, and turns those comments into a prompt to hand back to the AI. The developer commits and pushes by hand when satisfied.

## Goals

- Show a git diff of a local repo in a large, spacious, beautiful page, in the browser.
- Two comparison modes, switchable in the page:
  1. Uncommitted work against `HEAD` (working tree plus staged changes).
  2. Current branch against a chosen base branch (for example `develop`).
- Untracked (new) files appear as fully added files.
- Unified and Split layouts with a toggle. Unified is the default. Both use the full browser width.
- Sidebar file list showing, per file: name, added/removed counts, comment count, and a "viewed" tick.
- Comment on a single line or a range of lines. Edit and delete comments.
- "Copy as prompt" button: copies all comments, each with file path, line(s), and the surrounding code, as text the developer pastes into Claude Code (or any AI tool).
- Light and dark theme.
- Syntax highlighting for Kotlin and Swift at minimum, plus Gradle (Kotlin DSL), XML, JSON, YAML, Markdown.
- Works for both `migrosapp` and `foodonline-app` (Kotlin Multiplatform, Android and iOS in one repo). A repo is chosen by path.
- Comments survive a page reload.

## Non-goals

- Committing, pushing, staging, or otherwise changing the reviewed repo. The page is read-only on the repo.
- GitHub or any remote integration. No PR creation.
- Multi-user review, accounts, or sharing. One developer, one machine.
- Running tests, builds, or linters.

## Anti-goals

- Anything written into `migrosapp` or `foodonline-app` (no config files, no review files, no `.gitignore` edits). The tool lives and stores its data elsewhere.
- Feeling as small or compact as Fork or Android Studio. Large text and generous spacing matter more than information density.
- A page that needs a manual step to see fresh changes after the AI edits code.

## Constraints

- Lives in its own folder, `~/Developer/reviewer`, outside the app repos.
- Runs locally. Source code never leaves the machine.
- Git is the source of diffs, read through the local `git` command.
- Developer machine is macOS.

## Approaches considered

1. **Local app started by a command (chosen).** A command such as `review <repo-path>` starts a small local server, reads diffs from git, and opens the page. Allows live refresh, a repo and base picker, saved comments, and later live pickup by the AI.
2. Static HTML file generated per run. Simple, but switching base or refreshing means re-running, and it cannot grow into live pickup. Rejected.
3. Hosted page where the developer pastes a diff. Extra manual step every time and puts company code on a hosted page. Rejected.

Hand-back options considered: copy as prompt (chosen for v1), write a review file into the repo (rejected: pollutes repos), local server with live pickup by the AI (wanted later; see Future).

## Decisions made by the developer

- Hand comments back by "Copy as prompt" for v1. Live pickup by the AI is a possible later improvement.
- Compare modes: picker for both (uncommitted against `HEAD`, branch against base).
- Layout: Unified and Split with a toggle.
- File list sidebar, with comment counts and viewed ticks.
- Light and dark theme.
- Untracked files shown as added files.
- Tool lives in `~/Developer/reviewer`.
- Approach 1: local app started by a command.

## Calls made by the designer (not yet confirmed by the developer)

- Unified is the default layout. Full browser width in both layouts.
- Comments are stored in the tool's own data folder (not in any repo), keyed by repo path and compare target, and survive reloads.
- Fresh changes appear automatically: the server watches the repo (file watcher) and pushes updates to the page, so the page updates as the AI edits. A manual refresh button also exists as a fallback.
- Mode 1 target is a constant ("uncommitted"), so its comments survive commits of other work. Mode 2 is `base...HEAD` plus any uncommitted work on top (the whole branch as it stands now). The base can be any local or remote branch; default `develop` if it exists.
- Comments and "viewed" ticks are stored under `~/Library/Application Support/reviewer`, keyed by repo path and mode (plus branch and base for mode 2). A "viewed" tick resets when that file's diff changes.
- Comments anchor to line content, not just line number, so they follow code that moves. Overall (non-line) comments and file-level comments are supported.
- The copied prompt states the repo, mode and base, and for each comment gives file, line range, the code at that moment, and the comment text. It has no size cap in v1.
- One server process can serve several repos; the repo is chosen by path on the command line or switched in the page, and the port is picked automatically.
- Large diffs: files render collapsed when big or generated (for example Xcode project files, lockfiles), with lazy rendering for the rest. No hard size target in v1.
- **Confirmed by the developer (2026-12-03, "go with your proposal"):** what happens to comments after the AI changes the code: "Copy as prompt" marks the copied comments as "sent" (greyed, excluded from the next copy); a comment whose code changed gets an "outdated" badge and stays; one click resolves a comment (hidden by default, can be shown); a "sent" comment can be reopened so it goes into the next copy. The alternative the developer may prefer is simpler: "Copy" clears all comments.
- Round-by-round view (show only what changed since the last round of AI fixes) is a stretch goal, not v1.
- Stack: Node and TypeScript for the server, a lightweight web frontend, and an off-the-shelf diff and syntax highlighting library where it saves time. The builder may choose differently with a reason.

## Left to the builder

- Exact stack, project structure, and how the command is installed (for example a script on the developer's PATH).
- Visual design details: colors, fonts, spacing scale, exact theme palettes, within "large, airy, beautiful, light and dark".
- Exact format of the copied prompt (it must include file, line range, code context and the comment text, and read clearly to an AI).
- How to handle very large diffs, binary files, renames, and deleted files sensibly.
- How the developer selects a repo and base branch (arguments, in-page picker, or both).

## Future (not v1)

- Live pickup: the AI reads comments directly from the running tool instead of a paste.
- Round-by-round diff view.
