# Software Factory Plugin

Autonomous spec-driven software factory orchestrator for multi-harness agent pools inside Herdr. It coordinates preflight verification, orchestrator-led interactive grilling, in-memory Spec-Kit synthesis, GitHub native `blocked_by` sub-issues, OpenProject parent/child work package tracking, isolated Git worktree execution, a 3-stage headless quality loop (code review, architecture deepening, security audit), and feat/fix finalization with zero factory Markdown clutter in target repositories.

## Highlights

- **Centralized Skill Store (`skills/` + `project-skills/`)**: Global skills (`skills/`) and per-project skills (`project-skills/<project>/<skill>/SKILL.md`) live inside `software-factory` instead of polluting every harness's global skill folder. The orchestrator indexes skill metadata and passes only relevant `SKILL.md` paths into each worker prompt.
- **Herdr Space Pool (`--pool-only`)**: Works across any already-open idle agent panes (`claude`, `codex`, `gemini`, `opencode`, etc.) in the current Herdr workspace without spawning extra panes or tying you to a single harness.
- **Single Live Panel**: `factory-cli live` serves one zero-dependency dashboard for every OpenProject project, combining GitHub Issues (`stage:*` labels and issue metadata), Herdr panes/agents, current task and stage across the 9-stage pipeline, harness, model, and agent state (working, waiting for agent, waiting for human, done) over SSE. `scripts/setup.ps1` also adds a `Factory Live` link to the OpenProject user profile.
- **Portable Release & Setup**: Includes `deploy/` templates (OpenProject 15 Docker Compose + repo templates), `scripts/setup.ps1`, and `docs/INSTALL.md`.

## Prerequisites

- **Node.js** >= 20 (`node:test`, zero npm dependencies)
- **Herdr** running (`HERDR_ENV=1`)
- **GitHub CLI** (`gh`) authenticated (`gh auth status`)
- **OpenProject API v3 credentials** in environment variables: `OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`
- Target repository containing `.claude/factory.json` and `docs/constitution.md`

## Usage

See `docs/INSTALL.md` for full setup on a new machine (or run `scripts/setup.ps1`).

Run `/factory [prompt]` for guided execution with a single human approval gate, `/factory --auto [prompt]` for unattended execution, or `/factory --resume #<spec-issue>` to resume idempotently from GitHub and OpenProject state. The LLM orchestrator coordinates neighboring agent panes directly through native `herdr` (via `skills/herdr/SKILL.md`), while `factory-cli` (`bin/factory-cli.mjs`) handles deterministic utilities (`preflight`, `classify`, `spec-check`, `publish-plan`, `resume-state`, `github`, `openproject`, `worktree-*`, `finalize`, `skills-list`, `live`).

### Live panel

Start the single live panel for every OpenProject project:

```powershell
factory-cli live
# http://127.0.0.1:18322
```

Useful flags: `--port 18322`, `--host 127.0.0.1`, `--interval 1500` (refresh ms), and `--no-model-detect`. The panel derives pipeline state, stage progression, and orchestrator/pane assignments directly from GitHub Issues (`stage:*` labels and issue metadata), `herdr api snapshot`, and the OpenProject API, with zero local state files. Model names are detected best-effort from agent pane buffers and Claude session files.

`scripts/setup.ps1` runs `scripts/provision-live-link.ps1`, which places a `Factory Live` link on the OpenProject user profile (the `gefolgwar` login by default) and removes old project-overview widgets. Re-run that script at any time to refresh the link (for example after changing the port).

