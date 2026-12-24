---
name: pr
description: Format feat PR bodies and fix Final Factory Summaries natively with git, gh, factory-cli op, and graphify . update, including Closes #<spec>, OpenProject parent key, closed tickets, Fix Reports, Before/After evidence, and Merge Danger.
---

# Factory PR & Final Summary Formatting (`/pr`)

Prepare and publish concise delivery summaries using native `git`, `gh`, and `factory-cli op`, finishing with `graphify . update`, with zero factory Markdown files committed to the repository.

## Rules

- **Push and PR (`feat`):** when an `origin` remote exists, push the target branch with `git push -u origin <target-branch>`, then open the PR natively with `gh pr create --base <base> --head <target-branch> --title <title> --body <body>` (or update an existing PR with `gh pr edit`).
- **PR body:** include `## Summary`, `Closes #<spec>`, `OpenProject: OP#<ID>` when linked, `### Closed Tickets`, `### Fix Reports` (one Root Cause / Changes Made / Commit SHA / Verification block per closed finding), `## Evidence` (`**Before:**` / `**After:**` populated from real execution/quality checks), and `## Merge Danger` (`**Door:**` and `**Blast Radius:**`).
- **Fix summary (`fix`):** post `## Final Factory Summary` with `gh issue comment <spec> --body ...`, close the Spec issue immediately with `gh issue close <spec>`, and transition OpenProject to `done` with `factory-cli op transition --key OP#<parent> --status done`.
- **Tracker close-out:** close remaining linked GitHub tickets/sub-issues with `gh issue close <n> --comment "..."`, and close mirrored OpenProject subtasks with `factory-cli op comment` and `factory-cli op transition` (logging time with `factory-cli op worklog` where configured).
- **Mandatory graph refresh:** after the PR or fix summary and all tracker close-out steps complete, always run `graphify . update` as the final step before reporting `stage:done`.
- **Zero factory artifacts:** keep all generated reports in GitHub PR/Issue comments, OpenProject, or concise chat output; never commit factory Markdown or HTML to the repository.
- Report the PR URL (or closed fix summary) and graph update result concisely.
