---
name: to-tickets
description: Break an approved spec into vertical-slice tickets (supporting standard tracer-bullet and maximum granularity modes) with concise file/symbol touch-points and acyclic blockedBy edges in GitHub and OpenProject.
---

# Headless Ticket Breakdown (`/to-tickets`)

Break an approved specification into vertical-slice tickets with `blockedBy` dependencies, acceptance criteria, and a concise code map using the selected granularity mode (`standard` or `max`). The orchestrator runs this skill directly after `to-spec` (and spec approval).

## Granularity Modes

Choose the mode provided by the user at spec approval (`standard` or `max`, default `max` when unspecified):

- **`standard` (Tracer-Bullet Vertical Slices — `mattpocock/skills` style):**
  - Cut narrow, end-to-end vertical tracer bullets across all relevant layers (schema/data, backend/API, UI, and tests), each independently verifiable/demoable and sized to fit in a single fresh agent context window.
  - Put preparatory refactoring before feature slices ("Make the change easy, then make the easy change").
  - For wide mechanical refactors affecting many callers across packages/directories, use an **expand–contract** sequence instead of vertical slicing: (1) *Expand* by adding the new form beside the old without breaking callers; (2) *Migrate* callers in green blast-radius batches blocked by Expand (or via a shared integration branch with a final `integrate-and-verify` blocker if batches cannot land green independently); (3) *Contract* by removing the legacy form once unused, blocked by all migration tickets.
- **`max` (Maximum Granularity):**
  - Make each ticket the smallest independent, testable vertical slice (one cohesive behavior, UI element, or contract change).
  - Never bundle multiple sub-features or unrelated modules into one large ticket; split aggressively and chain order via `blockedBy`.

## Rules

- **Zero Repo Markdown:** NEVER write `.scratch/` ticket files or Markdown artifacts into the target repository.
- **English artifacts only:** write every ticket title, description, acceptance criterion, and dependency note in English, even when the conversation was in another language.
- **Concise Code Map (No Pasted Code):** Include a short `Code Map` section in every ticket listing **only exact file paths and the relevant function, component, hook, type, or test names** needed for that slice. Never copy code snippets into tickets or worker prompts so sub-agents read only targeted symbols instead of whole files.
- Every ticket must map to one or more `storyRefs`, include verifiable `acceptanceCriteria`, and keep `blockedBy` edges strictly acyclic.
- Publish tickets natively as GitHub sub-issues (`gh issue create` + `gh api .../sub_issues` + `gh api .../dependencies/blocked_by`) and synced OpenProject child work packages + `blocked` relations via OpenProject REST API v3.
