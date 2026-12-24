---
name: improve-codebase-architecture
description: Read-only diff-scoped architecture audit using deep-module design vocabulary, reporting ranked deepening opportunities in plain text for the orchestrator to turn Strong findings into loop-specs.
---

# Improve Codebase Architecture (`/improve-codebase-architecture`)

Evaluate the touched files, commits, and their immediate neighboring modules for architectural friction and module-deepening opportunities, inspired by deep-module codebase design.

## Design Vocabulary

- **Module:** A cohesive unit of functionality with a clear boundary (file, directory, or package).
- **Interface vs. Implementation:** A *deep* module hides substantial complexity behind a small, stable interface. A *shallow* module exposes nearly as much surface area as its implementation.
- **Seam:** A clean boundary where behavior can be tested or swapped without mocking internals.
- **Adapter:** A thin boundary layer isolating external I/O, CLI, or API specifics from core logic.
- **Leverage & Locality:** Changes to one concept should stay localized to one place instead of rippling across many small files.
- **Deletion Test:** Ask whether a thin wrapper, pass-through helper, or fragmented layer could be folded into a deeper module without losing clarity.

## Rules

- **Headless, Text-Only, Zero Files:** Do **NOT** edit repository files, open a browser, or create any HTML reports, `.md` files, `GLOSSARY.md`, `docs/adr/`, or temporary files in the repository or `os.tmpdir()`.
- **Exact Scope:** Inspect only the requested commit range / diff for the current spec and the directly adjacent modules it touches. Do not audit unrelated parts of the codebase.
- **Output in Your Pane:** Write your entire report as concise plain text directly in your reply so the orchestrator can read it and decide whether to spawn `loop-spec` issues.

## What to Look For

1. Concepts split across multiple shallow files or pass-through wrappers that fail the deletion test.
2. Leaky abstractions, overly wide interfaces, or tight coupling between core logic and I/O/transport details.
3. Poor locality where a single behavioral change requires synchronized edits across scattered modules.
4. Untestable or brittle seams where consolidating or introducing a clean boundary would materially improve testability.

## Report Format

For each genuine opportunity found, report:
- **Strength:** `Strong` | `Worth exploring` | `Speculative`
  - Use **`Strong`** only for high-leverage, concrete architectural improvements with clear payoff in depth, locality, or testability.
  - Use `Worth exploring` or `Speculative` for lower-confidence or marginal ideas (the orchestrator only acts on `Strong` findings).
- **Affected Files:** exact file paths.
- **Problem:** 1–3 sentences describing the architectural friction.
- **Deepening Direction:** plain-language description of how to consolidate/deepen the module(s) and what seam/testability gain it unlocks (do not over-design interfaces upfront — the `loop-spec` grilling phase will refine them).

If no genuine architectural issues exist in the diff, reply clearly: `No Strong architectural opportunities found.`
