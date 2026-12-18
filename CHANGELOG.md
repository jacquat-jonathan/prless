# Changelog

All notable changes to `prless` will be documented in this file.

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
