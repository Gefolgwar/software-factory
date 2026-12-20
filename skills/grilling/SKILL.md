---
name: grilling
description: Autonomous two-agent design-tree grilling inside Herdr against docs/constitution.md and CLAUDE.md, escalating only irreducible human decisions.
---

# Headless Grilling (`/grilling`)

Run an autonomous Griller + Codebase Expert design-tree session in Herdr without creating any files inside the target repository.

## Rules

- Do NOT write any `.md`, `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, or `docs/adr/` files inside the target repository; store any temporary prompts or output fallbacks strictly in `os.tmpdir()`.
- Ground every round in `docs/constitution.md` and `CLAUDE.md`.
- The Codebase Expert must resolve all technical and codebase questions directly by inspecting the repo.
- Emit `[USER ACTION NEEDED] <question and recommended default>` ONLY for irreducible product, UX, or business decisions.
- When all branches of the design tree are settled, emit `FRONTIER_EMPTY` followed by a concise synthesis summary.
- Support multi-round continuation via `factory-cli grill --answers "..."` or `--answers-file <tmpdir-path>`.
