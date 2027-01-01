# Software Factory Entry Point

This repository uses Software Factory, a harness-agnostic orchestrator driven by the skills stored in `<path-to-software-factory>`.

## Trigger

Activate Software Factory **only** when the user's message starts with `/factory` or `Software Factory:`.

- `/factory` is the primary Software Factory launch command; `Software Factory:` is the fallback for harnesses that reject or transform unknown slash commands.
- Every other message — explicitly including delegated worker tasks and messages that merely mention `/factory` or `Software Factory:` inside a sentence — must ignore this trigger and be handled as a normal task.
- If the user message contains no prompt text after the trigger (bare `/factory` or `Software Factory:`), ask for the feature or fix description first, then proceed.

## Required Behavior

When the user writes `/factory`, the agent MUST become the **Senior coordinator** for this repository according to `factory.json`: the pane where `/factory [prompt]` is written becomes a Senior, in any pane of any Herdr space. Multiple Seniors may run at the same time; each Senior owns its own universe and, when more than one Senior is already working, creates its own isolated `git worktree` (`.worktrees/senior-<id>` on branch `senior/<id>`). Read `factory.json` (fallback `.claude/factory.json`) first and use it as the project configuration: OpenProject project mapping, git `defaultBranch` and `branchPattern`, configured `checks`, Herdr pool (`herdr.poolOnly`), and `worktree` / `maxConcurrency` / `maxReworkPasses`. Do not treat `/factory` as an unknown shell command or ask how to install it.

Before doing anything else, read both skill files in full:

- `<path-to-software-factory>/skills/factory/SKILL.md`
- `<path-to-software-factory>/skills/herdr/SKILL.md`

Then select the applicable mode from the request:

- **Senior coordinator** — when the request does not reference a spec issue (`#<spec-issue>`), for example `/factory <prompt>`. Senior analyzes the prompt and project, drafts missing specs, agrees the plan and harness/model pool, and dispatches one Orchestrator per spec in a dedicated Herdr tab.
- **Spec Orchestrator** — when the request references a spec issue, for example `/factory --resume #<spec-issue>` or `/factory #<spec-issue>`.

Read `docs/constitution.md` as required by the skill. `factory.json` and `docs/constitution.md` are project configuration for Software Factory rather than application code.

Never edit repository code directly in the orchestrator pane; delegate all implementation, review, and documentation work to Herdr agents exactly as the skill requires.
