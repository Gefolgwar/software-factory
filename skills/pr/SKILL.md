---
name: pr
description: Format feat PR bodies and fix Final Factory Summaries with Closes #<spec>, OpenProject parent key, closed tickets, Fix Reports, Before/After evidence, and Merge Danger.
---

# Factory PR & Final Summary Formatting (`/pr`)

Generate concise delivery summaries via `factory-cli finalize` with zero factory Markdown files committed to the repository.

## Rules

- Push `targetBranch` to `origin` when an `origin` remote exists before opening a PR (`feat` mode).
- Format PR body with `## Summary`, `Closes #<spec>`, `OpenProject: OP#<ID>`, `### Closed Tickets`, `### Fix Reports`, `## Evidence` (`**Before:**` / `**After:**` populated from real execution/quality checks), and `## Merge Danger` (`**Door:**` and `**Blast Radius:**`).
- For `fix` mode, post `## Final Factory Summary`, close the Spec issue immediately, and transition OpenProject to `done`.
- Keep all generated reports in GitHub PR/Issue comments, never as committed repository Markdown.
