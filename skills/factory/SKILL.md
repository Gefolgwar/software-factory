---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, and `--resume #<spec-issue>`.
---

# Software Factory (`/factory`)

Orchestrate the end-to-end spec-driven engineering lifecycle inside Herdr using `factory-cli` with **zero factory Markdown or report artifacts inside the target repository**.

## Invocation Modes

- `/factory [prompt]` — Full pipeline from intake through verified implementation, pausing once for human approval before implementation starts.
- `/factory --auto [prompt]` — Same pipeline, bypassing the single human approval gate (`Approve spec & tickets to start implementation?`).
- `/factory --resume #<spec-issue>` (optionally with `--auto`) — Reconstructs state from GitHub Spec/sub-issues, OpenProject parent/child work packages, and current Git branch, resuming from the earliest incomplete phase without duplicating issues.

## Zero Factory Markdown Rule (Hard Invariant)

- **NEVER** create, modify, or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository.
- All ephemeral prompts, JSON plans, and Herdr output fallbacks must reside strictly in the OS temporary directory (`os.tmpdir()`).
- GitHub Issues hold engineering state (Spec, `blocked_by` sub-issues, findings, Fix Reports); OpenProject holds project tracking, dependency relations, and time entries.

## Orchestration Workflow

### 0. Discover Space Panes & Skill Catalog (No Context Bloat)
Before starting work, inspect the current Herdr space pool and centralized skill store:
- `factory-cli herdr-pool --workspace "$HERDR_WORKSPACE_ID"` — lists available non-focused agent panes (`claude`, `codex`, `gemini`, `opencode`, etc.) in the current Herdr space. The orchestrator stays in its own pane and dispatches work only across existing space panes (`--pool-only --workspace "$HERDR_WORKSPACE_ID"`), waiting when all panes are busy rather than spawning new panes.
- `factory-cli skills-list --cwd <repo>` — returns a compact index of global skills (`skills/`) and project-specific skills (`project-skills/<project>/` and `<repo>/.agents/skills/`). Only pass the relevant `SKILL.md` paths into worker prompts (`execute`, `finding-run`, `quality-loop`, or manual `herdr-prompt`) instead of preloading all skills into every harness.

### 1. Preflight Gate (Fail Fast)
Run `factory-cli preflight --cwd <repo>` and inspect JSON on stdout. Halt immediately if any gate fails (`HERDR_ENV=1`, `gh auth status`, OpenProject project lookup, `.claude/factory.json`, `docs/constitution.md`, clean git tree).

### 2. Intake or Resume Reconstruction
- **If `--resume #<spec-issue>` is present**:
  Run `factory-cli resume-state --cwd <repo> --spec #<spec-issue>`.
  Resume at `resumePhase` without recreating the Spec or existing sub-issues:
  - `awaiting_approval`: ask the single approval gate unless `--auto` is set.
  - `implement`: strip stale `in-progress` labels if needed and launch `factory-cli execute`.
  - `quality_fix` / `quality_or_finalize`: proceed to the quality/finalization stage.
  - `done`: report completion.
- **Otherwise (fresh run)**:
  Run `factory-cli classify --cwd <repo> --prompt "<prompt>"`.
  If `ambiguous: true`, ask the user to choose `feat` or `fix` before continuing; do not guess silently.

### 3. Autonomous Grilling in Herdr
Run `factory-cli grill --cwd <repo> --prompt "<prompt>" --pool-only --workspace "$HERDR_WORKSPACE_ID"` (uses idle non-focused agent panes of any harness in the current Herdr space; pass `--reuse-idle` without `--pool-only` only when fallback pane spawning is explicitly desired).
- If `status === "needs_user_input"`, present the batched `[USER ACTION NEEDED]` items with recommended defaults to the user, collect answers, and continue until `FRONTIER_EMPTY`.

### 4. In-Memory Spec-Kit Synthesis, Consistency Check & Publishing
1. Synthesize `{ spec, tickets }` strictly in memory (or in a temp file under `os.tmpdir()`), grounded in `docs/constitution.md` and `CLAUDE.md` as the Constitution.
2. Validate cross-artifact consistency (Constitution <-> Spec <-> Ticket DAG, acyclic `blockedBy`, story coverage, test criteria, Zero-Repo-MD compliance):
   `factory-cli spec-check --cwd <repo> --plan-file <tmpdir-plan.json>`
3. Publish Spec + native `blocked_by` sub-issues to GitHub and synced Parent + Child work packages (with `blocked` relations) to OpenProject:
   `factory-cli publish-plan --cwd <repo> --mode <feat|fix> --plan-file <tmpdir-plan.json>`

### 5. Single Human Approval Gate
- Unless `--auto` was passed, pause and ask the user once:
  **"Approve spec & tickets to start implementation?"**
  Show the created GitHub Spec link, OpenProject parent key (`OP#<id>`), and ticket DAG summary.
- When approved (or when `--auto` is set), label the Spec issue `approved` and proceed.

### 6. Frontier Execution
Launch the frontier executor across the available panes in the current Herdr space (reusing idle workspace panes of any harness, resetting context, using isolated temporary Git worktrees when `worktree: true` or sequential in-place execution on the target branch when `worktree: false`, and attaching only the relevant `SKILL.md` paths for each ticket):
`factory-cli execute --cwd <repo> --parent <spec-issue> --mode <feat|fix> --slug <slug> --pool-only --workspace "$HERDR_WORKSPACE_ID"`

### 7. 3-Stage Headless Quality Loop
After all implementation tickets close, run the sequential headless quality loop across the available panes in the current Herdr space:
`factory-cli quality-loop --cwd <repo> --parent <spec-issue> --op-parent <OP#ID> --target-branch <branch> --pool-only --workspace "$HERDR_WORKSPACE_ID"`

1. **Stage 1 — Code Review**: Dual-axis Standards (`docs/constitution.md` + Fowler smell baseline) and Spec compliance against the GitHub Spec, emitting structured JSON findings.
2. **Stage 2 — Architecture & Code Quality**: Scoped strictly to touched files/modules using `codebase-design` vocabulary (module, interface, depth, seam, adapter, leverage, locality, deletion test), emitting structured JSON findings without opening a browser or writing HTML files.
3. **Stage 3 — Security Audit**: Diff-scoped vulnerability audit emitting structured JSON findings without writing `CLAUDE-SECURITY-*` directories or auto-patching outside the Finding -> Fix -> Report engine.
4. Any actionable findings feed into `factory-cli finding-run` (`runFindingsEngine`) — tagged `factory:review`, `factory:architecture`, or `factory:security` — and re-verify within the rework cap (`2` per stage, `3` total across the pipeline), escalating unresolved blockers to `ready-for-human` / OpenProject `blocked`.

### 8. Finalization
Once all 3 quality stages pass, finalize delivery:
`factory-cli finalize --cwd <repo> --mode <feat|fix> --parent <spec-issue> --op-parent <OP#ID> --target-branch <branch>`
- `feat`: opens a `/pr`-formatted GitHub PR (`Closes #<spec-issue>`) and moves OpenProject to `inReview`.
- `fix`: posts a Final Factory Summary comment, closes the Spec issue immediately, and moves OpenProject to `done`.

For full headless execution in one call when a temp plan file is ready, `factory-cli run` executes Preflight -> Intake/Resume -> Grilling -> Spec-Check -> Publish -> Approval Gate -> Frontier Execution -> 3-Stage Quality Loop -> Finalization and emits structured JSON on stdout.
