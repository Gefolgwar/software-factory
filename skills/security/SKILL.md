---
name: security
description: Read-only diff-scoped security audit of sources, sinks, guards, injection, traversal, and secrets, reporting concise human-readable findings.
---

# Security Audit (`/security`)

Audit vulnerabilities introduced or exposed by the requested diff (sources, sinks, auth/validation guards, injection, path traversal, secrets).

## Rules

- **Zero Security Artifacts & No Auto-Patching:** Do NOT create `CLAUDE-SECURITY-*` directories or files, do NOT write `.md`/HTML files in the target repository, and do NOT edit files.
- Scope strictly to touched files and diff hunks.
- **Concise Human Report:** Reply in plain English with a short list of real vulnerabilities (file, severity, issue, recommendation), or state clearly that no issues were found.
