---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, and `--resume #<spec-issue>`.
---

# Software Factory (`/factory`)

Orchestrate the end-to-end spec-driven engineering lifecycle inside Herdr using `factory-cli` with **zero factory Markdown or report artifacts inside the target repository**.

## Invocation Modes

- `/factory [prompt]` — Full pipeline from intake through verified implementation, pausing once for human approval before implementation starts.
- `/factory --auto [prompt]` — Same pipeline, bypassing the single human approval gate (`Approve spec & tickets to start implementation?`).
- `/factory --resume #<spec-issue>` (optionally with `--auto`) — Reconstructs state from GitHub Spec/sub-issues, Jira parent/sub-tasks, and current Git branch, resuming from the earliest incomplete phase without duplicating issues.

## Zero Factory Markdown Rule (Hard Invariant)

- **NEVER** create, modify, or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository.
- All ephemeral prompts, JSON plans, and Herdr output fallbacks must reside strictly in the OS temporary directory (`os.tmpdir()`).
- GitHub Issues hold engineering state (Spec, `blocked_by` sub-issues, findings, Fix Reports); Jira holds project tracking and run worklogs.

## Orchestration Workflow

### 1. Preflight Gate (Fail Fast)
Run `factory-cli preflight --cwd <repo>` and inspect JSON on stdout. Halt immediately if any gate fails (`HERDR_ENV=1`, `gh auth status`, Jira project lookup, `.claude/factory.json`, `docs/contribution.md`, clean git tree).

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
Run `factory-cli grill --cwd <repo> --prompt "<prompt>"` (pass `--reuse-idle` and `--workspace <id>` when reusing idle non-focused Claude panes in the current Herdr workspace; otherwise Herdr splits a sibling pane via `--no-focus`).
- If `status === "needs_user_input"`, present the batched `[USER ACTION NEEDED]` items with recommended defaults to the user, collect answers, and continue until `FRONTIER_EMPTY`.

### 4. In-Memory Spec-Kit Synthesis, Consistency Check & Publishing
1. Synthesize `{ spec, tickets }` strictly in memory (or in a temp file under `os.tmpdir()`), grounded in `docs/contribution.md` and `CLAUDE.md` as the Constitution.
2. Validate cross-artifact consistency (Constitution <-> Spec <-> Ticket DAG, acyclic `blockedBy`, story coverage, test criteria, Zero-Repo-MD compliance):
   `factory-cli spec-check --cwd <repo> --plan-file <tmpdir-plan.json>`
3. Publish Spec + native `blocked_by` sub-issues to GitHub and synced Parent + Sub-tasks to Jira:
   `factory-cli publish-plan --cwd <repo> --mode <feat|fix> --plan-file <tmpdir-plan.json>`

### 5. Single Human Approval Gate
- Unless `--auto` was passed, pause and ask the user once:
  **"Approve spec & tickets to start implementation?"**
  Show the created GitHub Spec link, Jira parent key, and ticket DAG summary.
- When approved (or when `--auto` is set), label the Spec issue `approved` and proceed.

### 6. Parallel Frontier Execution
Launch the frontier executor (which reuses idle workspace panes via `/clear` when `--reuse-idle` is enabled or spawns isolated sibling Herdr panes per ticket in temporary Git worktrees):
`factory-cli execute --cwd <repo> --parent <spec-issue> --mode <feat|fix> --slug <slug> [--reuse-idle --workspace <id>]`

For full headless execution in one call when a temp plan file is ready, `factory-cli run` executes Preflight -> Intake/Resume -> Grilling -> Spec-Check -> Publish -> Approval Gate -> Frontier Execution and emits structured JSON on stdout.
