---
name: to-tickets
description: Decompose a spec into maximally granular vertical-slice tickets with concise file/symbol touch-points and acyclic blockedBy edges in GitHub and OpenProject.
---

# Headless Ticket Decomposition (`/to-tickets`)

Break an approved specification into maximally granular vertical-slice tickets with `blockedBy` dependencies, acceptance criteria, and a concise code map. The orchestrator runs this skill directly after `to-spec`.

## Rules

- **Zero Repo Markdown:** NEVER write `.scratch/` ticket files or Markdown artifacts into the target repository.
- **English artifacts only:** write every ticket title, description, acceptance criterion, and dependency note in English, even when the conversation was in another language.
- **Maximum Granularity:** Make each ticket the smallest independent, testable vertical slice (one cohesive behavior, UI element, or contract change). Never bundle multiple sub-features or unrelated modules into one large ticket; split aggressively and chain order via `blockedBy`.
- **Concise Code Map (No Pasted Code):** Include a short `Code Map` section in every ticket listing **only exact file paths and the relevant function, component, hook, type, or test names** needed for that slice. Never copy code snippets into tickets or worker prompts so sub-agents read only targeted symbols instead of whole files.
- Every ticket must map to one or more `storyRefs`, include verifiable `acceptanceCriteria`, and keep `blockedBy` edges strictly acyclic.
- Publish tickets natively as GitHub sub-issues (`gh issue create` + `gh api .../sub_issues` + `gh api .../dependencies/blocked_by`) and synced OpenProject child work packages + `blocked` relations via OpenProject REST API v3.
