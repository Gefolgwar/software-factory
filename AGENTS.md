# Project Agent Instructions

Canonical instructions for every agent working in `software-factory`, regardless of harness (Claude Code, OpenCode, Codex, etc.). `CLAUDE.md` imports this file for Claude Code compatibility.

## Development Principles

### 1. Think Before Coding

Don't assume. Don't hide confusion. Surface tradeoffs.

**Before implementing:**

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

---

### 2. Simplicity First

Minimum code that solves the problem. Nothing speculative.

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.
- **Ask yourself:** _"Would a senior engineer say this is overcomplicated?"_ If yes, simplify.

---

### 3. Surgical Changes

Touch only what you must. Clean up only your own mess.

**When editing existing code:**

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.

**When your changes create orphans:**

- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

> **The test:** Every changed line should trace directly to the user's request.

---

### 4. Goal-Driven Execution

Define success criteria. Loop until verified.

**Transform tasks into verifiable goals:**

- `"Add validation"` → `"Write tests for invalid inputs, then make them pass"`
- `"Fix the bug"` → `"Write a test that reproduces it, then make it pass"`
- `"Refactor X"` → `"Ensure tests pass before and after"`

For multi-step tasks, state a brief plan before executing.

---

### 5. Communication & Addressing
- Always address the user by the name Gefolgwar.
- **EVERY response MUST start with the name Gefolgwar.**

---

### 6. Language Policy

- You may converse with the user in any language (Ukrainian, English, German, or any other language the user chooses).
- Always reply in the same language the user used in their latest message.
- All documentation and artifacts published to GitHub or OpenProject MUST be written exclusively in English. This includes specs, tickets, issue/PR titles and bodies, comments, commit messages, work package text, review findings, and any other published text.
- Internal reasoning and temporary files may use any language, but anything that leaves the machine through GitHub or OpenProject must be English.

---

### This Project

**Read `graphify-out/GRAPH_REPORT.md` first** before doing anything else.

---
