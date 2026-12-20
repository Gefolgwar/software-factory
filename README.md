# Software Factory Plugin

Autonomous spec-driven software factory orchestrator for Claude Code inside Herdr. It coordinates preflight verification, two-agent grilling, in-memory Spec-Kit synthesis, GitHub native `blocked_by` sub-issues, OpenProject parent/child work package tracking, isolated Git worktree execution, a 3-stage headless quality loop (code review, architecture deepening, security audit), and feat/fix finalization with zero factory Markdown clutter in target repositories.

## Prerequisites

- **Node.js** >= 20 (`node:test`, zero npm dependencies)
- **Herdr** running (`HERDR_ENV=1`)
- **GitHub CLI** (`gh`) authenticated (`gh auth status`)
- **OpenProject API v3 credentials** in environment variables: `OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`
- Target repository containing `.claude/factory.json` and `docs/contribution.md`

## Usage

Run `/factory [prompt]` for guided execution with a single human approval gate, `/factory --auto [prompt]` for unattended execution, or `/factory --resume #<spec-issue>` to resume idempotently from GitHub and OpenProject state. All CLI primitives are exposed via `factory-cli` (`bin/factory-cli.mjs`) emitting deterministic JSON on stdout.
