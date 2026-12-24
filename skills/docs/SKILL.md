---
name: docs
description: Diff-scoped documentation audit for stage:docs that updates only real project docs affected by public behavior, CLI, API, or configuration changes while enforcing Zero Factory Markdown.
---

# Documentation Audit (`/docs`)

Run the `stage:docs` audit after review and before finalize. Inspect the implemented diff and update existing project documentation only when warranted.

## Rules

- **Diff-scoped:** Determine the exact commit range for this spec's work (`git diff <base>..<head> --stat` and the changed files), inspect the parent spec (`gh issue view <spec>`), and compare changed public behavior, CLI commands, configuration, or API against existing project docs.
- **Only when warranted:** Update existing real project documentation (`README.md`, `docs/INSTALL.md`, user guides) only when public behavior, CLI commands, configuration, or API changed and the current docs are now inaccurate or incomplete. If nothing user-facing changed or the docs are already accurate, make no documentation changes and report that no doc changes are warranted.
- **Docs only:** Edit documentation files only; do not change source code, tests, or factory state. Do not commit or push; the orchestrator finalizes after this stage.
- **Zero Factory Markdown:** NEVER create or commit factory Markdown or report artifacts in the target repository: `.specify/`, `.scratch/`, `jobs/`, `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `CLAUDE-SECURITY-*`, HTML reports, specs, tickets, plans, or fix reports. Keep temporary scratch files in `os.tmpdir()`.
- **Language:** Edit project docs in the language they already use; write all GitHub/OpenProject published artifacts and stage summaries in English.
- **Report:** Reply with a concise plain-text report (5–15 lines) listing files changed and why, or why no changes were warranted.
