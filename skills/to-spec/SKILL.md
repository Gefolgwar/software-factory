---
name: to-spec
description: In-memory OpenSpec-style specification synthesis grounded in docs/constitution.md and CLAUDE.md with Proposal, Delta Requirements, Design, and Testing Decisions, with zero repository Markdown.
---

# Headless Spec Synthesis (`/to-spec`)

Synthesize a complete English-only specification in memory (or in `os.tmpdir()`) from the user prompt, exploration findings, and the **full grilling dialog** the orchestrator collected. The orchestrator runs this skill directly; do not spawn a separate spec agent.

## Rules

- **Zero Repo Markdown:** NEVER write `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, or `docs/adr/` files into the target repository. Publish the finished spec to the parent GitHub issue body or comment using native `gh issue edit` / `gh issue comment`.
- **English artifacts only:** write the entire spec in English, even when the conversation was in another language.
- **Grounded in the constitution:** every decision must respect `docs/constitution.md` and `CLAUDE.md` as the Constitution; cite the relevant constraint when tradeoffs matter.
- **Required structure:**
  - **Proposal** — problem statement, motivation, intended outcome, and explicit out-of-scope boundaries.
  - **Delta Requirements** — requirements grouped under `ADDED`, `MODIFIED`, and `REMOVED`. Give each requirement a stable name and at least one observable `WHEN <trigger> THEN <expected outcome>` scenario; include acceptance criteria for every user story.
  - **Design** — chosen approach, key implementation decisions, public seams, data flow, failure handling, and rejected alternatives.
  - **Testing Decisions** — the highest public seams to test, observable external behavior, mocked I/O boundaries, and what must remain untested or out of scope.
- Cover every requirement and user story at least once, keep dependencies consistent, and resolve contradictions before handoff.
- Use native `gh`, `git`, `herdr`, and `graphify` directly; do not depend on deleted CLI subcommands.
