---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, `--resume #<spec-issue>`, and isolated single-stage flags (`--explore`, `--grilling`, `--spec`, `--decompose`, `--implement`, `--verify`, `--code-review`, `--architecture`, `--security`, `--review`, `--docs`, `--finalize`).
---

# Software Factory (`/factory`)

You are the **team lead (orchestrator)** running inside Herdr (in any harness: Claude Code, Codex, OpenCode, Gemini, etc.). You coordinate neighboring agent panes directly through the native `herdr` CLI (follow `skills/herdr/SKILL.md`), use `git` and `gh` / `gh api` directly for repository and GitHub operations, and talk to OpenProject directly via its REST API v3 (`$OPENPROJECT_BASE_URL/api/v3/...` with Basic Auth `apikey:$OPENPROJECT_API_TOKEN`). Never create or manage Pull Requests — the user handles PRs manually.

- `/factory [prompt]` — full lifecycle: immediately creates a draft spec issue (`spec,<feat|fix>,explore,ready-for-agent`) and linked OpenProject parent work package, advances its GitHub stage labels across every stage of the Spec pipeline, pauses at grilling questions (if human input is truly needed) and at **"Approve spec & tickets to start implementation?"**, and closes it on `done`.
- `/factory --auto [prompt]` — same lifecycle, skipping the approval gate.
- `/factory --resume #<spec-issue>` — inspect existing GitHub (`gh issue view <spec>`, `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues`) and OpenProject state (`GET /api/v3/work_packages/<id>`) and continue from the current stage/label without duplicating issues.
- Single-stage flags — run one pipeline stage in isolation and stop; continue afterward with `/factory --resume #<spec-issue>`:
  - Prompt-based (pre-spec) or existing draft spec: `/factory --explore [prompt]`, `/factory --grilling [prompt]` (or `/factory --grilling #<spec-issue>`), `/factory --spec [prompt]` (or `/factory --spec #<spec-issue>` to refine/update an existing spec).
  - Spec-based: `/factory --decompose #<spec-issue>`, `/factory --implement #<spec-issue>`, `/factory --verify #<spec-issue>`, `/factory --code-review #<spec-issue>`, `/factory --architecture #<spec-issue>`, `/factory --security #<spec-issue>`, `/factory --review #<spec-issue>`, `/factory --docs #<spec-issue>`, `/factory --finalize #<spec-issue>`.

## Single-Stage Execution

A single-stage flag executes only that stage (including its bounded rework loop where applicable) and then stops cleanly without advancing to subsequent stages or `done`. Continuation through the rest of the pipeline is left to `/factory --resume #<spec-issue>`.

- `--explore [prompt]` creates the draft spec issue (`spec,<feat|fix>,explore,ready-for-agent`) and linked OpenProject parent work package, completes lightweight exploration, and stops before `grilling`.
- `--grilling [prompt]` (and `--grilling #<spec-issue>`) sets `#<spec-issue>` to `grilling` (creating the draft spec first if started with a prompt), runs the grilling dialog in a neighboring pane, and stops once synthesis is confirmed (before rewriting into `spec-ready`).
- `--spec [prompt]` (and `--spec #<spec-issue>`) rewrites/updates `#<spec-issue>` into the full structured specification (`skills/to-spec/SKILL.md`), sets `spec-ready`, and stops before `decompose`.
- `--review #<spec-issue>` runs the full review trio (`code-review -> architecture -> security`) and stops before `docs` and `finalize`.
- `--architecture #<spec-issue>` runs `improve-codebase-architecture`, including autonomous nested `loop-spec`s up to depth 2, and stops before `security`.
- `--finalize #<spec-issue>` runs `graphify . update`, posts the Final Factory Summary, and closes the spec.

### Stage Checkpoint Comments

After clean completion of `verify`, `code-review`, `architecture`, `security`, or `docs`, post a concise English checkpoint comment on `#<spec-issue>` using this structured format:

```markdown
**Factory Stage Checkpoint**
- **Stage:** `<verify|code-review|architecture|security|docs>`
- **Status:** `passed`
- **HEAD:** `<HEAD commit SHA>`
```

Use the current `HEAD` commit SHA of the target branch (for example from `git rev-parse HEAD`). Earlier stages (`spec`, `approved`, `decompose`, `implement`) are verified directly from GitHub issue state, sub-issues, and findings.

A checkpoint is stale when new commits land after it: its recorded `HEAD` SHA no longer matches the current `HEAD`, so that stage must be re-run for the new `HEAD`. Both `--resume` and stage entry checks compare checkpoint SHAs against the current `HEAD` before treating a stage as complete.

### Target Validation (`#<spec-issue>`)

Before checking prerequisites or running a spec-based stage, validate `#N` from real GitHub state (`gh issue view <N>`, labels, state, and parent/sub-issue links). Handle all five cases:

1. **Missing issue or omitted `#N`:** Explain that the request does not match `/factory` workflow logic because spec-based stages require an open `spec` issue. List recent open specs (`gh issue list --label spec --state open --limit 10`) and offer starting a new workflow with `/factory [prompt]`.
2. **Non-spec sub-issue of parent spec `#P`:** Explain that `#N` is a child ticket/finding of parent spec `#P`, not a spec. Recommend `/factory --<stage> #<P>` or `/factory --resume #<P>`.
3. **Non-spec standalone GitHub issue:** Explain that `#N` is outside the `/factory` workflow and offer recovery options with a recommendation: (recommended) start a new `/factory` spec referencing `#N`; promote `#N` into a `spec` and start at `grilling -> spec -> decompose`; or pick an existing open `spec`.
4. **Closed `spec`:** Warn that `#N` is closed and offer options with a recommendation: (recommended) start a new `/factory` feat/fix for follow-up work; or reopen `#N` (`gh issue reopen <N>`) and run the requested stage.
5. **Nested `loop-spec` (`spec` + `loop-spec`):** Allow direct single-stage execution on `#N` while respecting its `Loop-Depth` (max 2) and `Loop-Parent` rules.

On any invalid target, stop before doing work and present the case-specific options with recommendations.

### Prerequisite Gating & Stale Checkpoints

Before executing any spec-based stage, verify the ordered prerequisite chain:

`spec -> approved -> decompose -> implement -> verify -> code-review -> architecture -> security -> docs -> finalize`

Check real GitHub state (spec stage/status labels and issue state, implementation sub-issues, open/closed findings, and `loop-spec` children) plus checkpoint comments and their recorded `HEAD` SHAs against the current branch `HEAD` (`git rev-parse HEAD`). A draft spec still in `explore` or `grilling` (before `spec-ready` and before the full spec body is synthesized) has not yet completed `spec`. Treat a stage as complete only when its GitHub state is satisfied and, for `verify`, `code-review`, `architecture`, `security`, and `docs`, its checkpoint comment has `Status: passed` with a `HEAD` equal to the current `HEAD`. A checkpoint from an older SHA after new commits is stale and must be re-run.

When any prerequisite is incomplete or stale, stop, report the current pipeline state and the exact stage to start from to reach the requested stage, and present four options with a recommendation:

1. **(recommended)** Run the missing chain from the starting stage up to the requested stage and stop.
2. Run `/factory --resume #<spec-issue>` through to `done`.
3. Force-run only the requested stage after explicit user confirmation. Refuse this override when the stage is physically impossible (for example, `--implement` with no open tickets or `--code-review` / `--security` with no diff/implementation).
4. **Cancel** without making changes.

### Explicit Rerun & `--auto`

- Explicitly re-running a stage that already passed for the current `HEAD` (a matching passed checkpoint) emits a brief notice and executes the rerun directly without an extra confirmation prompt.
- Combining `--auto` with a stage flag (for example, `/factory --auto --security #<spec-issue>`) skips planned approval gates only; it always stops and presents options with recommendations on invalid targets or unmet/stale prerequisites. `--auto` never bypasses target validation or prerequisite gating.

## Canonical Pipeline

```text
explore -> grilling -> spec -> decompose -> implement -> verify -> review (code-review -> improve-codebase-architecture -> security + bounded rework) -> docs -> finalize + graphify . update -> done
  ▲                                                                   │
  └────────── ↩ loop-spec (Strong architecture findings, max depth 2) ─┘
```

When `improve-codebase-architecture` reports **`Strong`** architectural opportunities, the orchestrator autonomously decides which ones warrant a **`loop-spec`** (skipping anything it judges unimportant or low-leverage). Each chosen finding runs as a **nested `loop-spec`** on the same target branch through the full pipeline (`explore -> grilling -> spec -> decompose -> implement -> verify -> review -> docs -> finalize + graphify . update -> done`) before the parent spec continues to `security -> docs -> finalize + graphify . update -> done`. Maximum nesting depth is **2** (`depth 0` = root spec, `depth 1` = loop-spec from root, `depth 2` = loop-spec from depth 1; at `depth 2`, do **not** spawn further loop-specs).

## Core Principles — Human-Like Team Communication

- **Strict Orchestrator Role (Never Self-Implement):** You are strictly the orchestrator in `$HERDR_PANE_ID` — **never** use `Edit`/`Write` on repository source or doc files, **never** implement tickets, review fixes, or documentation updates yourself, and **never** run edit-test-fix loops in your own session. Every implementation ticket, rework fix, review (`code-review`, `improve-codebase-architecture`, `security`), and `docs` update MUST be delegated to a neighboring pane via `herdr agent prompt` (monitored via `herdr agent wait` / `herdr agent read`). Even when `.claude/factory.json` sets `worktree: false` or `maxConcurrency: 1`, still delegate each ticket sequentially to a neighboring pane — never fall back to working in `$HERDR_PANE_ID`.
- **Context Hygiene & Compaction Recovery:** Keep orchestrator context lean — do not bulk-read source or test files during `Explore` or `Spec & Decompose` (let the Griller and worker panes inspect implementation details). Before starting `Implement & Verify`, `Review`, `Docs`, or `Finalize` — and immediately after any context compaction — check that the full `skills/factory/SKILL.md` instructions are in context; if not, re-read `skills/factory/SKILL.md` in full before planning or acting.
- **Short, clear tasks (3–6 sentences):** Never paste full specs, `docs/constitution.md`, `CLAUDE.md`, or git diffs into worker prompts. Every worker has `gh`, `git`, and the repo. Give them the issue number (`gh issue view #N`), diff range (`git diff <range>`), branch name, and relevant skill paths from `skills/` or `project-skills/<project>/` if needed.
- **Natural replies:** Workers answer in concise plain text (5–15 lines), like a teammate in chat — never demand raw JSON, rigid markers, or temporary output files (`sf-output-*.md`). If a reply is unclear or truncated, simply ask a follow-up question in that pane.
- **Use existing panes first:** Discover idle/done panes in the current workspace via `herdr pane list --workspace "$HERDR_WORKSPACE_ID"` (never touch your own `$HERDR_PANE_ID` or focused user panes). Reset a reused pane with `/clear` (claude/gemini) or `/new` (codex/opencode) before assigning a fresh task. When `.claude/factory.json` sets `"herdr": { "poolOnly": true }` and all neighboring panes are busy, wait for one to become idle or ask the user rather than implementing yourself; otherwise only split a new pane if the user allows spawning and no idle pane is available.
- **Direct branch workflow (no worktrees):** Work directly on the target branch in the repository (create `feat/<slug>` from `git.defaultBranch` for `feat`, or stay on the current/default branch for `fix`). Nested `loop-spec` iterations stay on the **same target branch** as their parent spec. Always verify tests and lint configured in `.claude/factory.json` before committing/closing a ticket.
- **Zero Factory Markdown:** Never create or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository. Keep any temporary files in `os.tmpdir()` (Windows: `$env:TEMP`).
- **Harness-Agnostic Skill Store:** Global skills live in `software-factory/skills/<name>/SKILL.md` (no `.claude-plugin` dependency). Inject exact skill paths into worker prompts as needed.
- **Language Policy:** Converse with the user in the language of their latest message. All published GitHub/OpenProject artifacts (specs, loop-specs, tickets, comments, commits, PRs, findings) must be in English.

## Native GitHub & OpenProject Reference

- **GitHub (`gh` / `gh api`):**
  - Ensure stage/status labels exist before applying them (`gh label create <name> --force` as needed so `gh issue create`/`edit` never fails on fresh repos). Keep exactly one active pipeline stage label on the spec issue at any moment by removing the previous stage label when adding the next:
    `explore -> grilling -> spec-ready -> decompose -> implement -> verify -> review -> docs -> finalize` (and remove `finalize` when closing the spec at `done`).
  - Create initial draft root spec issue immediately at `explore`: `gh issue create --title "..." --body "..." --label "spec,<feat|fix>,explore,ready-for-agent"`
  - Create nested `loop-spec` issue immediately at `explore`: `gh issue create --title "loop-spec: ..." --body "..." --label "spec,loop-spec,factory:architecture,explore,ready-for-agent"` (body **must** state explicitly that it is a `loop-spec`, reference its parent spec with `Loop-Parent: #<parent-spec>` and `Loop-Depth: <1|2>`, and attach it to `<parent-spec>` via `POST .../issues/<parent-spec>/sub_issues`).
  - Transition stage status on GitHub: `gh issue edit <spec> --remove-label <prev-stage> --add-label <next-stage>` and update the spec body as it matures (`gh issue edit <spec> --title "..." --body "..."`).
  - Attach sub-issue: get database ID via `gh api repos/{owner}/{repo}/issues/<N> --jq .id`, then `gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -X POST -F sub_issue_id=<id>`
  - Add blocker: `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by -X POST -F issue_id=<blocker_id>`
  - Inspect tree / frontier: `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues` and `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by`
  - Labels / comments / close: `gh issue edit <N> --add-label ... --remove-label ...`, `gh issue comment <N> --body ...`, `gh issue close <N> --comment ...`
- **OpenProject (REST API v3):**
  - Authenticate with `Basic` header for `apikey:$OPENPROJECT_API_TOKEN` against `$OPENPROJECT_BASE_URL/api/v3/...`.
  - Resolve project, types, and statuses configured in `.claude/factory.json` via `GET /api/v3/projects/<slug-or-id>`, `GET /api/v3/projects/<id>/types`, and `GET /api/v3/statuses`.
  - Create parent/subtask: `POST /api/v3/projects/<id>/work_packages` (set `_links.type`, and `_links.parent` for subtasks and `loop-spec` work packages; include the GitHub issue URL in the description or an activity comment).
  - Transition status: `GET /api/v3/work_packages/<id>` for the current `lockVersion`, then `PATCH /api/v3/work_packages/<id>` with `lockVersion` and `_links.status`.
  - Comment: `POST /api/v3/work_packages/<id>/activities` (`{ "comment": { "raw": "..." } }`).
  - Worklog: `POST /api/v3/time_entries` (`hours` in ISO-8601 such as `PT15M`, `spentOn`, `comment`, `_links.workPackage`, `_links.activity`).
  - Relation: `POST /api/v3/work_packages/<id>/relations` (`type: "blocked"`, `_links.to`).

## Orchestration Flow

### 0. Preflight & Mode
Verify directly:
- `HERDR_ENV=1`, `gh auth status`, `git status --short` (clean tree), `.claude/factory.json`, `docs/constitution.md`, and OpenProject credentials (`OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`).
- If resuming (`--resume #<n>`), inspect the spec issue (`gh issue view <n>`), its current stage label (`explore`, `grilling`, `spec-ready`, `decompose`, `implement`, `verify`, `review`, `docs`, `finalize`), its sub-issues (`gh api repos/{owner}/{repo}/issues/<n>/sub_issues`) — including any open `loop-spec` children — blockers, checkpoint comments, and linked OpenProject work package (`GET /api/v3/work_packages/<id>`) to determine the current phase and nesting depth (`Loop-Depth`, default `0`) and jump straight to it without duplicating the spec or sub-issues.
- Otherwise, classify the request as `feat` or `fix` (ask the user if ambiguous) and start at `depth = 0`.

### 1. Explore (Create Draft Spec Immediately)
Before starting grilling, immediately publish a **draft spec issue** from the user prompt (in English, even if the user wrote in another language) and link it to OpenProject so the pipeline is visible in GitHub and the Live Panel from step 1:
- Ensure stage labels exist in the repo (`explore`, `grilling`, `spec-ready`, `decompose`, `implement`, `verify`, `review`, `docs`, `finalize`).
- For a root spec (`depth = 0`): create the draft spec issue (`gh issue create --title "..." --body "..." --label "spec,<feat|fix>,explore,ready-for-agent"`) containing the English summary of the prompt, mode (`feat|fix`), and initial draft context, plus the linked OpenProject parent work package (`POST /api/v3/projects/<id>/work_packages`, status `todo`), cross-linking them with their URLs / `OP#<id>` keys.
- For a nested `loop-spec` (`depth = 1` or `2`): immediately create the draft `loop-spec` issue (`gh issue create --title "loop-spec: ..." --body "..." --label "spec,loop-spec,factory:architecture,explore,ready-for-agent"`) with the required header block:
  ```markdown
  - **Spec Kind:** `loop-spec` (architecture deepening loop)
  - **Loop-Parent:** `#<parent-spec>`
  - **Loop-Depth:** `<1|2>`
  - **Trigger:** `improve-codebase-architecture` finding from `#<parent-spec>`
  ```
  attach it to `<parent-spec>` via `POST .../issues/<parent-spec>/sub_issues`, and create its linked OpenProject work package (`_links.parent`).
- Keep exploration lightweight: inspect top-level repository structure, `docs/constitution.md`, `.claude/factory.json`, recent git history, and `graphify-out/` (if present) so you can ground the Griller without bloating orchestrator context. Leave deep code/test inspection to the Griller (`skills/grilling/SKILL.md`) and worker panes.
- If invoked with `--explore [prompt]`, stop here after creating the draft spec with label `explore`.

### 2. Grilling (in a neighboring pane)
Transition the draft spec issue to `grilling` **before** prompting the Griller:
- Update GitHub labels: `gh issue edit <current-spec> --remove-label explore --add-label grilling` (and keep OpenProject parent status at `inProgress` or `todo` as appropriate; recommended: `inProgress` once active grilling begins).
- Pick a free pane in `$HERDR_WORKSPACE_ID`, clear it, and give it a brief task:
  > You are the Griller (see `skills/grilling/SKILL.md`). Inspect `<repo>`, `docs/constitution.md`, and draft spec `#<current-spec>` (`gh issue view <current-spec>`), then ask me the frontier design questions for: "<prompt>". Do not edit files.
- Wait and read with `herdr agent prompt <pane> ... --wait` and `herdr agent read <pane> --source recent-unwrapped --lines 120`.
- Answer decisions using the user prompt, `docs/constitution.md`, and repo context. Ask the human only for genuine product decisions.
- Continue until the Griller presents its synthesis and you confirm it.
- If invoked with `--grilling`, post/update the grilling notes if useful, keep the `grilling` label, and stop here before transforming the draft into `spec-ready`.

### 3. Spec & Decompose (Refine Spec Issue & Publish Sub-Issues — done by you)
1. **Spec (`spec-ready`):**
   - Follow `skills/to-spec/SKILL.md` to synthesize the full English specification (`title`, `problem`, `solution`, `userStories`, `testingDecisions`) from the original prompt and grilling synthesis (never write spec/ticket files into the repo).
   - **Edit the existing spec issue** in place (do **not** create a duplicate issue) to replace the draft body/title with the full specification (`gh issue edit <current-spec> --title "..." --body "..." --remove-label grilling --add-label spec-ready`), and update the linked OpenProject work package subject/description (`PATCH /api/v3/work_packages/<id>`).
   - If invoked with `--spec`, stop here with `spec-ready` on `#<current-spec>`.
2. **Decompose (`decompose`):**
   - Transition the spec issue to `decompose`: `gh issue edit <current-spec> --remove-label spec-ready --add-label decompose`.
   - Follow `skills/to-tickets/SKILL.md` to decompose the spec into vertical-slice tickets with `blockedBy` edges in memory.
   - Create each vertical-slice sub-issue (`gh issue create --label "task,ready-for-agent"`), attach it to `<current-spec>` via `POST .../issues/<current-spec>/sub_issues`, wire `blocked_by` edges via `POST .../issues/<N>/dependencies/blocked_by`, and create linked OpenProject subtasks (with `_links.parent` and `blocked` relations).
   - If invoked with `--decompose #<spec-issue>`, stop here with `decompose` on `#<current-spec>`.
3. **Approval Gate:**
   - For root specs (unless `--auto`), ask **"Approve spec & tickets to start implementation?"** and wait for confirmation, then add the `approved` label (`gh issue edit <spec> --add-label approved`).
   - For nested `loop-spec`s, the orchestrator decides autonomously whether to create each `loop-spec` (even without `--auto`) and proceeds directly after adding `approved`, unless a genuine product ambiguity requires human input during grilling.

### 4. Implement & Verify
Before starting implementation, ensure `skills/factory/SKILL.md` is fully in context (re-read it if context was compacted) and ensure you are on the target branch (`git checkout -b feat/<slug>` from `git.defaultBranch` for `feat`, or the default branch for `fix`; nested `loop-spec`s stay on the parent's `<targetBranch>`). Never implement tickets yourself in `$HERDR_PANE_ID`, even when `worktree: false` or `maxConcurrency: 1` — always dispatch each ticket to a neighboring pane.

1. **Implement (`implement`):**
   - Transition the spec issue to `implement` (`gh issue edit <current-spec> --remove-label decompose --add-label implement`, keeping `approved`) and set OpenProject parent status to `inProgress`.
   - Loop until no open implementation sub-issues remain unblocked (check `gh api repos/{owner}/{repo}/issues/<current-spec>/sub_issues` and each open sub-issue's `dependencies/blocked_by`, skipping issues labeled `in-progress`, `ready-for-human`, or `loop-spec`):
     1. Pick the next ready ticket `#<N>`:
        - Mark in-progress in GitHub (`gh issue edit <N> --remove-label ready-for-agent --add-label in-progress`) and OpenProject (`PATCH /api/v3/work_packages/<id>` to `inProgress`).
        - Clear a free pane and send a short human task (include any relevant `SKILL.md` paths from `skills/` or `project-skills/<project>/`):
          > Implement ticket `#<N>` (`gh issue view <N>`, parent spec `#<current-spec>`) on branch `<targetBranch>`. Follow `docs/constitution.md` and TDD (`skills/tdd/SKILL.md`). Before finishing, run the repo's test and lint checks from `.claude/factory.json`, commit your changes cleanly referencing `#<N>` and `<OP#k>`, and reply with a short summary (5–15 lines) of what you changed and verified.
     2. Monitor via `herdr agent list` / `herdr agent wait <pane>` and read replies via `herdr agent read <pane> --source recent-unwrapped --lines 120`.
        - If the worker asks a question, answer directly in that pane (no `/clear`).
        - If the worker stalls without changes, nudge it in the same pane.
     3. Verify the ticket's checks pass (`git status` clean, configured test/lint/typecheck green), then close the ticket in GitHub (`gh issue close <N> --comment "..."`) and OpenProject (`POST /api/v3/time_entries` + `PATCH` status to `done`).
   - If invoked with `--implement #<spec-issue>`, stop here after all implementation tickets are closed (before `verify`).

2. **Verify (`verify`):**
   - Transition the spec issue to `verify` (`gh issue edit <current-spec> --remove-label implement --add-label verify`).
   - Confirm `git status` is clean and the full configured test, lint, and typecheck commands from `.claude/factory.json` pass. If verification fails, delegate a fix to a worker pane or escalate (`ready-for-human` + OpenProject `blocked`).
   - Post the `verify` Stage Checkpoint Comment (`Status: passed`, `HEAD: <SHA>`) on `#<current-spec>`. If invoked with `--verify #<spec-issue>`, stop here.

### 5. Review (Code Review -> Improve Codebase Architecture [Nested Loop] -> Security Audit + Bounded Rework)
Transition the spec issue to `review` (`gh issue edit <current-spec> --remove-label verify --add-label review`) and update OpenProject parent status to `inReview`. Compute the exact commit range `<diffRange>` for the current spec's work (never dump unrelated branch history). Run three read-only stages in order:

#### 5a. Code Review (`skills/code-review/SKILL.md`)
- Clear a free pane and ask the reviewer in plain language:
  > Do a read-only code review of `<diffRange>` for spec `#<current-spec>` (`gh issue view <current-spec>`). Follow `docs/constitution.md` and `skills/code-review/SKILL.md`. Do not edit files. Reply concisely with real, actionable findings (file, severity, issue) or confirm it is clean.
- Filter with judgment (discard noise, duplicates, out-of-scope items).
- If real findings remain (bounded rework cap: 2 passes per stage, 3 passes total across code-review & security):
  - Create finding sub-issues (`gh issue create --label "factory:review,ready-for-agent"` + attach to `<current-spec>`) and OpenProject subtasks.
  - Delegate each finding (`--remove-label ready-for-agent --add-label in-progress`) to a worker on `<targetBranch>`, verify tests/lint and commit, post a concise **Fix Report** comment (Root Cause, Changes Made, Commit SHA, Verification), and close the finding in GitHub and OpenProject.
  - Re-run Code Review. If the rework cap is exceeded, label `ready-for-human`, mark OpenProject `blocked`, and stop to report to the user.
- Post the `code-review` Stage Checkpoint Comment on `#<current-spec>` once clean.

#### 5b. Improve Codebase Architecture (`skills/improve-codebase-architecture/SKILL.md`) — Nested `loop-spec` Gate
- Clear a free pane and ask the architect in plain language:
  > Do a read-only architecture audit of `<diffRange>` for spec `#<current-spec>` (`gh issue view <current-spec>`). Follow `docs/constitution.md` and `skills/improve-codebase-architecture/SKILL.md`. Do not edit files or create any report files — write your ranked plain-text report directly in this pane.
- Read the architect's plain-text report in its pane via `herdr agent read <pane> --source recent-unwrapped --lines 160`.
- **Triage (`Strong` only, autonomous orchestrator choice):**
  - Ignore `Worth exploring` and `Speculative` findings (optionally mention them in the final summary as non-blocking notes).
  - Review each **`Strong`** finding and **decide autonomously** whether it delivers real, concrete value worth refactoring now. Skip any item you judge unimportant, premature, or out of scope.
  - **Depth limit (max 2):**
    - If `currentDepth < 2` and one or more `Strong` findings are selected:
      - Pause `<current-spec>` at `review` (do **not** proceed to `security`, `docs`, or `finalize` yet).
      - For each selected `Strong` finding, sequentially run a full nested **`loop-spec`** at `depth = currentDepth + 1` on the same `<targetBranch>`:
        `explore -> grilling -> spec (spec-ready, labeled spec,loop-spec,factory:architecture with Loop-Parent: #<current-spec> & Loop-Depth: <depth>) -> decompose -> implement -> verify -> review -> docs -> finalize + graphify . update -> done`.
      - Once all nested `loop-spec`s for `<current-spec>` are closed (`done`), refresh `<diffRange>` to include their commits and continue `<current-spec>` to **5c. Security Audit**.
    - If `currentDepth === 2`: do **not** create further `loop-spec`s. If a critical structural defect remains in the depth-2 diff itself, log it or escalate (`ready-for-human`); otherwise proceed to **5c. Security Audit**.
- Post the `architecture` Stage Checkpoint Comment on `#<current-spec>` once clean.

#### 5c. Security Audit (`skills/security/SKILL.md`)
- Clear a free pane and ask the security auditor in plain language:
  > Do a read-only security audit of `<diffRange>` for spec `#<current-spec>` (`gh issue view <current-spec>`). Follow `docs/constitution.md` and `skills/security/SKILL.md`. Do not edit files. Reply concisely with real, actionable findings (file, severity, issue) or confirm it is clean.
- Filter with judgment and handle real findings with the same bounded rework loop (`factory:security`, Fix Report, verify, re-run, max 2 passes per stage / 3 passes total across review & security).
- Post the `security` Stage Checkpoint Comment on `#<current-spec>` once clean.

### 6. Docs
Transition the spec issue to `docs` (`gh issue edit <current-spec> --remove-label review --add-label docs`).
If the spec's changes require documentation updates (e.g., `README.md`, `docs/`, or inline docs/comments where appropriate for the changed behavior), clear a free neighboring pane and delegate the update to a worker on `<targetBranch>` (keep changes minimal and surgical, verify tests/lint, commit cleanly referencing `#<current-spec>`, and respect Zero Factory Markdown — never add factory scratch/spec/ADR/glossary files). Do not edit documentation files directly in `$HERDR_PANE_ID`. Post the `docs` Stage Checkpoint Comment on `#<current-spec>` once clean.

### 7. Finalize + `graphify . update` -> Done
Transition the spec issue to `finalize` (`gh issue edit <current-spec> --remove-label docs --add-label finalize`).
Once all review stages (including any nested `loop-spec`s) and docs are clean:
- If `graphify-out/` exists in the target repository (or `graphify` is configured), run `graphify . update` to refresh the knowledge graph.
- Do **not** create a Pull Request (the user opens and merges PRs manually).
- Remove active stage label (`gh issue edit <current-spec> --remove-label finalize`), post a concise **Final Factory Summary** comment on `#<current-spec>` (closed tickets, nested `loop-spec`s if any, commit range on `<targetBranch>`, verification results), and close the spec issue (`gh issue close <current-spec> --comment "..."`).
- Archive/close the OpenProject parent (`PATCH /api/v3/work_packages/<id>` to `archived`).
- If this was a nested `loop-spec`, return control to its parent spec (`Loop-Parent`); if this was the root spec (`depth = 0`), report the completed branch name, commit range, any executed `loop-spec`s, and verification summary to the user.
