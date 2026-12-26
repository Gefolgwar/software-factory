---
name: tdd
description: Red-green-verify vertical-slice TDD inside an isolated temporary Git worktree with target-branch merge-back verification.
---

# TDD (`/tdd`)

Implement a single ticket or finding using red -> green -> verify vertical slices inside its assigned isolated Git worktree.

## Rules

- Edit files and run commands only inside the assigned working path (isolated temporary worktree `os.tmpdir()/sf-worktrees/...` when using worktrees, or the repository directory otherwise). Reading global `SKILL.md` files or external reference docs is allowed. Never write factory Markdown/report files in the target repository.
- Write a failing test at a public seam (`node:test` or the repo's configured test runner) before implementing minimal code to pass it.
- When working in an isolated worktree, merge the latest target branch tip (`git merge <target-branch>`) into the worktree branch before final verification so integrated changes are verified.
- Run all configured checks (from the task prompt or `factory.json`: `checks.test`, `checks.lint`, `checks.typecheck`) and ensure exit 0 before reporting completion.
- Reply with a concise plain-text summary (5–15 lines) of what you changed and verified.
