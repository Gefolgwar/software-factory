---
name: to-tickets
description: Decompose a spec into vertical-slice tracer-bullet tickets with acyclic blockedBy edges published to GitHub sub-issues and OpenProject child work packages.
---

# Headless Ticket Decomposition (`/to-tickets`)

Break an approved specification into vertical-slice tracer-bullet tickets with explicit `blockedBy` dependencies and acceptance criteria.

## Rules

- **Zero Repo Markdown:** NEVER write `.scratch/` ticket files or Markdown artifacts into the target repository.
- Every ticket must cut a complete vertical slice, map to one or more `storyRefs`, and include verifiable `acceptanceCriteria`.
- Dependency edges (`blockedBy`) must form a strict DAG (acyclic, referencing valid ticket IDs).
- Publish tickets natively as GitHub sub-issues with `blocked_by` edges and synced OpenProject child work packages + `blocked` relations via `factory-cli publish-plan`.
