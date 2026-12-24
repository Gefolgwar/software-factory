---
name: to-tickets
description: Decompose a spec into vertical-slice tracer-bullet tickets with acyclic blockedBy edges published natively as GitHub sub-issues with blocked_by dependencies and mirrored OpenProject subtasks.
---

# Headless Ticket Decomposition (`/to-tickets`)

Break an approved specification into vertical-slice tracer-bullet tickets with explicit `blockedBy` dependencies and acceptance criteria. The orchestrator runs this skill directly after `to-spec`.

## Rules

- **Zero Repo Markdown:** NEVER write `.scratch/` ticket files or Markdown artifacts into the target repository. Keep temporary plan scratch files in `os.tmpdir()`.
- **English artifacts only:** write every ticket title, description, acceptance criterion, dependency note, and published GitHub/OpenProject text in English, even when the conversation was in another language.
- Every ticket must cut a complete vertical slice, map to one or more `storyRefs`, and include verifiable `acceptanceCriteria`.
- Dependency edges (`blockedBy`) must form a strict DAG (acyclic, referencing valid ticket IDs).
- **Publish natively with `gh`:** create each ticket with `gh issue create`, attach it to the parent spec as a native sub-issue via `gh api repos/<owner>/<repo>/issues/<parent>/sub_issues` using the child issue database `id`, and add each blocker edge via `gh api repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by` with the blocker issue `issue_id` (`gh issue view <n> --json id -q .id`). Apply labels with `gh issue edit --add-label`.
- **Mirror in OpenProject with `factory-cli op`:** create the parent with `factory-cli op create-parent`, each subtask with `factory-cli op create-subtask --parent-key OP#<parent>`, link GitHub with `factory-cli op link-github`, and mirror blocker edges with `factory-cli op add-relation --key OP#<child> --to OP#<blocker> --type blocked`.
