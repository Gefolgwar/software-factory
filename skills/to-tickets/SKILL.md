---
name: to-tickets
description: Decompose a spec into vertical-slice tracer-bullet tickets with acyclic blockedBy edges published to GitHub sub-issues and OpenProject child work packages.
---

# Headless Ticket Decomposition (`/to-tickets`)

Break an approved specification into vertical-slice tracer-bullet tickets with explicit `blockedBy` dependencies and acceptance criteria. The orchestrator runs this skill directly after `to-spec`.

## Rules

- **Zero Repo Markdown:** NEVER write `.scratch/` ticket files or Markdown artifacts into the target repository.
- **English artifacts only:** write every ticket title, description, acceptance criterion, and dependency note in English, even when the conversation was in another language.
- Every ticket must cut a complete vertical slice, map to one or more `storyRefs`, and include verifiable `acceptanceCriteria`.
- Dependency edges (`blockedBy`) must form a strict DAG (acyclic, referencing valid ticket IDs).
- Publish tickets natively as GitHub sub-issues (`gh issue create` + `gh api .../sub_issues` + `gh api .../dependencies/blocked_by`) and synced OpenProject child work packages + `blocked` relations via OpenProject REST API v3.
