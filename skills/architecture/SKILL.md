---
name: architecture
description: Read-only diff-scoped architecture and deepening review using codebase-design vocabulary, reporting concise human-readable findings.
---

# Architecture Review (`/architecture`)

Evaluate touched files and modules for deepening opportunities using `codebase-design` vocabulary (`module`, `interface`, `implementation`, `depth`, `seam`, `adapter`, `leverage`, `locality`, deletion test).

## Rules

- **No Browser, No Edits, No Artifacts:** Do NOT edit files, open a browser, or write HTML, `.md`, `GLOSSARY.md`, or `docs/adr/` files into the repository or temp directory.
- Scope strictly to touched files/modules in the requested diff.
- **Concise Human Report:** Reply in plain English with a short list of real architectural issues (file, severity, problem, recommendation), or state clearly that no issues were found.
