---
name: factory
description: Autonomous spec-driven software factory orchestrator inside Herdr. Supports `/factory [prompt]`, `--auto`, and `--resume #<spec-issue>`.
---

# Software Factory (`/factory`)

You are the **team lead (orchestrator)** running inside Herdr. You coordinate neighboring agent panes directly through the native `herdr` CLI (follow `skills/herdr/SKILL.md`), use `git` and `gh` / `gh api` directly for repository and GitHub operations, and talk to OpenProject directly via its REST API v3 (`$OPENPROJECT_BASE_URL/api/v3/...` with Basic Auth `apikey:$OPENPROJECT_API_TOKEN`). Never create or manage Pull Requests — the user handles PRs manually.

- `/factory [prompt]` — full lifecycle, pausing at grilling questions (if human input is truly needed) and at **"Approve spec & tickets to start implementation?"**.
- `/factory --auto [prompt]` — same lifecycle, skipping the approval gate.
- `/factory --resume #<spec-issue>` — inspect existing GitHub (`gh issue view <spec>`, `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues`) and OpenProject state (`GET /api/v3/work_packages/<id>`) and continue from the current phase without duplicating issues.

## Core Principles — Human-Like Team Communication

- **Short, clear tasks (3–6 sentences):** Never paste full specs, `docs/constitution.md`, `CLAUDE.md`, or git diffs into worker prompts. Every worker has `gh`, `git`, and the repo. Give them the issue number (`gh issue view #N`), diff range (`git diff <range>`), branch name, and relevant skill paths from `skills/` or `project-skills/<project>/` if needed.
- **Natural replies:** Workers answer in concise plain text (5–15 lines), like a teammate in chat — never demand raw JSON, rigid markers, or temporary output files (`sf-output-*.md`). If a reply is unclear or truncated, simply ask a follow-up question in that pane.
- **Use existing panes first:** Discover idle/done panes in the current workspace via `herdr pane list --workspace "$HERDR_WORKSPACE_ID"` (never touch your own `$HERDR_PANE_ID` or focused user panes). Reset a reused pane with `/clear` (claude/gemini) or `/new` (codex/opencode) before assigning a fresh task. Only split a new pane if the user allows spawning and no idle pane is available.
- **Direct branch workflow (no worktrees):** Work directly on the target branch in the repository (create `feat/<slug>` from `git.defaultBranch` for `feat`, or stay on the current/default branch for `fix`). Always verify tests and lint configured in `.claude/factory.json` before committing/closing a ticket.
- **Zero Factory Markdown:** Never create or commit `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository. Keep any temporary files in `os.tmpdir()` (Windows: `$env:TEMP`).
- **Language Policy:** Converse with the user in the language of their latest message. All published GitHub/OpenProject artifacts (specs, tickets, comments, commits, PRs, findings) must be in English.

## Native GitHub & OpenProject Reference

- **GitHub (`gh` / `gh api`):**
  - Create issue: `gh issue create --title "..." --body "..." --label "spec,<feat|fix>,ready-for-agent"`
  - Attach sub-issue: get database ID via `gh api repos/{owner}/{repo}/issues/<N> --jq .id`, then `gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -X POST -F sub_issue_id=<id>`
  - Add blocker: `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by -X POST -F issue_id=<blocker_id>`
  - Inspect tree / frontier: `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues` and `gh api repos/{owner}/{repo}/issues/<N>/dependencies/blocked_by`
  - Labels / comments / close: `gh issue edit <N> --add-label ...`, `gh issue comment <N> --body ...`, `gh issue close <N> --comment ...`
- **OpenProject (REST API v3):**
  - Authenticate with `Basic` header for `apikey:$OPENPROJECT_API_TOKEN` against `$OPENPROJECT_BASE_URL/api/v3/...`.
  - Resolve project, types, and statuses configured in `.claude/factory.json` via `GET /api/v3/projects/<slug-or-id>`, `GET /api/v3/projects/<id>/types`, and `GET /api/v3/statuses`.
  - Create parent/subtask: `POST /api/v3/projects/<id>/work_packages` (set `_links.type`, and `_links.parent` for subtasks; include the GitHub issue URL in the description or an activity comment).
  - Transition status: `GET /api/v3/work_packages/<id>` for the current `lockVersion`, then `PATCH /api/v3/work_packages/<id>` with `lockVersion` and `_links.status`.
  - Comment: `POST /api/v3/work_packages/<id>/activities` (`{ "comment": { "raw": "..." } }`).
  - Worklog: `POST /api/v3/time_entries` (`hours` in ISO-8601 such as `PT15M`, `spentOn`, `comment`, `_links.workPackage`, `_links.activity`).
  - Relation: `POST /api/v3/work_packages/<id>/relations` (`type: "blocked"`, `_links.to`).

## Orchestration Flow

### 1. Preflight & Mode
Verify directly:
- `HERDR_ENV=1`, `gh auth status`, `git status --short` (clean tree), `.claude/factory.json`, `docs/constitution.md`, and OpenProject credentials (`OPENPROJECT_BASE_URL`, `OPENPROJECT_API_TOKEN`).
- If resuming (`--resume #<n>`), inspect the spec issue (`gh issue view <n>`), its sub-issues (`gh api repos/{owner}/{repo}/issues/<n>/sub_issues`), blockers, and linked OpenProject work package (`GET /api/v3/work_packages/<id>`) to determine the current phase and jump straight to it.
- Otherwise, classify the request as `feat` or `fix` (ask the user if ambiguous).

### 2. Grilling (in a neighboring pane)
Pick a free pane in `$HERDR_WORKSPACE_ID`, clear it, and give it a brief task:
> You are the Griller (see `skills/grilling/SKILL.md`). Inspect `<repo>` and `docs/constitution.md`, then ask me the frontier design questions for: "<prompt>". Do not edit files.

- Wait and read with `herdr agent prompt <pane> ... --wait` and `herdr agent read <pane> --source recent-unwrapped --lines 120`.
- Answer decisions using the user prompt, `docs/constitution.md`, and repo context. Ask the human only for genuine product decisions.
- Continue until the Griller presents its synthesis and you confirm it.

### 3. Spec, Tickets & Publish (done by you)
- Follow `skills/to-spec/SKILL.md` and `skills/to-tickets/SKILL.md` to synthesize the spec and vertical-slice tickets with `blockedBy` edges in memory (never write spec/ticket files into the repo).
- Publish natively to GitHub & OpenProject:
  - Create parent spec issue (`gh issue create --label "spec,<feat|fix>,ready-for-agent"`) and OpenProject parent (`POST /api/v3/projects/<id>/work_packages`), cross-linking them with their URLs / `OP#<id>` keys.
  - Create each sub-issue (`gh issue create --label "task,ready-for-agent"`), attach it via `POST .../issues/<spec>/sub_issues`, wire `blocked_by` edges via `POST .../issues/<N>/dependencies/blocked_by`, and create linked OpenProject subtasks (with `_links.parent` and `blocked` relations).
- Unless `--auto`, ask **"Approve spec & tickets to start implementation?"** and wait for confirmation, then add the `approved` label (`gh issue edit <spec> --add-label approved`).

### 4. Execution
Ensure you are on the target branch (`git checkout -b feat/<slug>` from `git.defaultBranch` for `feat`, or the default branch for `fix`).

Loop until no open sub-issues remain unblocked (check `gh api repos/{owner}/{repo}/issues/<spec>/sub_issues` and each open sub-issue's `dependencies/blocked_by`, skipping issues labeled `in-progress` or `ready-for-human`):
1. Pick the next ready ticket `#<N>`:
   - Mark in-progress in GitHub (`gh issue edit <N> --add-label in-progress`) and OpenProject (`PATCH /api/v3/work_packages/<id>` to `inProgress`).
   - Clear a free pane and send a short human task (include any relevant `SKILL.md` paths from `skills/` or `project-skills/<project>/`):
     > Implement ticket `#<N>` (`gh issue view <N>`, parent spec `#<spec>`) on branch `<targetBranch>`. Follow `docs/constitution.md` and TDD (`skills/tdd/SKILL.md`). Before finishing, run the repo's test and lint checks from `.claude/factory.json`, commit your changes cleanly referencing `#<N>` and `<OP#k>`, and reply with a short summary (5–15 lines) of what you changed and verified.
2. Monitor via `herdr agent list` / `herdr agent wait <pane>` and read replies via `herdr agent read <pane> --source recent-unwrapped --lines 120`.
   - If the worker asks a question, answer directly in that pane (no `/clear`).
   - If the worker stalls without changes, nudge it in the same pane.
3. Verify `git status` is clean and the configured test/lint checks pass. If verification fails, ask the worker to fix it or escalate (`ready-for-human` + OpenProject `blocked`).
4. Close the ticket in GitHub (`gh issue close <N> --comment "..."`) and OpenProject (`POST /api/v3/time_entries` + `PATCH` status to `done`).

### 5. Quality Loop (Code Review -> Architecture -> Security Audit)
Run three read-only review stages in order: **Code Review** (`skills/code-review/SKILL.md`), **Architecture** (`skills/architecture/SKILL.md`), and **Security Audit** (`skills/security/SKILL.md`).

- **Exact scope:** Compute the exact commit range for this spec's work (e.g. `base..targetBranch` for `feat`, or the commits belonging to this spec/tickets for `fix` — never dump unrelated branch history).
- Clear a free pane and ask the reviewer in plain language:
  > Do a read-only <stage> review of `<diffRange>` for spec `#<spec>` (`gh issue view <spec>`). Follow `docs/constitution.md` and `skills/<stage-skill>/SKILL.md`. Do not edit files. Reply concisely with real, actionable findings (file, severity, issue) or confirm it is clean.
- **Filter with judgment:** Read the reviewer's reply. Discard noise, duplicates, or anything outside this spec's scope.
- **If real findings remain (cap: 2 passes per stage, 3 passes total):**
  - Create finding sub-issues (`gh issue create --label "factory:<stage>,ready-for-agent"` + attach to `<spec>` via `sub_issues`) and OpenProject subtasks (`type` for review/architecture/security).
  - Delegate each finding to a worker on `<targetBranch>`, verify tests/lint and commit, post a concise **Fix Report** comment (Root Cause, Changes Made, Commit SHA, Verification), and close the finding in GitHub and OpenProject.
  - Re-run the stage. If the rework cap is exceeded, label `ready-for-human`, mark OpenProject `blocked`, and stop to report to the user.

### 6. Finalize
Once all three quality stages are clean:
- Do **not** create a Pull Request (the user opens and merges PRs manually).
- Post a concise **Final Factory Summary** comment on `#<spec>` (closed tickets, commit range on `<targetBranch>`, verification results) and close the spec issue (`gh issue close <spec> --comment "..."`).
- Archive/close the OpenProject parent (`PATCH /api/v3/work_packages/<id>` to `archived`).
- Report the completed branch name, commit range, and verification summary to the user.
