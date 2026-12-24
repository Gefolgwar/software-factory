---
name: tdd
description: Red-green-verify vertical-slice TDD inside an isolated temporary Git worktree with target-branch merge-back verification using native git, gh, and factory-cli op.
---

# TDD (`/tdd`)

Implement a single ticket or finding using red -> green -> verify vertical slices inside its assigned isolated Git worktree with native `gh`, `git`, and `factory-cli op`.

## Rules

- **Scope:** Edit files and run commands only inside the assigned working path (isolated temporary worktree `os.tmpdir()/sf-worktrees/...` when using worktrees, or the repository directory otherwise). Reading global `SKILL.md` files or external reference docs is allowed. Never write factory Markdown/report files in the target repository.
- **Read the ticket natively:** inspect the assigned ticket and parent spec with `gh issue view <n>` (body, acceptance criteria, labels) before coding.
- **Worktree and branch:** when using an isolated worktree, create it with `git worktree add <path> -b ticket/<n> <target-branch>` (or use the provided worktree), commit on the ticket branch with English commit messages referencing the ticket, and keep changes surgical.
- **Red -> green:** write a failing test at a public seam (`node:test` or the repo's configured test runner) before implementing minimal code to pass it. Refactor only after green.
- **Merge-back verification:** before final verification, merge the latest target branch tip into the worktree branch (`git merge <target-branch>`), resolve conflicts inside the worktree, and re-run checks. Before finishing, verify the merge back into `<target-branch>` and remove the temporary worktree with `git worktree remove <path>` and `git branch -d ticket/<n>` (or `git worktree prune`).
- **Checks:** run all configured checks from `.claude/factory.json` (`checks.test`, `checks.lint`, `checks.typecheck`) and ensure exit 0 before reporting completion.
- **Tracker updates:** do not close GitHub issues or change OpenProject status from inside the worktree. After merge-back verification succeeds, the orchestrator records completion with `gh issue close` / `gh issue comment` and `factory-cli op worklog` + `factory-cli op transition --key OP#<k> --status done`.
- **Knowledge graph:** do not run `graphify . update` inside the ticket worktree; the finalize stage runs it once after all tickets merge.
- Reply with a concise plain-text summary (5–15 lines) of what you changed and verified.
