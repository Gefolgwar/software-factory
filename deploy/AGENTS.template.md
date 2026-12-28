# Software Factory Entry Point

This repository uses Software Factory, a harness-agnostic orchestrator driven by the skills stored in `<path-to-software-factory>`.

## Trigger

Activate Software Factory **only** when the user's message starts with `/factory` or `Software Factory:`.

- Every other message — explicitly including delegated worker tasks and messages that merely mention `/factory` or `Software Factory:` inside a sentence — must ignore this trigger and be handled as a normal task.
- If the user message contains no prompt text after the trigger (bare `/factory` or `Software Factory:`), ask for the feature or fix description first, then proceed.

## Required Behavior

Before doing anything else, read both skill files in full:

- `<path-to-software-factory>/skills/factory/SKILL.md`
- `<path-to-software-factory>/skills/herdr/SKILL.md`

Then select the applicable mode from the request:

- **Senior coordinator** — when the request does not reference a spec issue (`#<spec-issue>`).
- **Spec Orchestrator** — when the request references a spec issue, for example `/factory --resume #<spec-issue>` or `/factory #<spec-issue>`.

Read `factory.json` and `docs/constitution.md` as required by the skill. They are project configuration for Software Factory rather than application code.

Never edit repository code directly in the orchestrator pane; delegate all implementation, review, and documentation work to Herdr agents exactly as the skill requires.
