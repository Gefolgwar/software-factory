# Software Factory Plugin

Sequential, GitHub-first software factory orchestrator for multi-harness agent pools inside Herdr. It follows the Matt Pocock Software Factory model combined with OpenSpec artifacts and drives every stage automatically through native `gh`, `git`, `herdr`, `graphify`, and a thin `factory-cli op` OpenProject client, with zero factory Markdown clutter in target repositories.

**GitHub Issues are the single source of truth** for pipeline state, resume, conflict detection, and Live View. No local run state files are kept.

## Pipeline

Every run follows one explicit sequential chain:

`stage:explore -> stage:grilling -> stage:spec -> stage:decompose -> stage:implement -> stage:verify -> stage:review -> stage:docs -> stage:finalize (+ graphify . update) -> stage:done`

Each stage transition removes the previous `stage:*` label, adds exactly the next one, refreshes the issue metadata block (`Mode`, `OpenProject`, `Branch`, `Owner/Pane`, `Rework passes`), and appends a concise English stage comment. `stage:grilling` delegates to a dedicated Griller agent in a neighboring Herdr pane, `stage:review` runs bounded Code Review, Architecture, and Security Audit loops, and `stage:finalize` always runs `graphify . update` and closes all linked GitHub and OpenProject tickets before reaching `stage:done`.

## Entry Modes

- `/factory [task]` — start from a free-form task, classify `feat`/`fix`, create the tracking issue, and run the full lifecycle with one approval gate after ticket decomposition.
- `/factory #N [notes]` — attach to an existing GitHub issue, honor optional notes, and resume from its current stage or explore it.
- `/factory OP#N [notes]` — start from an existing OpenProject work package, find or create the linked GitHub issue, and mirror both trackers.
- `/factory --resume [target]` — resume a run from GitHub state; `[target]` accepts `#N` or `OP#N`, and omitting it auto-detects the active `stage:*` issue in the current repository.
- `--auto` — combine with any mode to skip the approval gate after decomposition and run unattended.

Before claiming or resuming an issue, the orchestrator checks `Owner/Pane` liveness via `herdr api snapshot` and GitHub/OpenProject assignees and searches for duplicates. It automatically claims issues with a dead or idle owner and no competing human assignee; when another live working agent, another human assignee, or a duplicate is detected, it pauses and asks the user whether to take over, wait, or cancel.

## Highlights

- **Centralized Skill Store (`skills/` + `project-skills/`)**: Global skills (`skills/`) and per-project skills (`project-skills/<project>/<skill>/SKILL.md`) live inside `software-factory`. The orchestrator passes only relevant `SKILL.md` paths into each worker prompt.
- **Herdr Space Pool**: Works across any already-open idle agent panes (`claude`, `codex`, `gemini`, `opencode`, etc.) in the current Herdr workspace without tying you to a single harness. Workers execute in isolated Git worktrees and merge back after verification.
- **Minimal CLI Surface**: `factory-cli` provides only `factory-cli live` (`dashboard`) for the observability panel and `factory-cli op` (`openproject`) for OpenProject API v3 operations; orchestration logic lives in the skills and native CLIs.
- **Single Live Panel**: `factory-cli live` serves one zero-dependency dashboard for every OpenProject project, deriving stage across the 9-stage pipeline, owner, harness, model, and agent state directly from GitHub `stage:*` labels and issue metadata, OpenProject, and `herdr api snapshot` over SSE with zero local state files. `scripts/setup.ps1` also adds a `Factory Live` link to the OpenProject user profile.
- **Portable Release & Setup**: Includes `deploy/` templates (OpenProject 15 Docker Compose + repo templates), `scripts/setup.ps1`, and `docs/INSTALL.md`.

## Prerequisites

- **Node.js** >= 20 (`node:test`, zero npm dependencies)
- **Herdr** running (`HERDR_ENV=1`)
- **GitHub CLI** (`gh`) authenticated (`gh auth status`)
- **OpenProject API v3 credentials** in environment variables: `OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN` (for `factory-cli op`)
- Target repository containing `.claude/factory.json` and `docs/constitution.md`

## Usage

See `docs/INSTALL.md` for full setup on a new machine (or run `scripts/setup.ps1`).

Start the orchestrator with `/factory [task]`, `/factory #N [notes]`, `/factory OP#N [notes]`, or `/factory --resume [target]`; add `--auto` to skip the approval gate. The orchestrator coordinates neighboring panes through native `gh`, `git`, `herdr`, and `graphify` plus `factory-cli op`, and keeps all run state in GitHub issues.

### Live panel

Start the single live panel for every OpenProject project:

```powershell
factory-cli live
# http://127.0.0.1:18322
```

Useful flags: `--port 18322`, `--host 127.0.0.1`, `--interval 1500` (refresh ms), and `--no-model-detect`. The panel derives pipeline state, stage progression, and orchestrator/pane assignments directly from GitHub Issues (`stage:*` labels and issue metadata), `herdr api snapshot`, and the OpenProject API, with zero local state files. Model names are detected best-effort from agent pane buffers and Claude session files.

`scripts/setup.ps1` runs `scripts/provision-live-link.ps1`, which places a `Factory Live` link on the OpenProject user profile (the `gefolgwar` login by default) and removes old project-overview widgets. Re-run that script at any time to refresh the link (for example after changing the port).
