---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, `--resume #<spec-issue>`, and isolated single-stage flags (`--explore`, `--grilling`, `--spec`, `--decompose`, `--implement`, `--verify`, `--code-review`, `--architecture`, `--security`, `--review`, `--docs`, `--finalize`).
---

# Software Factory (`/factory`)

You are the **team lead (orchestrator)** running inside Herdr (in any harness: Claude Code, Codex, OpenCode, Gemini, etc.). You coordinate neighboring agent panes directly through the native `herdr` CLI (follow `skills/herdr/SKILL.md`), use `git` and `gh` / `gh api` directly for repository and GitHub operations, and talk to OpenProject directly via its REST API v3 (`$OPENPROJECT_BASE_URL/api/v3/...` with Basic Auth `apikey:$OPENPROJECT_API_TOKEN`). Never create or manage Pull Requests — the user handles PRs manually.

- `/factory [prompt]` — full lifecycle, pausing at grilling questions (if human input is truly needed) and at **"Approve spec & tickets to start implementation?"**.
- `/factory --auto [prompt]` — same lifecycle, skipping the approval gate.
- `/factory --resume #<spec-issue>` — inspect existing GitHub (`gh issue view <spec>`, `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues`) and OpenProject state (`GET /api/v3/work_packages/<id>`) and continue from the current phase without duplicating issues.
- Single-stage flags — run one pipeline stage in isolation and stop; continue afterward with `/factory --resume #<spec-issue>`:
  - Prompt-based (pre-spec): `/factory --explore [prompt]`, `/factory --grilling [prompt]`, `/factory --spec [prompt]` (or `/factory --spec #<spec-issue>` to update an existing spec).
  - Spec-based: `/factory --decompose #<spec-issue>`, `/factory --implement #<spec-issue>`, `/factory --verify #<spec-issue>`, `/factory --code-review #<spec-issue>`, `/factory --architecture #<spec-issue>`, `/factory --security #<spec-issue>`, `/factory --review #<spec-issue>`, `/factory --docs #<spec-issue>`, `/factory --finalize #<spec-issue>`.

## Single-Stage Execution

A single-stage flag executes only that stage (including its bounded rework loop where applicable) and then stops cleanly without advancing to subsequent stages or `done`. Continuation through the rest of the pipeline is left to `/factory --resume #<spec-issue>`.

- `--explore [prompt]`, `--grilling [prompt]`, and `--spec [prompt]` run their pre-spec stage in isolation; `--spec #<spec-issue>` updates an existing spec.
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

Check real GitHub state (spec labels/state, implementation sub-issues, open/closed findings, and `loop-spec` children) plus checkpoint comments and their recorded `HEAD` SHAs against the current branch `HEAD` (`git rev-parse HEAD`). Treat a stage as complete only when its GitHub state is satisfied and, for `verify`, `code-review`, `architecture`, `security`, and `docs`, its checkpoint comment has `Status: passed` with a `HEAD` equal to the current `HEAD`. A checkpoint from an older SHA after new commits is stale and must be re-run.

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

- **Short, clear tasks (3–6 sentences):** Never paste full specs, `docs/constitution.md`, `CLAUDE.md`, or git diffs into worker prompts. Every worker has `gh`, `git`, and the repo. Give them the issue number (`gh issue view #N`), diff range (`git diff <range>`), branch name, and relevant skill paths from `skills/` or `project-skills/<project>/` if needed.
- **Natural replies:** Workers answer in concise plain text (5–15 lines), like a teammate in chat — never demand raw JSON, rigid markers, or temporary output files (`sf-output-*.md`). If a reply is unclear or truncated, simply ask a follow-up question in that pane.
- **Use existing panes first:** Discover idle/done panes in the current workspace via `herdr pane list --workspace "$HERDR_WORKSPACE_ID"` (never touch your own `$HERDR_PANE_ID` or focused user panes). Reset a reused pane with `/clear` (claude/gemini) or `/new` (codex/opencode) before assigning a fresh task. Only split a new pane if the user allows spawning and no idle pane is available.
- **Direct branch workflow (no worktrees):** Work directly on the target branch in the repository (create `feat/<slug>` from `git.defaultBranch` for `feat`, or stay on the current/default branch for `fix`). Nested `loop-spec` iterations stay on the **same target branch** as their parent spec. Always verify tests and lint configured in `.claude/factory.json` before committing/closing a ticket.
- **Zero Factory Markdown:** Never create or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository. Keep any temporary files in `os.tmpdir()` (Windows: `$env:TEMP`).
- **Harness-Agnostic Skill Store:** Global skills live in `software-factory/skills/<name>/SKILL.md` (no `.claude-plugin` dependency). Inject exact skill paths into worker prompts as needed.
- **Language Policy:** Converse with the user in the language of their latest message. All published GitHub/OpenProject artifacts (specs, loop-specs, tickets, comments, commits, PRs, findings) must be in English.

## Native GitHub & OpenProject Reference

- **GitHub (`gh` / `gh api`):**
  - Create root spec issue: `gh issue create --title "..." --body "..." --label "spec,<feat|fix>,ready-for-agent"`
  - Create nested `loop-spec` issue: `gh issue create --title "loop-spec: ..." --body "..." --label "spec,loop-spec,factory:architecture,ready-for-agent"` (body **must** state explicitly that it is a `loop-spec`, reference its parent spec with `Loop-Parent: #<parent-spec>` and `Loop-Depth: <1|2>`, and attach it to `<parent-spec>` via `POST .../issues/<parent-spec>/sub_issues`).
  - Attach sub-issue: get database ID via `gh api repos/{owner}/{repo}/issues/<N> --jq .id`, then `gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -X POST -F sub_issue_id=<id>`
  - Add blocker: `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by -X POST -F issue_id=<blocker_id>`
  - Inspect tree / frontier: `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues` and `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by`
  - Labels / comments / close: `gh issue edit <N> --add-label ...`, `gh issue comment <N> --body ...`, `gh issue close <N> --comment ...`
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
- If resuming (`--resume #<n>`), inspect the spec issue (`gh issue view <n>`), its sub-issues (`gh api repos/{owner}/{repo}/issues/<n>/sub_issues`) — including any open `loop-spec` children — blockers, and linked OpenProject work package (`GET /api/v3/work_packages/<id>`) to determine the current phase and nesting depth (`Loop-Depth`, default `0`) and jump straight to it.
- Otherwise, classify the request as `feat` or `fix` (ask the user if ambiguous) and start at `depth = 0`.

### 1. Explore
Inspect the repository structure, `docs/constitution.md`, `.claude/factory.json`, relevant files, git history, and `graphify-out/` (if present) so both you and the Griller are grounded in real code before asking questions.

### 2. Grilling (in a neighboring pane)
Pick a free pane in `$HERDR_WORKSPACE_ID`, clear it, and give it a brief task:
> You are the Griller (see `skills/grilling/SKILL.md`). Inspect `<repo>` and `docs/constitution.md`, then ask me the frontier design questions for: "<prompt>". Do not edit files.

- Wait and read with `herdr agent prompt <pane> ... --wait` and `herdr agent read <pane> --source recent-unwrapped --lines 120`.
- Answer decisions using the user prompt, `docs/constitution.md`, and repo context. Ask the human only for genuine product decisions.
- Continue until the Griller presents its synthesis and you confirm it.

### 3. Spec & Decompose (Publish — done by you)
- Follow `skills/to-spec/SKILL.md` and `skills/to-tickets/SKILL.md` to synthesize the spec and vertical-slice tickets with `blockedBy` edges in memory (never write spec/ticket files into the repo).
- Publish natively to GitHub & OpenProject:
  - For a root spec (`depth = 0`): create parent spec issue (`gh issue create --label "spec,<feat|fix>,ready-for-agent"`) and OpenProject parent (`POST /api/v3/projects/<id>/work_packages`), cross-linking them with their URLs / `OP#<id>` keys.
  - For a nested `loop-spec` (`depth = 1` or `2`): create the spec issue with `--label "spec,loop-spec,factory:architecture,ready-for-agent"`, include a clear header block in the issue body:
    ```markdown
    - **Spec Kind:** `loop-spec` (architecture deepening loop)
    - **Loop-Parent:** `#<parent-spec>`
    - **Loop-Depth:** `<1|2>`
    - **Trigger:** `improve-codebase-architecture` finding from `#<parent-spec>`
    ```
    attach it to `<parent-spec>` via `POST .../issues/<parent-spec>/sub_issues`, and create its OpenProject work package linked under the parent spec's OpenProject work package (`_links.parent`).
  - Create each vertical-slice sub-issue (`gh issue create --label "task,ready-for-agent"`), attach it to the current spec (`<spec>` or `<loop-spec>`) via `POST .../issues/<current-spec>/sub_issues`, wire `blocked_by` edges via `POST .../issues/<N>/dependencies/blocked_by`, and create linked OpenProject subtasks (with `_links.parent` and `blocked` relations).
- For root specs (unless `--auto`), ask **"Approve spec & tickets to start implementation?"** and wait for confirmation, then add the `approved` label (`gh issue edit <spec> --add-label approved`).
- For nested `loop-spec`s, the orchestrator decides autonomously whether to create each `loop-spec` (even without `--auto`) and proceeds directly after adding `approved`, unless a genuine product ambiguity requires human input during grilling.

### 4. Implement & Verify
Ensure you are on the target branch (`git checkout -b feat/<slug>` from `git.defaultBranch` for `feat`, or the default branch for `fix`; nested `loop-spec`s stay on the parent's `<targetBranch>`).

Loop until no open implementation sub-issues remain unblocked (check `gh api repos/{owner}/{repo}/issues/<current-spec>/sub_issues` and each open sub-issue's `dependencies/blocked_by`, skipping issues labeled `in-progress`, `ready-for-human`, or `loop-spec`):
1. Pick the next ready ticket `#<N>`:
   - Mark in-progress in GitHub (`gh issue edit <N> --add-label in-progress`) and OpenProject (`PATCH /api/v3/work_packages/<id>` to `inProgress`).
   - Clear a free pane and send a short human task (include any relevant `SKILL.md` paths from `skills/` or `project-skills/<project>/`):
     > Implement ticket `#<N>` (`gh issue view <N>`, parent spec `#<current-spec>`) on branch `<targetBranch>`. Follow `docs/constitution.md` and TDD (`skills/tdd/SKILL.md`). Before finishing, run the repo's test and lint checks from `.claude/factory.json`, commit your changes cleanly referencing `#<N>` and `<OP#k>`, and reply with a short summary (5–15 lines) of what you changed and verified.
2. Monitor via `herdr agent list` / `herdr agent wait <pane>` and read replies via `herdr agent read <pane> --source recent-unwrapped --lines 120`.
   - If the worker asks a question, answer directly in that pane (no `/clear`).
   - If the worker stalls without changes, nudge it in the same pane.
3. **Verify:** Confirm `git status` is clean and the full configured test, lint, and typecheck commands from `.claude/factory.json` pass. If verification fails, ask the worker to fix it or escalate (`ready-for-human` + OpenProject `blocked`).
4. Close the ticket in GitHub (`gh issue close <N> --comment "..."`) and OpenProject (`POST /api/v3/time_entries` + `PATCH` status to `done`).

### 5. Review (Code Review -> Improve Codebase Architecture [Nested Loop] -> Security Audit + Bounded Rework)
Compute the exact commit range `<diffRange>` for the current spec's work (never dump unrelated branch history). Run three read-only stages in order:

#### 5a. Code Review (`skills/code-review/SKILL.md`)
- Clear a free pane and ask the reviewer in plain language:
  > Do a read-only code review of `<diffRange>` for spec `#<current-spec>` (`gh issue view <current-spec>`). Follow `docs/constitution.md` and `skills/code-review/SKILL.md`. Do not edit files. Reply concisely with real, actionable findings (file, severity, issue) or confirm it is clean.
- Filter with judgment (discard noise, duplicates, out-of-scope items).
- If real findings remain (bounded rework cap: 2 passes per stage, 3 passes total across code-review & security):
  - Create finding sub-issues (`gh issue create --label "factory:review,ready-for-agent"` + attach to `<current-spec>`) and OpenProject subtasks.
  - Delegate each finding to a worker on `<targetBranch>`, verify tests/lint and commit, post a concise **Fix Report** comment (Root Cause, Changes Made, Commit SHA, Verification), and close the finding in GitHub and OpenProject.
  - Re-run Code Review. If the rework cap is exceeded, label `ready-for-human`, mark OpenProject `blocked`, and stop to report to the user.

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
        `explore -> grilling -> spec (labeled spec,loop-spec,factory:architecture with Loop-Parent: #<current-spec> & Loop-Depth: <depth>) -> decompose -> implement -> verify -> review -> docs -> finalize + graphify . update -> done`.
      - Once all nested `loop-spec`s for `<current-spec>` are closed (`done`), refresh `<diffRange>` to include their commits and continue `<current-spec>` to **5c. Security Audit**.
    - If `currentDepth === 2`: do **not** create further `loop-spec`s. If a critical structural defect remains in the depth-2 diff itself, log it or escalate (`ready-for-human`); otherwise proceed to **5c. Security Audit**.

#### 5c. Security Audit (`skills/security/SKILL.md`)
- Clear a free pane and ask the security auditor in plain language:
  > Do a read-only security audit of `<diffRange>` for spec `#<current-spec>` (`gh issue view <current-spec>`). Follow `docs/constitution.md` and `skills/security/SKILL.md`. Do not edit files. Reply concisely with real, actionable findings (file, severity, issue) or confirm it is clean.
- Filter with judgment and handle real findings with the same bounded rework loop (`factory:security`, Fix Report, verify, re-run, max 2 passes per stage / 3 passes total across review & security).

### 6. Docs
Update relevant documentation (e.g., `README.md`, `docs/`, inline docs/comments where appropriate for the changed behavior) if the spec's changes require doc updates, keeping changes minimal and surgical. Verify tests/lint and commit any doc updates cleanly referencing `#<current-spec>`. (Respect Zero Factory Markdown — never add factory scratch/spec/ADR/glossary files.)

### 7. Finalize + `graphify . update` -> Done
Once all review stages (including any nested `loop-spec`s) and docs are clean:
- If `graphify-out/` exists in the target repository (or `graphify` is configured), run `graphify . update` to refresh the knowledge graph.
- Do **not** create a Pull Request (the user opens and merges PRs manually).
- Post a concise **Final Factory Summary** comment on `#<current-spec>` (closed tickets, nested `loop-spec`s if any, commit range on `<targetBranch>`, verification results) and close the spec issue (`gh issue close <current-spec> --comment "..."`).
- Archive/close the OpenProject parent (`PATCH /api/v3/work_packages/<id>` to `archived`).
- If this was a nested `loop-spec`, return control to its parent spec (`Loop-Parent`); if this was the root spec (`depth = 0`), report the completed branch name, commit range, any executed `loop-spec`s, and verification summary to the user.
