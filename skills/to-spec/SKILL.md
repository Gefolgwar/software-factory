---
name: to-spec
description: In-memory Spec-Kit synthesis grounded in docs/constitution.md and CLAUDE.md, proposing high testing seams with zero repo Markdown artifacts.
---

# Headless Spec Synthesis (`/to-spec`)

Synthesize a complete specification in memory (or in `os.tmpdir()`) from the user prompt and grilling summary, ready for GitHub Issue publishing via `factory-cli publish-plan`.

## Rules

- **Zero Repo Markdown:** NEVER write `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, or `docs/adr/` files into the target repository.
- Ground every decision in `docs/constitution.md` and `CLAUDE.md` as the Constitution.
- Define `title`, `problem`, `solution`, non-empty `userStories` (`US-1`, `US-2`, ...), and `testingDecisions` targeting the highest public seams (external behavior only).
- Validate consistency via `factory-cli spec-check --cwd <repo> --plan-file <tmpdir-plan.json>`.
