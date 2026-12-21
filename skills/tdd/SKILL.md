---
name: tdd
description: Headless red-green-verify vertical-slice TDD inside an isolated temporary Git worktree with target-branch merge-back verification.
---

# Headless TDD (`/tdd`)

Implement a single ticket or finding using strict red -> green -> verify vertical slices inside its assigned isolated Git worktree.

## Rules

- Operate strictly inside the assigned working path (isolated temporary worktree `os.tmpdir()/sf-worktrees/...` when `worktree: true`, or directly in the repository directory when `worktree: false`); never write factory Markdown/report files in the target repository.
- Write a failing test at a public seam (`node:test` or repo's configured test runner) before implementing minimal code to pass it.
- When working in an isolated worktree, merge the latest target branch tip (`git merge <target-branch>`) into the worktree branch before final verification so integrated changes are verified.
- Run all configured checks from `.claude/factory.json` (`checks.test`, `checks.lint`, `checks.typecheck`) and ensure exit 0 before reporting completion.
