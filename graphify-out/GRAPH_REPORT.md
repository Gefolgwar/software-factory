# Graph Report - software-factory  (2026-12-29)

## Corpus Check
- 1 files · ~122,871 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 407 nodes · 625 edges · 24 communities (22 shown, 2 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 25 edges (avg confidence: 0.81)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- German Exam QA Audit Skills
- OpenProject Docker Compose Stack
- Software Factory Orchestration
- Content Copy and Fetch Tools
- Live Dashboard Session Detection
- Factory Config and Shared Utilities
- Listening Check QA Rules
- Rich-Text Justify Tool
- Paragraph Restructure Tool
- CLI Commands Documentation UI
- Live Server and OpenCode Sessions
- Run Journal and State Persistence
- Stimulus Structure Inspector
- Live State and Task Aggregation
- Governance and Entry Point Docs
- Document Deep Diff Tool
- Node Package Metadata
- Project Agent Instructions
- Factory Install and Entry Points
- Agent Session Resolution
- Assignment and Run State Normalization
- OpenProject and GitHub State Readers
- Centralized Skill Store
- OpenProject Docker Deployment

## God Nodes (most connected - your core abstractions)
1. `buildLiveState()` - 22 edges
2. `Canonical Factory Pipeline` - 11 edges
3. `main()` - 9 edges
4. `Unified Numbering Standard (digits with dot, letters with paren)` - 9 edges
5. `createRunJournal()` - 8 edges
6. `db` - 8 edges
7. `openproject` - 8 edges
8. `Test Audit Skill (Pairwise Reference Compare)` - 8 edges
9. `validateFactoryConfig()` - 7 edges
10. `Sprachbausteine Teil 1 QA Audit and Auto-Fix Skill` - 7 edges

## Surprising Connections (you probably didn't know these)
- `Risk-Routed Reviews (Code, UX, UI Design, Security)` --semantically_similar_to--> `Canonical Factory Pipeline`  [INFERRED] [semantically similar]
  Workflow screenshoot.png → skills/factory/SKILL.md
- `Orchestrator Runs Up to 3 Jobs with Own Worktree, Branch, PR` --semantically_similar_to--> `Parallel Specs in Isolated Git Worktrees`  [INFERRED] [semantically similar]
  Workflow screenshoot.png → skills/factory/SKILL.md
- `Gate (checks.sh script)` --semantically_similar_to--> `Prerequisite Gating & Stage Checkpoints`  [INFERRED] [semantically similar]
  Workflow screenshoot.png → skills/factory/SKILL.md
- `Live Panel Installation` --semantically_similar_to--> `Single Live Panel`  [INFERRED] [semantically similar]
  docs/INSTALL.md → README.md
- `seedActiveOrchestratorRun()` --calls--> `createRunJournal()`  [EXTRACTED]
  test/live.test.mjs → src/journal.mjs

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Development Principles** — agents_think_before_coding, agents_simplicity_first, agents_surgical_changes, agents_goal_driven_execution [EXTRACTED 1.00]
- **ExamDE Module QA Check Skills** — project_skills_examde_hoerenundschreiben_teil1_check_skill_audit, project_skills_examde_lesen_teil1_check_skill_audit, project_skills_examde_lesen_teil2_check_skill_audit, project_skills_examde_lesen_teil3_check_skill_audit, project_skills_examde_lesen_teil4_check_skill_audit, project_skills_examde_lesenundschreiben_check_skill_audit, project_skills_examde_schreiben_teil1_check_skill_audit, project_skills_examde_sprachbausteine_teil1_check_skill_audit, project_skills_examde_sprachbausteine_teil2_check_skill_audit [EXTRACTED 1.00]
- **ExamDE Hören QA Audit Suite** — project_skills_examde_audit_tests_skill_alias, project_skills_examde_hoeren_teil1_check_skill_document, project_skills_examde_hoeren_teil2_check_skill_document, project_skills_examde_hoeren_teil3_check_skill_document, project_skills_examde_hoeren_teil4_check_skill_document, project_skills_readme_central_store [INFERRED 0.85]
- **Firestore Content Fix Workflow (Backup, Dry-Run, Verify)** — project_skills_examde_lesenundschreiben_check_skill_firestore_content_fix_protocol, project_skills_examde_sprachbausteine_teil1_check_skill_firestore_write_verify_procedure, project_skills_examde_test_audit_skill_copy_creation_workflow [INFERRED 0.85]
- **Read-Only Diff-Scoped Audit Suite** — skills_code_review_skill_dual_axis_code_review, skills_improve_codebase_architecture_skill_architecture_audit, skills_security_skill_security_audit [INFERRED 0.85]
- **Rich-Text Rendering Invariants Across ExamDE Modules** — project_skills_examde_lesenundschreiben_check_skill_rich_text_render_mechanics, project_skills_examde_test_audit_references_06_pairwise_reference_compare_justify_criterion_i1, project_skills_examde_test_audit_references_06_pairwise_reference_compare_paragraph_criterion_i2, project_skills_examde_hoerenundschreiben_teil1_check_skill_numbering_standard [INFERRED 0.85]
- **Software Factory Orchestration Model** — readme_senior_coordinator, readme_skills_first_native_orchestration, readme_live_panel, deploy_agents_template_senior_coordinator, deploy_agents_template_spec_orchestrator [INFERRED 0.85]
- **Software Factory Spec Lifecycle Skills** — skills_grilling_skill_interactive_grilling, skills_to_spec_skill_headless_spec_synthesis, skills_to_tickets_skill_headless_ticket_breakdown, skills_tdd_skill_tdd_workflow, skills_code_review_skill_dual_axis_code_review, skills_improve_codebase_architecture_skill_architecture_audit, skills_security_skill_security_audit [INFERRED 0.85]

## Communities (24 total, 2 thin omitted)

### Community 0 - "German Exam QA Audit Skills"
Cohesion: 0.06
Nodes (26): Transcription in groupExplanation, Article Heading tight Left-Aligned + Justified Body Pattern, Zuordnung Mutual Exclusivity Rule E4, Stimulus Heading Bold Rule I3, Two-Group Multiple-Choice Structure (Teil 2), Forum Post Label (left) + Body (justify) Pattern, Single X Marker and Three Distinct Letters Invariant, TOP N Headings Bold and Left-Aligned Rule I7 (+18 more)

### Community 1 - "OpenProject Docker Compose Stack"
Cohesion: 0.06
Nodes (34): command, condition, container_name, environment, healthcheck, image, restart, volumes (+26 more)

### Community 2 - "Software Factory Orchestration"
Cohesion: 0.09
Nodes (34): Dual-Axis Code Review, Spec Axis, Standards Axis, Canonical Factory Pipeline, Event-Driven Waiting (No Timeout Polling), Nested Loop-Spec (Max Depth 2), Parallel Specs in Isolated Git Worktrees, Prerequisite Gating & Stage Checkpoints (+26 more)

### Community 3 - "Content Copy and Fetch Tools"
Cohesion: 0.10
Nodes (26): apply, args, force, main(), outDir, parsePath(), patchFile, readBefore() (+18 more)

### Community 4 - "Live Dashboard Session Detection"
Cohesion: 0.11
Nodes (24): claudeSessionJsonlPath(), detectFactorySkillInSessionJsonl(), detectModelFromText(), detectProviderPause(), extractGithubRepoFromUrl(), isEntrypoint, isPaneAssignedToTask(), isValidDetectedModel() (+16 more)

### Community 5 - "Factory Config and Shared Utilities"
Cohesion: 0.11
Nodes (23): isNonEmptyProjectRef(), isNonEmptyString(), isPositiveInteger(), REQUIRED_STATUSES, validateFactoryConfig(), CANONICAL_GITHUB_TYPES, CONSTITUTION_RELATIVE_PATH, defaultExec() (+15 more)

### Community 6 - "Listening Check QA Rules"
Cohesion: 0.11
Nodes (12): audit-tests Skill Alias, Canonical Reference original-test-1 (Teil 1), Hören - Teil 1 Check Skill, groupExplanation Transcription, UI Action Checklist Defect Report, Teil 2 Four Audio Files per Exercise, Hören - Teil 2 Check Skill, Transcription Inside explanation (Teil 2) (+4 more)

### Community 7 - "Rich-Text Justify Tool"
Cohesion: 0.12
Nodes (14): ALL_KEYS, args, ARRAY_FIELDS, check, DIRECT_FIELDS, doc, inFile, justify() (+6 more)

### Community 8 - "Paragraph Restructure Tool"
Cohesion: 0.12
Nodes (14): ALL_KEYS, args, ARRAY_FIELDS, byKey, check, consider(), DIRECT_FIELDS, doc (+6 more)

### Community 9 - "CLI Commands Documentation UI"
Cohesion: 0.21
Nodes (11): COMMAND_GROUPS, commandId(), escapeHtml(), renderCommand(), renderDocsHtml(), renderGroup(), renderOptions(), renderStageRows() (+3 more)

### Community 10 - "Live Server and OpenCode Sessions"
Cohesion: 0.13
Nodes (8): detectFactorySkillInOpenCodeParts(), listOpenCodeSessions(), PIPELINE_STAGES, renderDashboardHtml(), resolveOpenCodeDbPath(), sendJson(), startLiveServer(), refresh()

### Community 11 - "Run Journal and State Persistence"
Cohesion: 0.24
Nodes (8): createNullJournal(), createRunJournal(), generateRunId(), readRunEvents(), resolveStateDir(), safeEmit(), seedActiveOrchestratorRun(), seedJournal()

### Community 12 - "Stimulus Structure Inspector"
Cohesion: 0.15
Nodes (7): args, byCoord, check, coords, inputs, onlyCoord, outliers

### Community 13 - "Live State and Task Aggregation"
Cohesion: 0.23
Nodes (13): buildLiveState(), buildOpenProjectTasks(), classifyChildKind(), collectProjectSpecPipelines(), hasParentCycle(), isClosedOpStatus(), nestWorkPackages(), normalizeOpStatusToCanonical() (+5 more)

### Community 14 - "Governance and Entry Point Docs"
Cohesion: 0.17
Nodes (9): Software Factory Entry Point Template, Senior Coordinator Mode, Spec Orchestrator Mode, Software Factory Trigger Rule, Constitution Governance, Project Constitution Template, Contribution Guide Engineering Rules, Harness-Independent Entry Point (+1 more)

### Community 15 - "Document Deep Diff Tool"
Cohesion: 0.18
Nodes (10): A, args, B, byKind, files, ignore, ignoreIdx, lastSeg() (+2 more)

### Community 16 - "Node Package Metadata"
Cohesion: 0.20
Nodes (9): description, engines, node, name, scripts, live, test, type (+1 more)

### Community 17 - "Project Agent Instructions"
Cohesion: 0.28
Nodes (3): Project Agent Instructions, Read GRAPH_REPORT.md First, Claude Code Instructions

### Community 18 - "Factory Install and Entry Points"
Cohesion: 0.29
Nodes (6): Live Panel Installation, /factory Command, Single Live Panel, Senior -> Per-Spec Orchestrators, Skills-First Native Orchestration, Software Factory

### Community 19 - "Agent Session Resolution"
Cohesion: 0.38
Nodes (7): findClaudeSessionForAgent(), findOpenCodeSessionForAgent(), isPidAlive(), listClaudeSessions(), matchTerminalTitle(), normalizeFsPath(), resolveAgentFactorySkill()

### Community 20 - "Assignment and Run State Normalization"
Cohesion: 0.53
Nodes (6): collectAssignments(), humanizeDetail(), normalizeState(), normalizeTask(), reduceRuns(), structuredErrorMessage()

### Community 21 - "OpenProject and GitHub State Readers"
Cohesion: 0.67
Nodes (4): extractParentKey(), readOpenProjectState(), readGithubIssue(), request()

## Knowledge Gaps
- **45 isolated node(s):** `Transcription in groupExplanation`, `Article Heading tight Left-Aligned + Justified Body Pattern`, `Stimulus Heading Bold Rule I3`, `Two-Group Multiple-Choice Structure (Teil 2)`, `Forum Post Label (left) + Body (justify) Pattern` (+40 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 184 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **2 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `readOpenProjectState()` connect `OpenProject and GitHub State Readers` to `Live Dashboard Session Detection`, `Live State and Task Aggregation`?**
  _High betweenness centrality (0.006) - this node is a cross-community bridge._
- **What connects `Transcription in groupExplanation`, `Article Heading tight Left-Aligned + Justified Body Pattern`, `Stimulus Heading Bold Rule I3` to the rest of the system?**
  _45 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `German Exam QA Audit Skills` be split into smaller, more focused modules?**
  _Cohesion score 0.05757575757575758 - nodes in this community are weakly interconnected._
- **Should `OpenProject Docker Compose Stack` be split into smaller, more focused modules?**
  _Cohesion score 0.05714285714285714 - nodes in this community are weakly interconnected._
- **Should `Software Factory Orchestration` be split into smaller, more focused modules?**
  _Cohesion score 0.08912655971479501 - nodes in this community are weakly interconnected._
- **Should `Content Copy and Fetch Tools` be split into smaller, more focused modules?**
  _Cohesion score 0.10483870967741936 - nodes in this community are weakly interconnected._
- **Should `Live Dashboard Session Detection` be split into smaller, more focused modules?**
  _Cohesion score 0.10591133004926108 - nodes in this community are weakly interconnected._