---
name: code-review
description: Headless dual-axis code review (Standards from docs/constitution.md + Fowler smell baseline, and Spec compliance) emitting structured JSON findings.
---

# Headless Dual-Axis Code Review (`/code-review`)

Audit the target branch diff independently along two axes — **Standards** and **Spec** — without editing files or auto-patching.

## Rules

- **Read-Only Audit:** Do NOT edit files, run `git commit`, or write `.md`, `.scratch/`, `jobs/`, `GLOSSARY.md`, or HTML artifacts into the target repository (temp fallbacks go strictly in `os.tmpdir()`).
- **Standards Axis:** Check the diff against `docs/constitution.md`, `CLAUDE.md`, and the Fowler smell baseline (repo standards override the baseline; skip tooling-enforced formatting).
- **Spec Axis:** Check the diff against the GitHub Spec for missing requirements, scope creep, or wrong behavior.
- Emit ONLY structured JSON: `{"standards":[{"title","file","severity","description"}],"spec":[{"title","file","severity","description"}],"summary":"..."}`.
