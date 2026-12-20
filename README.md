# Software Factory Plugin

Autonomous spec-driven software factory orchestrator for multi-harness agent pools inside Herdr. It coordinates preflight verification, two-agent grilling, in-memory Spec-Kit synthesis, GitHub native `blocked_by` sub-issues, OpenProject parent/child work package tracking, isolated Git worktree execution, a 3-stage headless quality loop (code review, architecture deepening, security audit), and feat/fix finalization with zero factory Markdown clutter in target repositories.

## Highlights

- **Centralized Skill Store (`skills/` + `project-skills/`)**: Global skills (`skills/`) and per-project skills (`project-skills/<project>/<skill>/SKILL.md`) live inside `software-factory` instead of polluting every harness's global skill folder. The orchestrator indexes skill metadata and passes only relevant `SKILL.md` paths into each worker prompt.
- **Herdr Space Pool (`--pool-only`)**: Works across any already-open idle agent panes (`claude`, `codex`, `gemini`, `opencode`, etc.) in the current Herdr workspace without spawning extra panes or tying you to a single harness.
- **Portable Release & Setup**: Includes `deploy/` templates (OpenProject 15 Docker Compose + repo templates), `scripts/setup.ps1`, and `docs/INSTALL.md`.

## Prerequisites

- **Node.js** >= 20 (`node:test`, zero npm dependencies)
- **Herdr** running (`HERDR_ENV=1`)
- **GitHub CLI** (`gh`) authenticated (`gh auth status`)
- **OpenProject API v3 credentials** in environment variables: `OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`
- Target repository containing `.claude/factory.json` and `docs/constitution.md`

## Usage

See `docs/INSTALL.md` for full setup on a new machine (or run `scripts/setup.ps1`).

Run `/factory [prompt]` for guided execution with a single human approval gate, `/factory --auto [prompt]` for unattended execution, or `/factory --resume #<spec-issue>` to resume idempotently from GitHub and OpenProject state. All CLI primitives are exposed via `factory-cli` (`bin/factory-cli.mjs`) emitting deterministic JSON on stdout (`herdr-pool`, `skills-list`, `preflight`, `grill`, `execute`, `quality-loop`, `finalize`, `run`).
