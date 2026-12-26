---
name: code-review
description: Read-only dual-axis code review (Standards from docs/constitution.md + Fowler smells, and Spec compliance) with concise human-readable findings.
---

# Dual-Axis Code Review (`/code-review`)

Audit the requested git diff independently along two axes — **Standards** and **Spec** — without editing files.

## Rules

- **Read-Only Audit:** Do NOT edit files, run `git commit`, or write `.md`, `.scratch/`, `jobs/`, `GLOSSARY.md`, or HTML artifacts into the target repository.
- **Standards Axis:** Check the diff against `docs/constitution.md`, `AGENTS.md` (or repo agent instructions), and common code smells (duplication, divergent change, feature envy, speculative generality, mysterious names, etc.; repo standards override defaults; skip tooling-enforced formatting).
- **Spec Axis:** Check the diff against the GitHub Spec (`gh issue view <spec>`) for missing requirements, scope creep, or wrong behavior.
- **Concise Human Report:** Reply in plain English (published findings go to GitHub/OpenProject) with a short list of real, actionable issues grouped by **Standards** and **Spec** (file, severity, what is wrong, suggested fix), or state clearly that no issues were found.
