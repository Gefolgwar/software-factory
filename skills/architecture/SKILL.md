---
name: architecture
description: Headless diff-scoped architecture and deepening review using codebase-design vocabulary, emitting structured JSON with no browser or HTML files.
---

# Headless Architecture Review (`/architecture`)

Evaluate touched files and modules for deepening opportunities using `codebase-design` vocabulary (`module`, `interface`, `implementation`, `depth`, `seam`, `adapter`, `leverage`, `locality`, deletion test).

## Rules

- **No Browser & No HTML:** Do NOT open a browser and do NOT write HTML, `.md`, `GLOSSARY.md`, or `docs/adr/` files into the repository or temp directory (other than explicit `os.tmpdir()` JSON/output fallback if requested).
- Scope strictly to touched files/modules in the diff.
- Do NOT edit files or auto-patch directly; report findings only for the Finding -> Fix -> Report engine.
- Emit ONLY structured JSON: `{"findings":[{"title","file","severity","description","recommendation"}],"summary":"..."}`.
