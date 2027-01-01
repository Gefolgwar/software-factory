# Software Factory

Autonomous spec-driven software factory orchestrator for multi-harness agent pools inside Herdr. Agents follow the skills in `skills/` and `project-skills/<project>/` using native `git`, `gh` / `gh api`, `herdr`, and OpenProject REST API v3 directly — with no wrapper CLI. The standalone Live Panel (`src/live.mjs`) automatically aggregates state from Herdr, GitHub, and OpenProject.

## Highlights

- **Skills-First Native Orchestration (`skills/` + `project-skills/`)**: Global skills (`skills/`) and per-project skills (`project-skills/<project>/<skill>/SKILL.md`) live inside `software-factory` instead of polluting target repositories.
- **Zero Wrapper CLI**: The orchestrator interacts directly with `herdr`, `git`, `gh` / `gh api`, and OpenProject REST API v3.
- **Senior -> Per-Spec Orchestrators via `/factory`**: `/factory [prompt]` in any pane of any Herdr space makes that pane a Senior coordinator: it analyzes prompt and project, discovers open specs, drafts missing specs, plans dependency waves (parallel vs sequential), agrees the harness/model pool with the user, and opens one dedicated Herdr tab per spec Orchestrator. Multiple Seniors may run concurrently; each Senior owns its own universe (its own spec graph, working root, and isolated `git worktree` `.worktrees/senior-<id>` on branch `senior/<id>` whenever more than one Senior is already working). Parallel specs run in isolated `git worktree` directories (`.worktrees/spec-<N>`), auto-merge into the target branch, and remove the worktree. Every sub-agent runs in its own dedicated Herdr tab (no harness-native subagents, no split panes), immediately closed (`herdr tab close`) upon task completion, and Senior closes the Orchestrator tab upon spec finalization.
- **Single Live Panel**: `npm run live` (or `node src/live.mjs`) serves one zero-dependency dashboard at `http://127.0.0.1:18322` automatically combining Herdr panes/agents, GitHub issues, and OpenProject work packages over SSE.

## Prerequisites

- **Node.js** >= 20 (`node:test`, zero npm dependencies)
- **Herdr** running (`HERDR_ENV=1`)
- **GitHub CLI** (`gh`) authenticated (`gh auth status`)
- **OpenProject API v3 credentials**: `OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`
- Target repository containing:
  - `AGENTS.md` — harness-agnostic Software Factory entry point copied from `deploy/AGENTS.template.md` with the `<path-to-software-factory>` placeholder replaced
  - `factory.json` (legacy fallback: `.claude/factory.json`)
  - `docs/constitution.md`

## Usage

From the target repository root, run `/factory [prompt]` or `Software Factory: [prompt]` — the harness-agnostic fallback for harnesses that reject or transform unknown slash commands. No harness-specific installation or configuration is required; harness settings, providers, models, and API keys stay untouched. The entry point declared in `AGENTS.md` makes `/factory [prompt]` in any pane of any Herdr space become a Senior: analyze the prompt and project, discover open specs, draft missing specs, agree the spec plan, parallel vs sequential dependency waves, and harness/model pool, then open one dedicated Herdr tab per spec with its own Orchestrator. Multiple Seniors may run across Herdr spaces and panes at the same time: each Senior has its own universe, and a subsequent Senior that detects more than one active Senior creates its own isolated git worktree (`.worktrees/senior-<id>` on `senior/<id>`) before doing any work. Run `/factory --resume #<spec-issue>` (or `/factory [prompt]` for an existing spec `#<spec-issue>`) for guided execution with a spec approval & ticket granularity gate (`standard` | `max`), `/factory --auto [prompt]` for unattended execution (skips planned approval gates in both modes), `/factory --resume #<spec-issue>` to resume from GitHub and OpenProject state through to `done`, or `/factory --<stage>` for isolated single-stage execution that stops after the requested stage without advancing. Pre-spec stages accept a prompt (`--explore`, `--grilling`, `--spec`) and spec stages accept `#<spec-issue>` (`--to-tickets`, `--implement`, `--verify`, `--code-review`, `--architecture`, `--security`, `--review`, `--docs`, `--finalize`). See the Live Panel `/docs` command reference for per-flag details and stop-after-stage semantics.

### Live panel

```powershell
npm run live
# or: node src/live.mjs
# http://127.0.0.1:18322
```

Flags: `--port 18322`, `--host 127.0.0.1`, `--state-dir <dir>`, `--interval 1500`, `--no-model-detect`.
