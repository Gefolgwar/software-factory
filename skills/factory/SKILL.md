---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, and `--resume #<spec-issue>`.
---

# Software Factory (`/factory`)

You are the **team lead (orchestrator)** running inside Herdr. You coordinate neighboring agent panes directly through the native `herdr` CLI (follow `skills/herdr/SKILL.md`), and use `factory-cli` only for deterministic mechanics (preflight, tracker sync, verified worktree merges, finalize).

- `/factory [prompt]` — full lifecycle, pausing at grilling questions (if human input is truly needed) and at **"Approve spec & tickets to start implementation?"**.
- `/factory --auto [prompt]` — same lifecycle, skipping the approval gate.
- `/factory --resume #<spec-issue>` — inspect state via `factory-cli resume-state --cwd <repo> --spec #<spec-issue>` and continue from the current phase without duplicating issues.

## Core Principles — Human-Like Team Communication

- **Short, clear tasks (3–6 sentences):** Never paste full specs, `docs/constitution.md`, `CLAUDE.md`, or git diffs into worker prompts. Every worker has `gh`, `git`, and the repo. Give them the issue number (`gh issue view #N`), diff range (`git diff <range>`), worktree path, and relevant skill paths if needed.
- **Natural replies:** Workers answer in concise plain text (5–15 lines), like a teammate in chat — never demand raw JSON, rigid markers, or temporary output files (`sf-output-*.md`). If a reply is unclear or truncated, simply ask a follow-up question in that pane.
- **Use existing panes first:** Discover idle/done panes in the current workspace via `herdr pane list --workspace "$HERDR_WORKSPACE_ID"` (never touch your own `$HERDR_PANE_ID` or focused user panes). Reset a reused pane with `/clear` (claude/gemini) or `/new` (codex/opencode) before assigning a fresh task. Only split a new pane if the user allows spawning and no idle pane is available.
- **Worktree scope:** Tell workers to edit files and run commands inside their assigned worktree (reading global `SKILL.md` files or docs outside the worktree is fine).
- **Zero Factory Markdown:** Never create or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository. Keep any temporary files (like a plan JSON) in `os.tmpdir()` (Windows: `$env:TEMP`).
- **Language Policy:** Converse with the user in the language of their latest message. All published GitHub/OpenProject artifacts (specs, tickets, comments, commits, PRs, findings) must be in English.

## Orchestration Flow

### 1. Preflight & Mode
```powershell
factory-cli preflight --cwd <repo>
```
If resuming (`--resume #<n>`), run `factory-cli resume-state --cwd <repo> --spec #<n>` and jump to the matching step below.
Otherwise, classify intent with `factory-cli classify --cwd <repo> --prompt "<prompt>"` (ask the user to pick `feat` or `fix` if ambiguous).

### 2. Grilling (in a neighboring pane)
Pick a free pane in `$HERDR_WORKSPACE_ID`, clear it, and give it a brief task:
> You are the Griller (see `skills/grilling/SKILL.md`). Inspect `<repo>` and `docs/constitution.md`, then ask me the frontier design questions for: "<prompt>". Do not edit files.

- Wait and read with `herdr agent prompt <pane> ... --wait` and `herdr agent read <pane> --source recent-unwrapped --lines 120`.
- Answer decisions using the user prompt, `docs/constitution.md`, and repo context. Ask the human only for genuine product decisions.
- Continue until the Griller presents its synthesis and you confirm it.

### 3. Spec, Tickets & Publish (done by you)
- Follow `skills/to-spec/SKILL.md` and `skills/to-tickets/SKILL.md` to synthesize the spec and vertical-slice tickets with `blockedBy` edges.
- Write `{ spec, tickets }` to a temp file in `$env:TEMP` (never the repo) and validate:
  ```powershell
  factory-cli spec-check --cwd <repo> --plan-file <tmp-plan.json>
  factory-cli publish-plan --cwd <repo> --mode <feat|fix> --plan-file <tmp-plan.json>
  ```
- Unless `--auto`, ask **"Approve spec & tickets to start implementation?"** and wait for confirmation, then add the `approved` label (`factory-cli github add-labels --issue <spec> --labels approved`).

### 4. Execution (parallel across free panes)
Resolve the target branch once:
```powershell
factory-cli worktree-branch --cwd <repo> --mode <feat|fix> --slug <slug>
```
Loop until `factory-cli github frontier --parent <spec> --exclude-labels in-progress,ready-for-human` is empty:
1. For each ready ticket (up to available idle panes):
   - Mark in-progress in GitHub (`factory-cli github add-labels --issue <N> --labels in-progress`) and OpenProject (`factory-cli openproject transition --key <OP#k> --status inProgress`).
   - Create an isolated worktree: `factory-cli worktree-create --cwd <repo> --target-branch <branch> --issue <N>`.
   - Clear a free pane and send a short human task (without `--wait` when delegating in parallel):
     > Implement ticket `#<N>` (`gh issue view <N>`, parent spec `#<spec>`). Edit files and run commands only inside `<worktreePath>`. Follow `docs/constitution.md` and TDD (`skills/tdd/SKILL.md`). Before finishing, merge `<targetBranch>` into your branch, run the repo's test and lint checks, and reply with a short summary (5–15 lines) of what you changed and verified.
2. Monitor panes via `herdr agent list` / `herdr agent wait <pane>` and read replies via `herdr agent read <pane> --source recent-unwrapped --lines 120`.
   - If a worker asks a question, answer it directly in that pane (no `/clear`).
   - If a worker stalls without changes, nudge it directly in the same pane.
3. Verify and merge back:
   ```powershell
   factory-cli worktree-merge --cwd <repo> --target-branch <branch> --worktree <worktreePath> --branch <wtBranch> --title "<title>" --issue <N> --op-key <OP#k> --verify
   factory-cli worktree-cleanup --cwd <repo> --worktree <worktreePath> --branch <wtBranch>
   ```
   If merge or verification fails, ask the worker to fix it or escalate (`ready-for-human` + OpenProject `blocked`).
4. Close the ticket in GitHub (`factory-cli github close --issue <N> --comment "..."`) and OpenProject (`worklog` + `transition --status done`).

### 5. Quality Loop (Code Review -> Architecture -> Security Audit)
Run three read-only review stages in order: **Code Review** (`skills/code-review/SKILL.md`), **Architecture** (`skills/architecture/SKILL.md`), and **Security Audit** (`skills/security/SKILL.md`).

- **Exact scope:** Compute the exact commit range for this spec's work (e.g. `base..targetBranch` for `feat`, or the commits belonging to this spec/tickets for `fix` — never dump unrelated branch history).
- Clear a free pane and ask the reviewer in plain language:
  > Do a read-only <stage> review of `<diffRange>` for spec `#<spec>` (`gh issue view <spec>`). Follow `docs/constitution.md` and `skills/<stage-skill>/SKILL.md`. Do not edit files. Reply concisely with real, actionable findings (file, severity, issue) or confirm it is clean.
- **Filter with judgment:** Read the reviewer's reply. Discard noise, duplicates, or anything outside this spec's scope.
- **If real findings remain (cap: 2 passes per stage, 3 passes total):**
  - Create finding sub-issues (`factory-cli github create-subissue --parent <spec> --labels factory:<stage>,ready-for-agent ...`) and OpenProject subtasks.
  - Delegate each finding to a worker in an isolated worktree, verify & merge with `factory-cli worktree-merge --verify`, post a concise **Fix Report** comment (Root Cause, Changes Made, Commit SHA, Verification), and close the finding.
  - Re-run the stage. If the rework cap is exceeded, label `ready-for-human`, mark OpenProject `blocked`, and stop to report to the user.

### 6. Finalize
Once all three quality stages are clean:
```powershell
factory-cli finalize --cwd <repo> --mode <feat|fix> --parent <spec> --op-parent <OP#parent> --target-branch <branch> --before "<before>" --after "<after>"
```
Report the PR URL (or closed fix summary) to the user.
