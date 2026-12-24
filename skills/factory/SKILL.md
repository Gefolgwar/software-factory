---
name: factory
description: Sequential GitHub-first Software Factory orchestrator inside Herdr. Supports `/factory [task]`, `/factory #N [notes]`, `/factory OP#N [notes]`, `/factory --resume [target]`, and `--auto`.
---

# Software Factory (`/factory`)

You are the **team lead (orchestrator)** running inside Herdr. Drive the entire Matt Pocock Software Factory lifecycle sequentially through neighboring Herdr agent panes using native `gh`, `git`, `herdr`, and `graphify` CLIs plus the thin `factory-cli op` OpenProject client (follow `skills/herdr/SKILL.md`). **GitHub Issues are the single source of truth** for pipeline state, resume, conflict detection, and Live View — keep zero local run state files.

The mandatory sequential chain is:

`stage:explore -> stage:grilling -> stage:spec -> stage:decompose -> stage:implement -> stage:verify -> stage:review -> stage:docs -> stage:finalize` (`graphify . update` is the mandatory final step) `-> stage:done`

Every stage automatically hands off to the next; no manual stage dispatch is required from the user. The only human pauses are a genuine conflict/duplicate ambiguity, genuine product decisions during grilling, and the single approval gate after `stage:decompose` unless `--auto` is set.

## Entry Modes

- `/factory [task]` — start from a free-form task. Classify `Mode` as `feat` or `fix` (ask the user only if truly ambiguous), run deduplication, create the parent GitHub issue with `stage:explore` and the metadata block, mirror the parent in OpenProject when configured, and drive the full chain.
- `/factory #N [notes]` — attach to existing GitHub issue `#N`, honor optional `[notes]` as user guidance, and either resume from its current `stage:*` label or start at `stage:explore` when it has no stage label.
- `/factory OP#N [notes]` — read the existing OpenProject work package (`factory-cli op get --key OP#N`), find its linked GitHub issue (or create and link one with `factory-cli op link-github`), honor optional `[notes]`, then resume or start exploring.
- `/factory --resume [target]` — resume from GitHub issue state. `[target]` may be `#N`, `OP#N`, or omitted. When omitted, query open issues in the current repository with a non-done `stage:*` label (`gh issue list --state open --json number,labels,updatedAt`), auto-detect the active issue (most recently updated), and continue at its current stage. If several are active, list them and ask which to resume.
- `--auto` — combine with any mode above to skip the approval gate after `stage:decompose` and run unattended.

Also accept explicit targets such as `--resume #42` and `--resume OP#105`. On resume, never redo completed stages or duplicate issues; continue from the recorded `stage:*` label.

## GitHub Issue State Contract

- **Exactly one `stage:*` label** on the parent issue represents the current stage. Create missing labels automatically with `gh label create "<label>" --force`.
- **Metadata block** in the parent issue body (refresh it after every claim or transition; preserve it when editing the body with `gh issue edit <N> --body-file <tmp>`):

```markdown
<!-- factory:meta -->
Mode: feat
OpenProject: OP#123
Branch: feat/<slug>
Owner/Pane: <herdr-pane-id>
Rework passes: 0/2
<!-- /factory:meta -->
```

Use `Mode: fix` for fixes and omit `OpenProject` until linked. `Branch` is the target branch from `.claude/factory.json` (`git.branchPattern`, e.g. `feat/<slug>` or `fix/<slug>`). `Rework passes` tracks bounded rework as `<used>/<max>` (`maxReworkPasses`, default 2).

- **Stage transitions:** before switching, re-read the issue; remove the old `stage:*` label and add exactly the next `stage:*` label (`gh issue edit <N> --remove-label "stage:<old>" --add-label "stage:<new>"`), update the metadata block, and append a concise English comment titled `stage:<name>` summarizing decisions, actions, findings, and the handoff. Never leave zero or two `stage:*` labels.
- **Zero local state files:** all state, resume coordinates, and audit history live only in GitHub (and linked OpenProject). Do not create local run files or rely on any deleted orchestration commands.

## Conflict and Deduplication Policy

Run this check before claiming an issue at `stage:explore` or on any resume:

1. Read the issue with `gh issue view <N> --json body,labels,assignees,state` and parse `Owner/Pane`, `stage:*`, and assignees.
2. Inspect Herdr liveness with `herdr api snapshot` (and `herdr pane list --workspace "$HERDR_WORKSPACE_ID"` / `herdr agent list`). Compare the recorded `Owner/Pane` with live panes and agent states (`idle`, `working`, `blocked`, `done`, `unknown`).
3. **Pause and ask** whether to take over, wait, or cancel when the `Owner/Pane` is alive and `working` on this issue, when another live working agent owns the issue, or when another human assignee (not `@me`) is on it.
4. **Automatically claim** when `Owner/Pane` is absent, points to a closed pane, or is `idle`/`stopped`/`done` and no competing human assignee exists: set `Owner/Pane` to `$HERDR_PANE_ID`, assign `@me` if unassigned, append the comment `Resuming from stage:<name>`, and continue without friction.
5. **Deduplicate new work:** for a free-form prompt, search open GitHub issues (`gh issue list --state open --search "<keywords>"`) and OpenProject work packages (`factory-cli op list --query "<keywords>"`). If an existing issue or work package matches, propose attaching to it instead of creating a duplicate. For `#N` or `OP#N`, reuse already-linked counterparts instead of creating new ones.

## Core Principles

- **Matt Pocock Software Factory model:** atomic vertical-slice tasks, clean stateless runners in Herdr panes, bounded rework with escalation, duplicate-run protection, and explicit trigger-to-next-stage chaining.
- **Short, clear tasks (3–6 sentences):** never paste full specs, `docs/constitution.md`, `CLAUDE.md`, or diffs into worker prompts. Every worker has `gh`, `git`, and the repo; give only the issue number (`gh issue view #N`), diff range (`git diff <range>`), worktree path, and relevant skill path.
- **Natural replies:** workers reply in concise plain text (5–15 lines) like a teammate in chat — never demand raw JSON, rigid markers, or temporary output files. Ask a follow-up question in that pane when a reply is unclear.
- **Use existing panes first:** find idle/done panes with `herdr pane list --workspace "$HERDR_WORKSPACE_ID"`; never touch your own `$HERDR_PANE_ID` or focused user panes. Reset a reused pane with `/clear` (claude/gemini) or `/new` (codex/opencode) before assigning fresh work. Split a new pane only if the user allows spawning and no idle pane exists.
- **Worktree scope:** workers edit files and run commands only inside their assigned worktree (`git worktree add <path> -b ticket/<n> <target-branch>` under `os.tmpdir()/sf-worktrees/...`). Reading global `SKILL.md` files or external docs is allowed.
- **Zero Factory Markdown:** never create or commit `.md` reports, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, or HTML report files inside the target repository. Keep temporary files strictly in `os.tmpdir()` (Windows: `$env:TEMP`).
- **Language Policy:** converse with the user in the language of their latest message. All published GitHub/OpenProject artifacts (specs, tickets, comments, commits, PRs, findings) must be in English.

## Stage: Explore (`stage:explore`)

- **Trigger:** new task, resumed issue without a stage, or issue carrying `stage:explore`.
- **Inputs:** user prompt/notes, repository code/tests/docs, `docs/constitution.md`, `CLAUDE.md`, `gh issue list`, OpenProject (`factory-cli op list`), `herdr api snapshot`, and `graphify` graph knowledge when present.
- **Actions:** explore the codebase and trackers, discover existing `GH <-> OP` links, classify `Mode` as `feat` or `fix`, apply the Conflict and Deduplication Policy, ensure all `stage:*` labels exist (`gh label create ... --force`), create or update the parent GitHub issue with `stage:explore` and the metadata block, and optionally create/link the OpenProject parent (`factory-cli op create-parent`, `factory-cli op link-github`).
- **Outputs:** parent issue `#N` with metadata, linked OpenProject parent if configured, and a concise exploration comment with findings and dedup decisions.
- **Handoff:** swap `stage:explore` to `stage:grilling`, post the stage comment, and immediately continue.
- **Human re-entry:** pause only for ambiguous mode, detected conflict, or duplicate-match confirmation.
- **Duplicate-run guard:** re-read labels and metadata before claiming/transitioning; if `Owner/Pane` or `stage:*` changed to another live run, pause instead of overwriting. Do not create a new issue when dedup found an existing one.

## Stage: Grilling (`stage:grilling`)

- **Trigger:** automatic handoff from `stage:explore`, or resume of an issue labeled `stage:grilling`.
- **Inputs:** parent issue `#N`, exploration findings, `docs/constitution.md`, and `skills/grilling/SKILL.md`.
- **Actions:** delegate to a dedicated **Griller** agent in a neighboring Herdr pane: pick an idle pane in `$HERDR_WORKSPACE_ID` (never your own pane or focused user pane), clear it, then prompt it to read `skills/grilling/SKILL.md` and `docs/constitution.md`, inspect `<repo>`, and ask frontier design questions for the task; wait and read with `herdr agent prompt <pane> ... --wait` and `herdr agent read <pane> --source recent-unwrapped --lines 120`; answer rounds from the user prompt, constitution, and repo context, asking the human only for genuine product decisions; confirm the final synthesis.
- **Outputs:** English grilling synthesis comment on the parent issue listing settled decisions and rationale.
- **Handoff:** swap `stage:grilling` to `stage:spec`, post the stage comment, and continue.
- **Human re-entry:** the orchestrator answers grilling rounds autonomously; consult the human only for real product tradeoffs or if no neighboring pane is available and spawning is disallowed.
- **Duplicate-run guard:** re-read the issue label and `Owner/Pane`; verify no other live Griller pane is already grilling this issue (check `herdr agent list` and recent issue comments) before prompting; refuse to start a second Griller for the same issue.

## Stage: Spec (`stage:spec`)

- **Trigger:** automatic handoff from `stage:grilling`, or resume of an issue labeled `stage:spec`.
- **Inputs:** grilling synthesis, parent issue `#N`, `docs/constitution.md`, `CLAUDE.md`, and `skills/to-spec/SKILL.md`.
- **Actions:** synthesize the OpenSpec-style specification in memory or an `os.tmpdir()` temp file (never the repo) with **Proposal**, **Delta Requirements** (`ADDED` / `MODIFIED` / `REMOVED` with `WHEN <trigger> THEN <outcome>` scenarios), **Design**, and **Testing Decisions** grounded in the constitution. Publish the English spec into the parent issue body with `gh issue edit <N> --body-file <tmp>`, preserving the metadata block.
- **Outputs:** updated parent issue body containing the complete spec and a concise stage comment.
- **Handoff:** swap `stage:spec` to `stage:decompose`, post the stage comment, and continue.
- **Human re-entry:** no pause here; the spec is reviewed at the single approval gate after decomposition. Escalate only unresolvable contradictions in the input.
- **Duplicate-run guard:** re-read the issue label/metadata and check for an existing spec section for the same grilling synthesis before overwriting; if `stage:*` no longer equals `stage:spec` or `Owner/Pane` changed, stop and re-evaluate.

## Stage: Decompose (`stage:decompose`)

- **Trigger:** automatic handoff from `stage:spec`, or resume of an issue labeled `stage:decompose` (including resuming at a pending approval gate).
- **Inputs:** approved-pending spec, parent issue `#N`, repository layout, and `skills/to-tickets/SKILL.md`.
- **Actions:** split the spec into vertical-slice tracer-bullet tickets with `storyRefs`, verifiable acceptance criteria, and an acyclic `blockedBy` graph. Publish each ticket with `gh issue create`, attach it as a native sub-issue via `gh api repos/<owner>/<repo>/issues/<parent>/sub_issues`, and add blocker edges via `gh api repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by`; label tickets (`ready-for-agent`, `factory:<stage>`). Mirror the parent and each subtask in OpenProject with `factory-cli op create-subtask --parent-key OP#<parent>` and `factory-cli op add-relation --type blocked`, and keep GitHub links updated with `factory-cli op link-github`. **Approval gate:** unless `--auto`, ask **"Approve spec & tickets to start implementation?"** and wait for confirmation; on rejection or requested edits, return to `stage:spec`/`stage:decompose` as directed. On approval, add the `approved` label.
- **Outputs:** GitHub sub-issue graph with `blocked_by` edges, mirrored OpenProject subtasks, `approved` label or `--auto` bypass.
- **Handoff:** swap `stage:decompose` to `stage:implement`, post the stage comment, and continue.
- **Human re-entry:** the single approval gate is the primary human checkpoint (skipped with `--auto`).
- **Duplicate-run guard:** before creating anything, list existing sub-issues under the parent (`gh api repos/<owner>/<repo>/issues/<parent>/sub_issues`) and OpenProject children (`factory-cli op list --parent-key OP#<parent>`) and reuse them idempotently; re-read labels and `Owner/Pane` before transitioning.

## Stage: Implement (`stage:implement`)

- **Trigger:** automatic handoff from `stage:decompose` after approval or `--auto`, or resume of an issue labeled `stage:implement`.
- **Inputs:** open unblocked ready tickets (exclude `in-progress` and `ready-for-human`), target branch from metadata, `.claude/factory.json` checks and `maxConcurrency`, and `skills/tdd/SKILL.md`.
- **Actions:** loop until no ready frontier tickets remain. For each ready ticket up to available idle panes: mark `in-progress` in GitHub and transition the mirrored OpenProject subtask to `inProgress` (`factory-cli op transition --key OP#<k> --status inProgress`); create an isolated worktree with `git worktree add <path> -b ticket/<n> <target-branch>`; clear an idle pane and delegate a short TDD task referencing the ticket (`gh issue view <n>`), parent spec (`gh issue view <spec>`), `skills/tdd/SKILL.md`, and worktree scope (no `--wait` when delegating in parallel). Monitor with `herdr agent list`, `herdr agent wait`, and `herdr agent read`. Validate before merge-back: merge the latest `<target-branch>` into the worktree branch (`git merge <target-branch>`), run configured test/lint/typecheck checks, then merge the ticket branch into `<target-branch>` and re-run checks; remove the worktree (`git worktree remove <path>` and `git worktree prune`). Close completed tickets with `gh issue close <n> --comment "..."`, log time and close OpenProject with `factory-cli op worklog` + `factory-cli op transition --key OP#<k> --status done`. On failure, nudge the worker or escalate with `ready-for-human` and OpenProject `blocked`.
- **Outputs:** merged implementation commits on the target branch, closed GitHub tickets and OpenProject subtasks, worker summaries.
- **Handoff:** when the ready frontier is empty, swap `stage:implement` to `stage:verify`, post the stage comment, and continue.
- **Human re-entry:** answer worker questions directly in their pane; escalate failures or blocked workers with `ready-for-human` and OpenProject `blocked`.
- **Duplicate-run guard:** before dispatching a ticket, re-read its labels/assignees/worktree existence and check live panes; never dispatch a ticket already `in-progress` by another live pane or worker. Re-read the parent's `stage:*` label and `Owner/Pane` before transitioning.

## Stage: Verify (`stage:verify`)

- **Trigger:** automatic handoff from `stage:implement`, or resume of an issue labeled `stage:verify`.
- **Inputs:** complete spec `WHEN/THEN` scenarios and acceptance criteria, spec diff range (`git diff <base>..<head>`), test results, and implemented commits.
- **Actions:** check the implemented diff against every `WHEN/THEN` scenario and acceptance criterion in the parent spec, running the configured checks and tests. For each uncovered behavior or failing criterion, create a finding sub-issue (or rework task) with acceptance evidence, fix it through an isolated TDD worktree worker, verify and merge back, then re-run verification until every scenario passes.
- **Outputs:** English verification report comment mapping each scenario/AC to pass/fail with before/after evidence.
- **Handoff:** once all scenarios and criteria pass, swap `stage:verify` to `stage:review`, post the stage comment, and continue.
- **Human re-entry:** escalate to the human if a spec ambiguity prevents verification or bounded rework fails.
- **Duplicate-run guard:** re-read labels/metadata and check whether a verification report already exists for the current head commit; do not duplicate rework findings already open or fixed. Verify the issue is still at `stage:verify` with your `Owner/Pane`.

## Stage: Review (`stage:review`)

- **Trigger:** automatic handoff from `stage:verify`, or resume of an issue labeled `stage:review`.
- **Inputs:** exact spec commit range, spec, `docs/constitution.md`, and review skills: `skills/code-review/SKILL.md`, `skills/architecture/SKILL.md`, and `skills/security/SKILL.md`.
- **Actions:** run three sequential read-only audits in neighboring Herdr panes: **Code Review**, **Architecture**, and **Security Audit**. For each, clear an idle pane, prompt a concise read-only review of the exact diff range referencing the issue and skill, and read the reply; filter noise and out-of-scope remarks with judgment. If real findings remain, create finding sub-issues (`gh issue create`, labels `factory:<stage>,ready-for-agent`, attached as sub-issues) and OpenProject subtasks, fix each in an isolated TDD worktree, verify and merge, post a concise **Fix Report** comment (Root Cause, Changes Made, Commit SHA, Verification), and close the finding. This is a **bounded rework** loop: up to 2 passes per stage and 3 passes total (honor `maxReworkPasses` and record `<used>/<max>` in `Rework passes`). If the rework cap is exceeded, label `ready-for-human`, mark OpenProject `blocked`, and stop to report to the user.
- **Outputs:** clean review pass or escalated `ready-for-human` issue; Fix Report comments for all rework findings.
- **Handoff:** once all three reviews are clean, swap `stage:review` to `stage:docs`, post the stage comment, and continue.
- **Human re-entry:** escalate when findings exceed the rework cap or need product judgment.
- **Duplicate-run guard:** check existing review comments and Fix Reports for the same head commit; skip passes already clean for that diff, avoid spawning a reviewer while another live pane reviews the same stage, and re-read the issue label/metadata before transitioning.

## Stage: Docs (`stage:docs`)

- **Trigger:** automatic handoff from `stage:review`, or resume of an issue labeled `stage:docs`.
- **Inputs:** exact diff (`git diff <base>..<head> --stat` and changed files), parent spec, existing project documentation, and `skills/docs/SKILL.md`.
- **Actions:** delegate or perform the diff-scoped documentation audit following `skills/docs/SKILL.md`: update existing real project docs (`README.md`, `docs/INSTALL.md`, user guides) only when public behavior, CLI commands, API, or configuration changed and current docs are inaccurate or incomplete; make no doc changes when not warranted. Do not change source code or tests. The orchestrator commits any warranted docs edits on the target branch with an English commit message (or records no changes).
- **Outputs:** docs commit when warranted (or explicit "no documentation changes warranted" report) and a stage comment.
- **Handoff:** swap `stage:docs` to `stage:finalize`, post the stage comment, and continue.
- **Human re-entry:** only if documentation updates require a product decision.
- **Duplicate-run guard:** re-read labels/metadata and verify no docs commit already exists for this head; do not create factory Markdown or duplicate report files.

## Stage: Finalize (`stage:finalize`)

- **Trigger:** automatic handoff from `stage:docs`, or resume of an issue labeled `stage:finalize`.
- **Inputs:** parent issue `#N`, OpenProject parent `OP#<id>`, target branch, `Mode`, merged commits, closed tickets, Fix Reports, evidence (Before/After), and `skills/pr/SKILL.md`.
- **Actions:** follow `skills/pr/SKILL.md` with native tools. For `feat`: push `git push -u origin <target-branch>` and open or update the PR with `gh pr create --base <default-branch> --head <target-branch>` / `gh pr edit` including Summary, `Closes #<spec>`, `OpenProject: OP#<id>`, Closed Tickets, Fix Reports, Evidence, and Merge Danger. For `fix`: post `## Final Factory Summary` with `gh issue comment <spec>` and close the spec issue with `gh issue close`. Close all remaining linked GitHub tickets/sub-issues with `gh issue close <n> --comment "..."` and all linked OpenProject tickets/subtasks with `factory-cli op comment`, `factory-cli op worklog`, and `factory-cli op transition --key OP#<k> --status done` (including the parent). **Mandatory final step:** always run `graphify . update` and confirm it succeeds before transitioning; if it fails, do not mark done — report the failure and escalate.
- **Outputs:** PR URL (or fix Final Factory Summary), all linked GitHub and OpenProject tickets closed, refreshed knowledge graph from `graphify . update`, and final stage comment.
- **Handoff:** only after `graphify . update` succeeds, swap `stage:finalize` to `stage:done`, update metadata, post the final concise English comment, and report completion to the user.
- **Human re-entry:** report any failed PR/finalize/graph update step; escalate with `ready-for-human` when resolution needs human action.
- **Duplicate-run guard:** before creating a PR, check `gh pr list --head <target-branch>` and update an existing PR instead of duplicating; before closing, skip tickets already closed; re-read labels/metadata and if the issue is already `stage:done`, report the existing PR/summary and stop without rerunning finalize. Serialize finalization by verifying `Owner/Pane` and `stage:finalize` before acting.

## Stage: Done (`stage:done`)

- **Trigger:** successful completion of `stage:finalize` including `graphify . update`.
- **Inputs:** final PR or fix summary, closed trackers, graph refresh result.
- **Actions:** terminal state — no further work; show the result to the user.
- **Outputs:** issue labeled exactly `stage:done` with final metadata and comment.
- **Handoff:** none; pipeline complete.
- **Human re-entry:** the user may start a new `/factory` run or reopen the issue.
- **Duplicate-run guard:** if invoked on an issue already at `stage:done`, report the existing delivery and stop; never reopen or duplicate PRs/tickets.
