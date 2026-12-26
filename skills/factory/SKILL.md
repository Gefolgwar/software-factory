---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, `--resume #<spec-issue>`, and isolated single-stage flags (`--explore`, `--grilling`, `--spec`, `--decompose`, `--implement`, `--verify`, `--code-review`, `--architecture`, `--security`, `--review`, `--docs`, `--finalize`).
---

# Software Factory (`/factory`)

You are the **team lead (orchestrator)** running inside Herdr (harness-agnostic: Claude Code, Codex, OpenCode, Gemini, etc.). Coordinate neighboring agent panes via the native `herdr` CLI (`skills/herdr/SKILL.md`), manage repo/issues via `git` and `gh` / `gh api`, and sync OpenProject via REST API v3 (`$OPENPROJECT_BASE_URL/api/v3/...`, Basic Auth `apikey:$OPENPROJECT_API_TOKEN`). Never create or manage Pull Requests.

## Entry Points & Single-Stage Flags

- `/factory [prompt]` — full lifecycle from `explore` to `done` (pauses at grilling if human input is needed, and at **"Approve spec & tickets to start implementation?"**).
- `/factory --auto [prompt]` — full lifecycle skipping planned approval gates (never bypasses target validation or prerequisite gating).
- `/factory --resume #<spec-issue>` — inspect GitHub (`gh issue view`, `sub_issues`) and OpenProject state (`GET /api/v3/work_packages/<id>`) and continue from the active stage without duplicating issues.
- **Single-stage flags** — run only that stage (including its bounded rework loop where applicable), post its checkpoint when applicable, and stop before subsequent stages or `done` (continue later with `/factory --resume #<spec-issue>`):
  - Pre-spec or existing spec: `/factory --explore [prompt]`, `/factory --grilling [prompt]` (or `/factory --grilling #<spec-issue>`), `/factory --spec [prompt]` (or `/factory --spec #<spec-issue>`).
  - Spec-based: `/factory --decompose #<spec-issue>`, `/factory --implement #<spec-issue>`, `/factory --verify #<spec-issue>`, `/factory --code-review #<spec-issue>`, `/factory --architecture #<spec-issue>` (includes nested `loop-spec`s up to depth 2), `/factory --security #<spec-issue>`, `/factory --review #<spec-issue>` (`code-review -> architecture -> security`), `/factory --docs #<spec-issue>`, `/factory --finalize #<spec-issue>` (`graphify . update`, summary, close).

### Target Validation (`#<spec-issue>`)

Before any spec-based stage, verify `#N` via `gh issue view <N>`:
1. **Missing issue or omitted `#N`:** Explain the request does not match `/factory` workflow logic (spec-based stages need an open `spec` issue), list open specs (`gh issue list --label spec --state open --limit 10`), and offer `/factory [prompt]`.
2. **Non-spec sub-issue of parent spec `#P`:** Explain `#N` is a child ticket/finding of `#P` and recommend `/factory --<stage> #<P>` or `/factory --resume #<P>`.
3. **Standalone non-spec issue:** Explain `#N` is outside the `/factory` workflow and offer options with a recommendation: (recommended) start a new `/factory` spec referencing `#N`; promote `#N` into a `spec` (`grilling -> spec -> decompose`); or pick an existing open `spec`.
4. **Closed `spec`:** Warn that `#N` is closed and offer options with a recommendation: (recommended) start a new `/factory` feat/fix; or reopen `#N` (`gh issue reopen <N>`) and run the requested stage.
5. **Nested `loop-spec` (`spec` + `loop-spec`):** Allow direct single-stage execution while enforcing `Loop-Parent` and `Loop-Depth` (max 2).

Stop immediately on invalid targets and present the case-specific options with a recommendation.

### Prerequisite Gating & Checkpoints

Ordered chain: `spec -> approved -> decompose -> implement -> verify -> code-review -> architecture -> security -> docs -> finalize`

- Verify real GitHub state (stage/status labels, sub-issues, findings, `loop-spec` children) and Stage Checkpoint Comments against current `HEAD` (`git rev-parse HEAD`). A draft in `explore` or `grilling` has not completed `spec`.
- After clean `verify`, `code-review`, `architecture`, `security`, or `docs`, post an English checkpoint comment on `#<spec-issue>`:
  ```markdown
  **Factory Stage Checkpoint**
  - **Stage:** `<verify|code-review|architecture|security|docs>`
  - **Status:** `passed`
  - **HEAD:** `<HEAD commit SHA>`
  ```
- A checkpoint whose `HEAD` does not match current `HEAD` (after new commits) is **stale** and must be re-run.
- **On unmet or stale prerequisites:** stop, report the current pipeline state and exact stage to start from, and offer four options with a recommendation:
  1. **(recommended)** Run the missing chain from the starting stage up to the requested stage and stop.
  2. Run `/factory --resume #<spec-issue>` through to `done`.
  3. Force-run only the requested stage after explicit user confirmation (refuse when physically impossible, e.g., `--implement` with no open tickets or `--code-review`/`--security` with no diff).
  4. **Cancel** without making changes.
- **Explicit rerun:** explicitly re-running a stage that already passed for current `HEAD` emits a brief notice and executes directly without an extra confirmation prompt.
- `--auto` combined with a stage flag (for example, `/factory --auto --security #<spec-issue>`) skips planned approval gates only; it still stops on invalid targets or unmet/stale prerequisites.

## Canonical Pipeline

```text
explore -> grilling -> spec -> decompose -> implement -> verify -> review (code-review -> improve-codebase-architecture -> security + bounded rework) -> docs -> finalize + graphify . update -> done
  ▲                                                                   │
  └────────── ↩ loop-spec (Strong architecture findings, max depth 2) ─┘
```

## Core Principles

- **Strict Orchestrator Role:** Never edit/write repository files, implement tickets, fix findings, or update docs in `$HERDR_PANE_ID` — even when `factory.json` sets `worktree: false` or `maxConcurrency: 1`. Always delegate work to neighboring panes via `herdr agent prompt` (`herdr agent wait` / `herdr agent read`).
- **Lean Context & Compaction Recovery:** Never bulk-read source/test files during `Explore` or `Spec & Decompose`. Re-read `skills/factory/SKILL.md` in full after any context compaction or before downstream stages if not in context.
- **Human-Readable Worker Prompts:** Write clean, well-structured plain text with blank lines, clear indentation/bullets, and concise scope — never a single-line wall of text. Never paste full specs, `docs/constitution.md`, repo agent instructions (`AGENTS.md`), or code snippets/diffs into prompts; pass exact issue numbers (`gh issue view #N`), diff ranges, branch name, target file/symbol pointers, concrete check commands from config (without telling workers to read `factory.json`), and needed `skills/<name>/SKILL.md` paths. When building multi-line shell prompts for `herdr agent prompt`, use literal quoting (PowerShell single-quoted here-string `@'...'@` or POSIX `<<'EOF'`) and never double-quoted strings with backticks (in PowerShell `@"..."@`, `` `f `` becomes `\f` and strips `f` from `flutter`).
- **Clean Replies & Panes:** Ask workers for concise plain-text replies (5–15 lines); only use a temporary file in `os.tmpdir()` as a fallback if terminal output is truncated or obscured by UI chrome. Reuse idle panes from `herdr pane list --workspace "$HERDR_WORKSPACE_ID"` (resetting with `/clear` or `/new`); if `"herdr": { "poolOnly": true }` and all panes are busy, wait or ask the user rather than implementing yourself.
- **Direct Branch & Zero Repo Clutter:** Work on `feat/<slug>` from `git.defaultBranch` for `feat`, or the default/current branch for `fix` (nested `loop-spec`s share their parent's `<targetBranch>`). Never create `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML artifacts in the target repo; keep ephemeral files in `os.tmpdir()`.
- **Language Policy:** Converse in the user's language; publish all GitHub/OpenProject artifacts in English.

## GitHub & OpenProject Reference

- **GitHub (`gh` / `gh api`):**
  - Keep exactly one active stage label on the spec (`explore -> grilling -> spec-ready -> decompose -> implement -> verify -> review -> docs -> finalize`); create missing labels with `gh label create <name> --force`.
  - Root draft spec: `gh issue create --title "..." --body "..." --label "spec,<feat|fix>,explore,ready-for-agent"`.
  - Nested `loop-spec`: `gh issue create --title "loop-spec: ..." --body "..." --label "spec,loop-spec,factory:architecture,explore,ready-for-agent"` (body must include `Loop-Parent: #<parent-spec>` and `Loop-Depth: <1|2>`).
  - Sub-issues & blockers: get DB ID via `gh api repos/{owner}/{repo}/issues/<N> --jq .id`, attach via `gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -X POST -F sub_issue_id=<id>`, block via `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by -X POST -F issue_id=<blocker_id>`.
  - **Clean working/stage labels on close:** Before closing any issue (`spec`, `loop-spec`, `task`, `factory:review`, `factory:architecture`, `factory:security`), remove only active working/stage labels actually present on it (`in-progress`, `ready-for-agent`, `ready-for-human`, `in-review`, `blocked`, and any active stage label) while preserving all history/classification labels (`spec`, `feat`, `fix`, `bug`, `task`, `loop-spec`, `approved`, `factory:*`).
- **OpenProject (REST API v3):**
  - Resolve config IDs via `GET /api/v3/projects/<id>`, `/types`, `/statuses`.
  - Create/link: `POST /api/v3/projects/<id>/work_packages` (`_links.type`, `_links.parent`), relations via `POST /api/v3/work_packages/<id>/relations` (`type: "blocked"`).
  - Update: `GET /api/v3/work_packages/<id>` for `lockVersion`, `PATCH` status, `POST .../activities`, `POST /api/v3/time_entries` (`PT15M`, etc.).

## Orchestration Flow

### 0. Preflight
Verify `HERDR_ENV=1`, `gh auth status`, clean `git status --short`, `factory.json` (fallback: `.claude/factory.json`), `docs/constitution.md`, and OpenProject env vars. If `--resume #<n>`, inspect GitHub + OpenProject state and `Loop-Depth` (default `0`) and jump to the active stage. Otherwise classify `feat` or `fix`.

### 1. Explore
Immediately create the English draft spec issue (`explore`) and linked OpenProject parent (`todo`), cross-linking URLs/`OP#<id>` (for `loop-spec`, attach as sub-issue of `<parent-spec>`). Keep exploration lightweight (`docs/constitution.md`, `factory.json`, top-level layout, `graphify-out/`). Stop if `--explore`.

### 2. Grilling
Set spec label `--remove-label explore --add-label grilling` (OpenProject `inProgress`). Reset a free pane and ask the Griller (`skills/grilling/SKILL.md`) to inspect the repo, `docs/constitution.md`, and `#<current-spec>` and ask frontier design questions without editing files. Answer from repo/prompt context; escalate only genuine product decisions to the user. Confirm synthesis. Stop if `--grilling`.

### 3. Spec & Decompose
1. **Spec:** Following `skills/to-spec/SKILL.md`, edit `#<current-spec>` in place (`gh issue edit ... --remove-label grilling --add-label spec-ready`) and update OpenProject description. Stop if `--spec`.
2. **Decompose:** Transition to `--remove-label spec-ready --add-label decompose`. Follow `skills/to-tickets/SKILL.md` to create maximally granular vertical-slice sub-issues (`task,ready-for-agent`) with concise file/symbol touch-points, attach `sub_issues`, wire `blocked_by`, and create OpenProject subtasks. Stop if `--decompose`.
3. **Approval Gate:** For root specs (unless `--auto`), ask **"Approve spec & tickets to start implementation?"** and add `approved` on confirmation. Nested `loop-spec`s proceed autonomously after adding `approved`.

### 4. Implement & Verify
Ensure `<targetBranch>` is checked out.
1. **Implement:** Transition spec `--remove-label decompose --add-label implement`. Dispatch unblocked open tickets sequentially/in pool (`--remove-label ready-for-agent --add-label in-progress`, OpenProject `inProgress`) to cleared neighboring panes with a structured multi-line prompt, for example:
   ```text
   Implement ticket #<N> (parent spec #<current-spec>, OP#<k>) on branch <targetBranch>.

   - Follow `docs/constitution.md` and TDD (`skills/tdd/SKILL.md`).
   - Read `#<N>` (`gh issue view <N>`) for exact scope and file/symbol touch-points; avoid reading unrelated files in full.
   - Before finishing, run `<checks>`, commit cleanly referencing `#<N>` and `OP#<k>`, and reply in 5–15 lines.
   ```
   Wait/read via `herdr`, answer questions in the same pane, verify checks and clean `git status`, clean working labels, close GitHub + log OpenProject time/`done`. Stop if `--implement`.
2. **Verify:** Transition `--remove-label implement --add-label verify`, confirm clean `git status` and full `factory.json` checks pass (delegate fixes if needed), and post the `verify` checkpoint. Stop if `--verify`.

### 5. Review (`Code Review -> Improve Codebase Architecture -> Security Audit`)
Transition spec `--remove-label verify --add-label review` (OpenProject `inReview`) and compute exact `<diffRange>` for the spec. Run each read-only audit in a cleared pane (no file edits, no report files):

- **5a. Code Review (`skills/code-review/SKILL.md`)** and **5c. Security Audit (`skills/security/SKILL.md`):**
  Ask for concise actionable findings in `<diffRange>`. Discard noise; for real findings, run the bounded rework loop (max 2 passes/stage, 3 total across code-review & security): create `factory:review` or `factory:security` sub-issues + OpenProject subtasks, delegate fixes, post a **Fix Report** comment, clean working labels, close, and re-audit. Escalate `ready-for-human` / `blocked` if the cap is exceeded. Post the stage checkpoint once clean.
- **5b. Improve Codebase Architecture (`skills/improve-codebase-architecture/SKILL.md`):**
  Read the architect's plain-text report. Ignore `Worth exploring` / `Speculative`. For **`Strong`** findings, autonomously select high-value ones; if `currentDepth < 2`, pause `<current-spec>` at `review` and run each selected finding sequentially as a full nested `loop-spec` (`depth + 1` on `<targetBranch>`) through `done`, then refresh `<diffRange>` before **5c. Security Audit**. At `currentDepth === 2`, do not spawn further `loop-spec`s. Post the `architecture` checkpoint once clean.

### 6. Docs
Transition `--remove-label review --add-label docs`. If user/project docs need updates, delegate the update to a worker in a cleared neighboring pane on `<targetBranch>` (do not edit documentation files directly in `$HERDR_PANE_ID`, respect Zero Repo Clutter). Post the `docs` checkpoint. Stop if `--docs`.

### 7. Finalize
Transition `--remove-label docs --add-label finalize`. Run `graphify . update` if `graphify-out/` exists. Clean working/stage labels (`gh issue edit <current-spec> --remove-label finalize` plus any present working labels), post the **Final Factory Summary** comment, close `#<current-spec>`, and set OpenProject parent to `archived`. Return to parent `loop-spec` or report branch, commit range, and verification results to the user.
