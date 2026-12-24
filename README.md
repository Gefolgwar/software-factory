# Software Factory Plugin

Autonomous spec-driven software factory orchestrator for multi-harness agent pools inside Herdr. Agents follow the skills in `skills/` and `project-skills/<project>/` using native `git`, `gh`, and `herdr`, while the minimal `factory-cli` handles GitHub native sub-issues/blockers, OpenProject API v3 sync, and the Live Panel.

## Highlights

- **Skills-First Orchestration (`skills/` + `project-skills/`)**: Global skills (`skills/`) and per-project skills (`project-skills/<project>/<skill>/SKILL.md`) live inside `software-factory` instead of polluting target repositories.
- **Minimal `factory-cli`**: Only three command groups — `github` (native sub-issues, `blocked_by`, `frontier`, `tree`), `openproject` (work packages, transitions, relations, worklogs), and `live` (dashboard).
- **Herdr Space Pool**: Coordinates already-open agent panes (`claude`, `codex`, `gemini`, `opencode`, etc.) directly via `herdr` without worktrees or extra harness wrappers.
- **Single Live Panel**: `factory-cli live` serves one zero-dependency dashboard at `http://127.0.0.1:18322` combining Herdr panes/agents, GitHub issues, and OpenProject work packages over SSE.

## Prerequisites

- **Node.js** >= 20 (`node:test`, zero npm dependencies)
- **Herdr** running (`HERDR_ENV=1`)
- **GitHub CLI** (`gh`) authenticated (`gh auth status`)
- **OpenProject API v3 credentials**: `OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`
- Target repository containing `.claude/factory.json` and `docs/constitution.md`

## Usage

Run `/factory [prompt]` for guided execution with a single human approval gate, `/factory --auto [prompt]` for unattended execution, or `/factory --resume #<spec-issue>` to resume from GitHub and OpenProject state.

### Live panel

```powershell
factory-cli live
# http://127.0.0.1:18322
```

Flags: `--port 18322`, `--host 127.0.0.1`, `--state-dir <dir>`, `--interval 1500`, `--no-model-detect`.
