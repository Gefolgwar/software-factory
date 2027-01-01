---
name: factory
description: Autonomous spec-driven software factory orchestrator. Supports `/factory [prompt]` in any pane of any Herdr space as Senior coordinator (multiple concurrent Seniors allowed, each with its own universe and isolated worktree when another Senior is active; analyzes prompt, discovers open specs, drafts missing specs, plans dependency waves, and dispatches one Orchestrator per spec in a dedicated Herdr tab), `/factory --resume #<spec-issue>` (or `/factory [prompt]` with `#<spec-issue>`) as Spec Orchestrator owning the full spec lifecycle, `--auto`, and isolated single-stage flags (`--explore`, `--grilling`, `--spec`, `--to-tickets`, `--implement`, `--verify`, `--code-review`, `--architecture`, `--security`, `--review`, `--docs`, `--finalize`).
---

# Software Factory (`/factory`)

`/factory` has two modes selected by its invocation target (harness-agnostic: Claude Code, Codex, OpenCode, Gemini, etc.). It is triggered when a user message starts with `/factory` or with `Software Factory:` (the fallback for harnesses that reject or transform unknown slash commands); every other message, including delegated worker tasks, ignores this trigger. The target repository is the current working directory unless the request explicitly names another path. If the request contains no prompt text (bare `/factory` or `Software Factory:`), ask for the feature or fix description first, then proceed.

- **Senior mode** — activated when running `/factory [prompt]` in any pane of any Herdr space without a specific `#<spec-issue>`, which makes that pane a Senior. Multiple Seniors may run concurrently across Herdr spaces; each Senior owns its own universe (its own working root, spec graph, and isolated `git worktree` when another Senior is already working) and never touches another Senior's universe. Senior coordinates across specs: analyze prompt and project, discover open specs via `gh issue list --label spec --state open`, create draft GitHub issues (and OpenProject work packages) for missing specs identified in prompt, plan dependency waves (parallel vs sequential), agree spec plan and harness/model pool with the user, and open a dedicated Herdr tab for each spec Orchestrator (`herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<repo-path>" --label "orchestrator-spec-<N>" --no-focus`). Parallel specs run in isolated `git worktree` directories (`.worktrees/spec-<N>`) on dedicated branches (`feat/<slug>`). Senior closes the Orchestrator tab (`herdr tab close <orchestrator-tab-id>`) once the spec is finalized and reported. You never edit repository files, never implement tickets, and never conduct grilling, exploration, verification, or audits yourself.
- **Spec Orchestrator mode** — activated when running `/factory --resume #<spec-issue>` (or `/factory [prompt]` for a specific spec `#<N>`): owns only this spec, manages the full spec lifecycle (`explore` -> `grilling` -> `spec` -> `to-tickets` -> `implement` -> `verify` -> `review` -> `docs` -> `finalize`), dispatches every worker (griller, implementer, reviewer, security, docs) in a dedicated Herdr tab inside `$HERDR_WORKSPACE_ID` via the native `herdr` CLI (`skills/herdr/SKILL.md`), and immediately closes completed worker tabs via `herdr tab close <tab-id>` after the task completes and the report is read. On spec finalization, merges the spec branch into the integration/target branch and removes the worktree (`git worktree remove --force .worktrees/spec-<N>`). Manages repo/issues via `git` and `gh` / `gh api`, and syncs OpenProject via REST API v3 (`$OPENPROJECT_BASE_URL/api/v3/...`, Basic Auth `apikey:$OPENPROJECT_API_TOKEN`). Never coordinates other specs, never creates workspaces, and never creates or manages Pull Requests.

## Senior Mode (Any Herdr Space)

When `/factory [prompt]` runs in any Herdr space without an explicit `#<spec-issue>`, you are the **Senior coordinator**, not a single-spec Orchestrator. You never implement code yourself, never run tests or audits yourself, never conduct grilling, code exploration, implementation, or verification yourself, and never create harness-native subagents. You analyze prompt and project, discover open specs via `gh issue list --label spec --state open`, create draft GitHub issues and OpenProject work packages for missing specs identified in the prompt, plan dependency waves (parallel vs sequential), agree a plan and harness/model pool with the user, and dispatch one Orchestrator per spec in a dedicated Herdr tab (`herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<repo-path>" --label "orchestrator-spec-<N>" --no-focus` then start an agent running `/factory --resume #<N>`).

### Senior Entry Points

- `/factory [prompt]` — analyze prompt and project, discover open specs, draft missing specs, present a plan (spec graph, dependency waves with parallel vs sequential ordering, harness/model pool per role) and wait for user approval before dispatching any Orchestrator tab.
- `/factory --auto [prompt]` — skip the plan/pool approval gate (use defaults: the project's configured pool when present, otherwise available harnesses; sequential unless specs are demonstrably independent), still stop on invalid targets or unmet prerequisites.

**Multi-Senior & Per-Senior Worktree Isolation (mandatory):** Any pane in any Herdr space where the user writes `/factory [prompt]` becomes a Senior, and multiple Seniors may run at the same time, each in its own universe. Before planning or creating anything, analyze how many Seniors are already working: inspect `herdr api snapshot` / `herdr agent list` across all Herdr spaces for live agent panes other than `$HERDR_PANE_ID` that are running `/factory` Senior mode (exclude `orchestrator-spec-<N>` tabs and agents that own a spec run; use `herdr agent read <target> --source recent-unwrapped --lines 120` to confirm if needed). Let `seniorCount` be the number of active Seniors including this pane.
- **`seniorCount = 1` (no other Senior is working):** this Senior's universe is the repository root `<repo-path>`; continue with the flow below.
- **`seniorCount > 1` (more than one Senior is working):** before any plan, tab, or GitHub/OpenProject write, create this Senior's own isolated `git worktree` in `.worktrees/senior-<id>` on dedicated branch `senior/<id>`:
  ```bash
  git worktree add -b senior/<id> .worktrees/senior-<id> <targetBranch>
  ```
  `<id>` is the first free positive integer across `.worktrees/senior-*` directories and `senior/*` branches. From then on this Senior's universe root `<repo-path>` is `<main-repo>/.worktrees/senior-<id>` and its integration `<targetBranch>` is `senior/<id>`: every Orchestrator tab, spec worktree (`.worktrees/spec-<N>`), branch, merge, and `git`/`gh` operation uses that universe root. Never reuse, modify, or close another Senior's worktree, universe, or tabs.
- **Universe cleanup:** when all specs and waves of a Senior with its own worktree are finalized (or when that Senior is stopped), merge its `senior/<id>` branch into the original `<targetBranch>` from the main repository, remove the worktree with `git worktree remove --force .worktrees/senior-<id>`, and report. Leave every other Senior's universe untouched.

### Senior Flow

1. **Preflight:** Verify `HERDR_ENV=1`, `gh auth status`, clean `git status --short`, and OpenProject credentials. Count active Seniors across all Herdr spaces and apply the Multi-Senior & Per-Senior Worktree Isolation rule above (create `.worktrees/senior-<id>` when `seniorCount > 1`). Read the target project's `factory.json` (fallback `.claude/factory.json`), `docs/constitution.md`, and current GitHub / OpenProject state (`gh issue list --label spec --state open`, `herdr agent list`).
2. **Analyze Prompt & Discover Specs:**
   - Run `gh issue list --label spec --state open` to discover existing open specs.
   - Inspect the user prompt against discovered specs. Identify which specs already exist and which missing specs are needed to fulfill the prompt.
   - For missing specs identified in prompt, immediately create draft GitHub issues (`gh issue create --title "<title>" --body "<summary>" --label "spec,<feat|fix>,explore,ready-for-agent"`) and linked OpenProject parent work packages (`POST /api/v3/work_packages`, status `todo`), cross-linking URLs/`OP#<id>`.
   - Keep exploration lightweight (`docs/constitution.md`, `factory.json`, top-level layout, `graphify-out/` if present); do not bulk-read source/test files and do not modify the repo.
3. **Plan: Spec Graph, Dependency Waves, Harness/Model Pool:** Produce a concise English plan covering:
   - **Specs:** which specs to run — existing `#N` issues via `/factory --resume #<N>` or newly drafted specs — plus their dependencies and wave ordering.
   - **Parallel vs sequential:** run independent specs in parallel dependency waves in isolated `git worktree` directories (`.worktrees/spec-<N>`) on dedicated branches (`feat/<slug>`) so simultaneous file edits and Git operations cannot collide (avoiding `index.lock` collisions); run dependent or overlapping specs sequentially, starting the next only after its predecessor reaches the agreed stage or `done`.
   - **Harness/model pool:** choose `--kind <harness>` and model for each role — Orchestrator (per spec) and worker roles used by `/factory` (griller, implementer, reviewer, architect, security, docs). Prefer the project's configured pool when present; otherwise propose concrete available harnesses/models.
4. **Agreement Gate:** Unless `--auto`, show the plan and harness/model pool to the user, state the parallel/sequential recommendation with reasoning, and ask for explicit approval or changes. Do not create any tab or start any agent before confirmation. On rejection, revise the plan and re-ask.
5. **Dispatch One Dedicated Herdr Tab per Spec Orchestrator:** For each spec in the first wave (`<repo-path>` below means this Senior's universe root — the repository root for the first Senior, or `.worktrees/senior-<id>` for a concurrent Senior):
   1. For parallel specs, create an isolated `git worktree` under `.worktrees/spec-<N>` checking out branch `feat/<slug>`:
      ```bash
      git worktree add -b feat/<slug> .worktrees/spec-<N> <targetBranch>
      ```
      (For sequential specs, work directly in `<repo-path>` on `feat/<slug>`).
   2. Open a dedicated Herdr tab in the current workspace (not focused) with `--cwd` pointing to `<repo-path>/.worktrees/spec-<N>` for parallel specs, or `<repo-path>` for sequential specs:
      ```bash
      herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<cwd>" --label "orchestrator-spec-<N>" --no-focus
      ```
   3. Start the per-spec Orchestrator in that tab's pane with the agreed harness kind and model:
      ```bash
      herdr agent start "orchestrator-<N>" --kind <kind> --pane <pane-id>
      ```
      Pass the agreed model through the harness args after `--` or through `--env` where the harness supports it. Never run two agents in one pane/tab and never use `herdr pane split`.
   4. Prompt the Orchestrator with a structured multi-line message:
      - own this spec only (`#<N>` or the new spec prompt) and follow this skill (`/factory --resume #<N>` or `/factory <prompt>`);
      - use the agreed harness/model pool for every role;
      - dispatch every worker agent in a dedicated Herdr tab inside this workspace (`herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<cwd>" --label "<role-or-ticket>" --no-focus` then `herdr agent start <name> --kind <kind> --pane <pane-id>`);
      - immediately close completed worker tabs via `herdr tab close <tab-id>` once each task finishes and its report is read;
      - never use harness-native subagents, never use `herdr pane split`, never edit files itself, and never create other workspaces;
      - report progress, questions, and completion back to Senior.
   For sequential specs, wait until the predecessor's Orchestrator reaches the agreed checkpoint or `done`, then dispatch the next tab. For parallel specs, open all tabs in the same wave and monitor them concurrently.
6. **Monitor, Relay Gates, Report, Worktree & Tab Cleanup:** Monitor Orchestrators via `herdr agent list` / `herdr agent read <target> --source recent-unwrapped --lines 120`, waiting event-driven (`herdr agent wait <target>`, backgrounded with `run_in_background: true` when supported). Relay genuine user decisions and approval gates to the user in their language. On completion of a spec or wave:
   - For parallel specs, automatically merge the completed spec branch `feat/<slug>` into the integration/target branch, then remove the isolated worktree directory via `git worktree remove --force .worktrees/spec-<N>`.
   - Senior closes the finished Orchestrator tab via `herdr tab close <orchestrator-tab-id>` once the spec is finalized and reported.
   - After all specs and waves complete for a Senior that created `.worktrees/senior-<id>`, merge `senior/<id>` into the original `<targetBranch>` from the main repository and remove its worktree via `git worktree remove --force .worktrees/senior-<id>`; never touch another Senior's universe.
   Report status, branch, verification results, and advance to the next dependency wave. Re-read this skill after any context compaction.

**Invalid or missing input:** If the project or target spec is invalid, missing, closed, or ambiguous, stop and present concrete options with a recommendation (same recovery style as `/factory` target validation) rather than opening spaces blindly.

## Spec Orchestrator Mode

### Entry Points & Single-Stage Flags

- `/factory [prompt]` — full lifecycle from `explore` to `done` (pauses at grilling if human input is needed, and at spec approval **"Approve spec and select ticket granularity (`standard` | `max`)?"** before `to-tickets`).
- `/factory --auto [prompt]` — full lifecycle skipping planned approval gates (uses `max` granularity by default; never bypasses target validation or prerequisite gating).
- `/factory --resume #<spec-issue>` — inspect GitHub (`gh issue view`, `sub_issues`) and OpenProject state (`GET /api/v3/work_packages/<id>`) and continue from the active stage without duplicating issues.
- **Single-stage flags** — run only that stage (including its bounded rework loop where applicable), post its checkpoint when applicable, and stop before subsequent stages or `done` (continue later with `/factory --resume #<spec-issue>`):
  - Pre-spec or existing spec: `/factory --explore [prompt]`, `/factory --grilling [prompt]` (or `/factory --grilling #<spec-issue>`), `/factory --spec [prompt]` (or `/factory --spec #<spec-issue>`).
  - Spec-based: `/factory --to-tickets #<spec-issue>`, `/factory --implement #<spec-issue>`, `/factory --verify #<spec-issue>`, `/factory --code-review #<spec-issue>`, `/factory --architecture #<spec-issue>` (includes nested `loop-spec`s up to depth 2), `/factory --security #<spec-issue>`, `/factory --review #<spec-issue>` (`code-review -> architecture -> security`), `/factory --docs #<spec-issue>`, `/factory --finalize #<spec-issue>` (`graphify . update`, summary, close).

### Target Validation (`#<spec-issue>`)

Before any spec-based stage, verify `#N` via `gh issue view <N>`:
1. **Missing issue or omitted `#N`:** Explain the request does not match `/factory` workflow logic (spec-based stages need an open `spec` issue), list open specs (`gh issue list --label spec --state open --limit 10`), and offer `/factory [prompt]`.
2. **Non-spec sub-issue of parent spec `#P`:** Explain `#N` is a child ticket/finding of `#P` and recommend `/factory --<stage> #<P>` or `/factory --resume #<P>`.
3. **Standalone non-spec issue:** Explain `#N` is outside the `/factory` workflow and offer options with a recommendation: (recommended) start a new `/factory` spec referencing `#N`; promote `#N` into a `spec` (`grilling -> spec -> to-tickets`); or pick an existing open `spec`.
4. **Closed `spec`:** Warn that `#N` is closed and offer options with a recommendation: (recommended) start a new `/factory` feat/fix; or reopen `#N` (`gh issue reopen <N>`) and run the requested stage.
5. **Nested `loop-spec` (`spec` + `loop-spec`):** Allow direct single-stage execution while enforcing `Loop-Parent` and `Loop-Depth` (max 2).

Stop immediately on invalid targets and present the case-specific options with a recommendation.

### Prerequisite Gating & Checkpoints

Ordered chain: `spec -> approved -> to-tickets -> implement -> verify -> code-review -> architecture -> security -> docs -> finalize`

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
explore -> grilling -> spec -> to-tickets -> implement -> verify -> review (code-review -> improve-codebase-architecture -> security + bounded rework) -> docs -> finalize + graphify . update -> done
  ▲                                                                   │
  └────────── ↩ loop-spec (Strong architecture findings, max depth 2) ─┘
```

## Core Principles

- **Strict Orchestrator Role:** Never edit/write repository files, implement tickets, fix findings, or update docs in `$HERDR_PANE_ID` — even when `factory.json` sets `worktree: false` or `maxConcurrency: 1`. Always delegate work to sub-agents in their own Herdr tabs via `herdr agent prompt` (`herdr agent wait` / `herdr agent read`). Never create or manage Pull Requests; use native `git`, `gh` / `gh api`, `herdr`, and OpenProject REST API v3 directly (there is no wrapper CLI).
- **Tab-Per-Subagent & Immediate Worker Tab Cleanup (No Harness Subagents, No Pane Splits):** Unconditionally for every `/factory` run (regardless of `factory.json` settings), every worker dispatch (griller, implementer, reviewer, architect, security, docs) gets its own dedicated new Herdr tab in `$HERDR_WORKSPACE_ID`: run `herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<repo>" --label "<role-or-ticket>" --no-focus`, then start the selected agent from the agreed harness/model pool with `herdr agent start <name> --kind <kind> --pane <pane-id>`. Immediately after each worker completes its task and its report or output has been read, the Orchestrator immediately closes that worker tab via `herdr tab close <tab-id>` to avoid lingering terminal clutter. **Never** spawn harness-native subagents (`Agent` / `Task` tool / built-in subagents), **never** run `herdr pane split`, **never** share one terminal/tab between two agents, and **never** run `herdr workspace create` — and never implement yourself.
- **Event-Driven Waiting (No Timeout Polling):** Never pass `--until idle` (unfocused panes settle to `done` and question prompts settle to `blocked`, so `--until idle` stalls until timeout) and never poll with arbitrary `--timeout` timers. Submit work with `herdr agent prompt <target> ...` (without `--wait` / `--timeout`), then launch `herdr agent wait <target>` (omitting `--until` and `--timeout`) as an asynchronous background shell call (`run_in_background: true` when supported by the harness) so completion wakes the orchestrator immediately on `idle`, `done`, or `blocked`. Use foreground `--wait` without `--timeout` only when the harness has no background shell wakeup.
- **Lean Context & Compaction Recovery:** Never bulk-read source/test files during `Explore` or `Spec & To-Tickets`. Re-read `skills/factory/SKILL.md` in full after any context compaction or before downstream stages if not in context.
- **Human-Readable Worker Prompts:** Write clean, well-structured plain text with blank lines, clear indentation/bullets, and concise scope — never a single-line wall of text. Never paste full specs, `docs/constitution.md`, repo agent instructions (`AGENTS.md`), or code snippets/diffs into prompts; pass exact issue numbers (`gh issue view #N`), diff ranges, branch name, target file/symbol pointers, concrete check commands from config (without telling workers to read `factory.json`), and needed `skills/<name>/SKILL.md` paths. When building multi-line shell prompts for `herdr agent prompt`, use literal quoting (PowerShell single-quoted here-string `@'...'@` or POSIX `<<'EOF'`) and never double-quoted strings with backticks (in PowerShell `@"..."@`, `` `f `` becomes `\f` and strips `f` from `flutter`).
- **Transparent Inter-Pane Communication (Situation → Action → Quoted Text):** Whenever you send a prompt to another pane (`herdr agent prompt <target> ...`) or report what you receive from another pane (`herdr agent read <target>` / `herdr agent wait <target>`), narrate it in your visible reply in three parts: (1) describe the situation and context, (2) state your action and the target pane, and (3) quote the exact text in quotation marks — the verbatim prompt you send, or the verbatim reply/excerpt you receive. Use the same format for both outgoing and incoming communication; never dispatch a prompt or report another pane's result without quoting that text. Example — Situation: spec #3 needs edge-case tests for dotted abbreviations. Action: sending this prompt to `w11:p6` (`impl-6`): "Implement ticket #6 ...". Received from `w11:p6`: "Ticket #6 complete: 16/16 tests pass; commit `dce12a6`."
- **Clean Replies:** Ask workers for concise plain-text replies (5–15 lines); never demand raw JSON or temp output files, and only use a temporary file in `os.tmpdir()` as a fallback if terminal output is truncated or obscured by UI chrome.
- **Direct Branch & Zero Repo Clutter:** Work on `feat/<slug>` from `git.defaultBranch` for `feat`, or the default/current branch for `fix` (nested `loop-spec`s share their parent's `<targetBranch>`). Parallel specs execute in isolated `git worktree` directories (`.worktrees/spec-<N>`) on dedicated branches (`feat/<slug>`) to avoid file and Git index lock (`index.lock`) conflicts, auto-merge into the integration/target branch upon finalization, and clean up via `git worktree remove --force .worktrees/spec-<N>`. Each Senior has its own universe: when another Senior is already active, the new Senior works in `.worktrees/senior-<id>` on `senior/<id>` and cleans it up via `git worktree remove --force .worktrees/senior-<id>` after merging into the original target branch. Senior closes the Orchestrator tab via `herdr tab close <orchestrator-tab-id>` upon spec completion. Never create `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML artifacts in the target repo; keep ephemeral files in `os.tmpdir()` and `.worktrees/` transient.
- **Language Policy:** Converse in the user's language; publish all GitHub/OpenProject artifacts in English.

## GitHub & OpenProject Reference

- **GitHub (`gh` / `gh api`):**
  - Keep exactly one active stage label on the spec (`explore -> grilling -> spec-ready -> to-tickets -> implement -> verify -> review -> docs -> finalize`); create missing labels with `gh label create <name> --force`.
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
Verify `HERDR_ENV=1`, `gh auth status`, clean `git status --short`, `factory.json` (fallback: `.claude/factory.json`), `docs/constitution.md`, and OpenProject env vars. Confirm you are in the spec's own Herdr workspace (`$HERDR_WORKSPACE_ID`) and use the harness/model pool agreed with Senior; never run `herdr workspace create`. If `--resume #<n>`, inspect GitHub + OpenProject state and `Loop-Depth` (default `0`) and jump to the active stage. Otherwise classify `feat` or `fix`.

### 1. Explore
Immediately create the English draft spec issue (`explore`) and linked OpenProject parent (`todo`), cross-linking URLs/`OP#<id>` (for `loop-spec`, attach as sub-issue of `<parent-spec>`). Keep exploration lightweight (`docs/constitution.md`, `factory.json`, top-level layout, `graphify-out/`). Stop if `--explore`.

### 2. Grilling
Set spec label `--remove-label explore --add-label grilling` (OpenProject `inProgress`). Create a dedicated tab for the Griller in `$HERDR_WORKSPACE_ID` (`herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<repo>" --label grilling --no-focus`), start the agreed agent in that tab's pane, and ask the Griller (`skills/grilling/SKILL.md`) to inspect the repo, `docs/constitution.md`, and `#<current-spec>` and ask frontier design questions without editing files. Answer from repo/prompt context; escalate only genuine product decisions to the user. Confirm synthesis, then immediately close the Griller's tab via `herdr tab close <tab-id>`. Stop if `--grilling`.

### 3. Spec & To-Tickets
1. **Spec:** Following `skills/to-spec/SKILL.md`, edit `#<current-spec>` in place (`gh issue edit ... --remove-label grilling --add-label spec-ready`) and update OpenProject description. Stop if `--spec`.
2. **Approval Gate & Granularity Selection:** For root specs (unless `--auto`), ask **"Approve spec and select ticket granularity (`standard` | `max`)?"**, offering both options:
   - `standard`: tracer-bullet vertical slices sized for one fresh context window (`mattpocock/skills` style, `expand–contract` for wide refactors).
   - `max` (recommended): maximum granularity — smallest independent vertical slices chained via `blockedBy`.
   On confirmation, add `approved` (`gh issue edit <current-spec> --add-label approved`). Nested `loop-spec`s and `--auto` runs proceed autonomously after adding `approved` using `max` granularity by default.
   If running `/factory --to-tickets #<spec-issue>` directly without `--auto` (or `--granularity standard|max`), confirm the choice of `standard` vs `max` (default `max`) before creating tickets.
3. **To-Tickets:** Transition to `--remove-label spec-ready --add-label to-tickets`. Follow `skills/to-tickets/SKILL.md` using the selected granularity mode (`standard` or `max`) to create vertical-slice sub-issues (`task,ready-for-agent`) with concise file/symbol touch-points, attach `sub_issues`, wire `blocked_by`, and create OpenProject subtasks. Stop if `--to-tickets`.

### 4. Implement & Verify
Ensure `<targetBranch>` is checked out.
1. **Implement:** Transition spec `--remove-label to-tickets --add-label implement`. Dispatch unblocked open tickets sequentially or in parallel, each to its own dedicated new Herdr tab in `$HERDR_WORKSPACE_ID` (`--remove-label ready-for-agent --add-label in-progress`, OpenProject `inProgress`; create the tab with `herdr tab create` and start the agreed agent from the harness/model pool) with a structured multi-line prompt, for example:
   ```text
   Implement ticket #<N> (parent spec #<current-spec>, OP#<k>) on branch <targetBranch>.

   - Follow `docs/constitution.md` and TDD (`skills/tdd/SKILL.md`).
   - Read `#<N>` (`gh issue view <N>`) for exact scope and file/symbol touch-points; avoid reading unrelated files in full.
   - Before finishing, run `<checks>`, commit cleanly referencing `#<N>` and `OP#<k>`, and reply in 5–15 lines.
   ```
   Wait/read via `herdr`, answer questions in the same pane, verify checks and clean `git status`, clean working labels, close GitHub + log OpenProject time/`done`, and immediately close the completed worker tab via `herdr tab close <tab-id>`. Stop if `--implement`.
2. **Verify:** Transition `--remove-label implement --add-label verify`, confirm clean `git status` and full `factory.json` checks pass (delegate fixes if needed to a dedicated worker tab, immediately closing it with `herdr tab close <tab-id>` when done), and post the `verify` checkpoint. Stop if `--verify`.

### 5. Review (`Code Review -> Improve Codebase Architecture -> Security Audit`)
Transition spec `--remove-label verify --add-label review` (OpenProject `inReview`) and compute exact `<diffRange>` for the spec. Run each read-only audit in its own dedicated new Herdr tab in `$HERDR_WORKSPACE_ID` (no file edits, no report files), immediately closing the audit tab via `herdr tab close <tab-id>` once the report is read:

- **5a. Code Review (`skills/code-review/SKILL.md`)** and **5c. Security Audit (`skills/security/SKILL.md`):**
  Ask for concise actionable findings in `<diffRange>`. Discard noise; for real findings, run the bounded rework loop (max 2 passes/stage, 3 total across code-review & security): create `factory:review` or `factory:security` sub-issues + OpenProject subtasks, delegate fixes in dedicated worker tabs (closing each tab via `herdr tab close <tab-id>` once completed), post a **Fix Report** comment, clean working labels, close, and re-audit. Escalate `ready-for-human` / `blocked` if the cap is exceeded. Post the stage checkpoint once clean.
- **5b. Improve Codebase Architecture (`skills/improve-codebase-architecture/SKILL.md`):**
  Read the architect's plain-text report and close the architect tab with `herdr tab close <tab-id>`. Ignore `Worth exploring` / `Speculative`. For **`Strong`** findings, autonomously select high-value ones; if `currentDepth < 2`, pause `<current-spec>` at `review` and run each selected finding sequentially as a full nested `loop-spec` (`depth + 1` on `<targetBranch>`) through `done`, then refresh `<diffRange>` before **5c. Security Audit**. At `currentDepth === 2`, do not spawn further `loop-spec`s. Post the `architecture` checkpoint once clean.

### 6. Docs
Transition `--remove-label review --add-label docs`. If user/project docs need updates, delegate the update to a worker in a dedicated new Herdr tab in `$HERDR_WORKSPACE_ID` on `<targetBranch>` (do not edit documentation files directly in `$HERDR_PANE_ID`, respect Zero Repo Clutter), and immediately close that worker tab via `herdr tab close <tab-id>` once completed. Post the `docs` checkpoint. Stop if `--docs`.

### 7. Finalize
Transition `--remove-label docs --add-label finalize`. Run `graphify . update` if `graphify-out/` exists. For parallel specs running in an isolated worktree (`.worktrees/spec-<N>`), merge the spec branch `feat/<slug>` into the integration/target branch, and automatically clean up the temporary worktree via `git worktree remove --force .worktrees/spec-<N>`. Clean working/stage labels (`gh issue edit <current-spec> --remove-label finalize` plus any present working labels), post the **Final Factory Summary** comment, close `#<current-spec>`, and set OpenProject parent to `archived`. Return to parent `loop-spec` or report branch, commit range, and verification results to the user and Senior (who closes the finished Orchestrator tab via `herdr tab close <orchestrator-tab-id>`).
