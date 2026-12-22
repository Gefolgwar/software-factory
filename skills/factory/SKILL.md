---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, and `--resume #<spec-issue>`.
---

# Software Factory (`/factory`)

Run the whole spec-driven lifecycle in Herdr through `factory-cli`. The orchestrator (you) answers the Griller and executes `to-spec`/`to-tickets` directly; do not spawn a second grilling agent or a separate spec synthesizer.

```powershell
factory-cli run --cwd <repo> --prompt "<prompt>" [--auto] --pool-only --workspace "$HERDR_WORKSPACE_ID"
factory-cli run --cwd <repo> --resume #<spec-issue> [--auto] --pool-only --workspace "$HERDR_WORKSPACE_ID"
```

- `/factory [prompt]` — starts the pipeline, pauses at the grilling questions, and later at **"Approve spec & tickets to start implementation?"**.
- `/factory --auto [prompt]` — same pipeline, bypassing the approval gate.
- `/factory --resume #<spec-issue>` — resume from existing GitHub/OpenProject state without duplicating issues.

## Hard Invariant — Zero Factory Markdown
Never create or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository. Keep all ephemeral files in `os.tmpdir()` (Windows: `$env:TEMP`). Engineering state lives in GitHub Issues and OpenProject.

## Language Policy
- Converse with the user in the language of their latest message (Ukrainian, English, German, or any other language the user chooses).
- Every artifact published to GitHub or OpenProject must be written exclusively in English: specs, tickets, issue/PR titles and bodies, comments, commit messages, work package text, findings, and summaries. This applies even when the conversation is in another language.

## Orchestration Flow

1. **Start grilling**
   ```powershell
   factory-cli run --cwd <repo> --prompt "<prompt>" [--auto] --pool-only --workspace "$HERDR_WORKSPACE_ID"
   ```
   - `needs_classification` — ask the user to choose `feat` or `fix`, then re-run with `--mode`.
   - `grilling_started` — a single Griller is waiting in the neighboring pane. Continue with step 2.
   - `grilling_failed` — report the error and stop.

2. **Answer the Griller like the user would**
   - Read `grilling.paneId` and `grilling.questions` from the JSON.
   - Answer the current round:
     `factory-cli herdr-prompt --pane <paneId> --prompt "<answers>" --wait --timeout 600000`
   - Read the next round:
     `factory-cli herdr-read --pane <paneId> --lines 400`
   - Decide from the user prompt, `docs/constitution.md`, `CLAUDE.md`, and repository facts. The Griller looks up facts itself; only answer decisions. If a decision is genuinely the user's and cannot be inferred, ask the human once.
   - Repeat until the Griller emits `FRONTIER_EMPTY` and asks the final confirmation ("did I understand you correctly / is everything settled?").

3. **Read the full dialog**
   - Confirm: `Yes, everything is settled. Proceed.`
   - Ask the Griller to write the complete dialog to a temp file (e.g. `$env:TEMP\sf-grill-<slug>.md`) and reply with the path. Read that file.
   - If the file is missing, fall back to `factory-cli herdr-read --pane <paneId> --lines 1000`.
   - Close the pane: `factory-cli herdr-cleanup --pane <paneId>`.

4. **Execute `to-spec` and `to-tickets` yourself**
   - Read `skills/to-spec/SKILL.md` and `skills/to-tickets/SKILL.md`.
   - Synthesize the spec from the full dialog, then decompose it into vertical-slice tickets with `blockedBy` edges.
   - Write `{ spec, tickets }` JSON to a temp file (never the repo).
   - Validate: `factory-cli spec-check --cwd <repo> --plan-file <tmp-plan.json>`.

5. **Publish issues, sub-issues, and OpenProject tasks**
   ```powershell
   factory-cli run --cwd <repo> --mode <feat|fix> --plan-file <tmp-plan.json> [--auto] --pool-only --workspace "$HERDR_WORKSPACE_ID"
   ```
   - This creates the GitHub Spec issue, native sub-issues with `blocked_by` edges, and OpenProject parent/child work packages with `blocked` relations.
   - `awaiting_approval` — ask **"Approve spec & tickets to start implementation?"** unless `--auto`/`--approved`, then re-run:
     `factory-cli run --cwd <repo> --resume #<spec-issue> [--auto] --pool-only --workspace "$HERDR_WORKSPACE_ID"`
   - `needs_plan` on resume — run `to-tickets` on the existing spec, write a temp plan, and re-run with `--plan-file`.
   - `completed` — report the result. `quality_*` — report the findings/escalation.

## Pipeline Phases (handled by `factory-cli run` after the plan exists)
Preflight -> classify -> interactive Griller (`skills/grilling/SKILL.md`) answered by the orchestrator -> orchestrator runs `skills/to-spec` + `skills/to-tickets` -> publish Spec/sub-issues + OpenProject -> approval gate -> frontier execution in idle Herdr panes (`--pool-only`, no spawning; `--reuse-idle` only as explicit fallback) -> 3-stage quality loop (Code Review, Architecture, Security Audit) -> findings via `factory-cli finding-run` (Finding -> Fix -> Report; rework cap 2/stage, 3 total) -> `factory-cli finalize` (feat PR or fix summary).

Individual phases remain available as `factory-cli preflight|grill|spec-check|publish-plan|execute|quality-loop|finding-run|finalize`. Discover panes with `factory-cli herdr-pool` and skills with `factory-cli skills-list --cwd <repo>`.
