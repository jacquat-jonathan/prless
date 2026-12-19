# Changelog

All notable changes to `prless` will be documented in this file.

## [Unreleased]

### Added
- A second agent join on the same checkout returns its open review (`reused: true`); `--new` (CLI) or `new: true` (MCP) starts another.
- `prless --agent list [path] [--all]` and `prless --agent open <review-id>`, and the MCP tools `list_reviews` and `open_review`, to find a review again and get a fresh reviewer link after the tab was closed.
- Agent joins open the review in the browser; `--no-open`, `openBrowser: false` or `PRLESS_NO_OPEN=1` turn it off, and it is skipped over SSH, in CI and without a display.
- `wait_for_feedback` waits 1500 s by default for Claude Code (50 s for other clients, at most 3600 s) and reports progress while it waits.

### Changed
- A second wait on the same review takes over; the earlier one returns `superseded`.
- A reviewer tab without a valid token says how to get a fresh link.
- Stored agent reviews upgrade to format version 2 when they are next saved, and the agent server speaks protocol 2. Run `prless stop` after upgrading so the old agent server is replaced.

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
