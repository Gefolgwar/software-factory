---
name: security
description: Headless diff-scoped security audit emitting structured JSON findings with no CLAUDE-SECURITY-* artifacts or direct auto-patching.
---

# Headless Security Audit (`/security`)

Audit vulnerabilities introduced or exposed by the diff (sources, sinks, auth/validation guards, injection, path traversal, secrets).

## Rules

- **Zero Security Artifacts & No Auto-Patching:** Do NOT create `CLAUDE-SECURITY-*` directories or files, do NOT write `.md`/HTML files in the target repository, and do NOT edit files outside the Finding -> Fix -> Report engine (use `os.tmpdir()` only for requested output fallback).
- Scope strictly to touched files and diff hunks.
- Emit ONLY structured JSON: `{"findings":[{"title","file","severity","description","recommendation"}],"summary":"..."}`.
