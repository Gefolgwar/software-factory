# [PROJECT_NAME] Constitution

<!--
  Spec-Kit Constitution Template (adapted for Software Factory).
  Replace every [ALL_CAPS_TOKEN] placeholder with concrete, declarative project rules.
  Keep lines readable and remove unused placeholders before committing.
-->

## Core Principles

### I. [PRINCIPLE_1_NAME]
[PRINCIPLE_1_DESCRIPTION]

### II. [PRINCIPLE_2_NAME]
[PRINCIPLE_2_DESCRIPTION]

### III. Test-First (NON-NEGOTIABLE)
Tests are written before implementation at public seams (Red -> Green -> Refactor) and must fail before code is written. All configured test, lint, and type checks must pass before completion.

### IV. [PRINCIPLE_4_NAME]
[PRINCIPLE_4_DESCRIPTION]

### V. Simplicity & Minimalism
Keep changes minimal, cohesive, and scoped directly to the specification. Avoid speculative abstractions and never commit secrets, temporary scratch directories, or generated report artifacts.

## [SECTION_2_NAME]
[SECTION_2_CONTENT]

## [SECTION_3_NAME]
[SECTION_3_CONTENT]

## Governance

- This constitution supersedes conflicting ad-hoc practices across specs, tickets, reviews, and implementations.
- Amendments require documenting the rationale, updating dependent templates/guides, and bumping the semantic version below (`MAJOR` for incompatible governance changes, `MINOR` for new principles/sections, `PATCH` for clarifications).
- Pull requests and quality reviews verify compliance with all active principles; any added complexity must be explicitly justified.

**Version:** 1.0.0 | **Ratified:** YYYY-MM-DD | **Last Amended:** YYYY-MM-DD
