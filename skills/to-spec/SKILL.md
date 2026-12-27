---
name: to-spec
description: In-memory Spec-Kit synthesis grounded in docs/constitution.md and AGENTS.md, proposing high testing seams with zero repo Markdown artifacts.
---

# Headless Spec Synthesis (`/to-spec`)

Synthesize a complete specification in memory (or in `os.tmpdir()`) from the user prompt and the **full grilling dialog** the orchestrator collected. The orchestrator runs this skill directly; do not spawn a separate spec agent.

## Rules

- **Zero Repo Markdown:** NEVER write `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, or `docs/adr/` files into the target repository.
- **English artifacts only:** write the entire spec (`title`, `problem`, `solution`, `userStories`, `testingDecisions`, and any other published text) in English, even when the conversation was in another language.
- Ground every decision in `docs/constitution.md` and `AGENTS.md` (or repo agent instructions) as the Constitution.
- Define `title`, `problem`, `solution`, non-empty `userStories` (`US-1`, `US-2`, ...), and `testingDecisions` targeting the highest public seams (external behavior only).
- Self-check consistency against `docs/constitution.md` and the grilling synthesis before moving to ticket breakdown (`to-tickets`).
