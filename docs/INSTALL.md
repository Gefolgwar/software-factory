# Software Factory — Installation & Deployment Guide

This package is self-contained (zero npm dependencies) and bundles:
- `src/live.mjs` — standalone Live Panel automatically reading from Herdr, GitHub (`gh`), and OpenProject API v3
- `skills/` — centralized **global** skill store (`factory`, `herdr`, `grilling`, `to-spec`, `to-tickets`, `tdd`, `code-review`, `improve-codebase-architecture`, `security`)
- `project-skills/` — centralized **project-specific** skill store (`project-skills/<project-name>/<skill-name>/SKILL.md`)
- `deploy/` — Docker Compose for OpenProject 15 + config/constitution templates

---

## 1. Prerequisites on a New Machine

- **Node.js** >= 20 (`node -v`)
- **Git** & **GitHub CLI** (`gh auth login`)
- **Herdr** installed and running (`HERDR_ENV=1`) with at least one agent harness (`claude`, `codex`, `gemini`, `opencode`, etc.)
- **Docker Desktop** (for local OpenProject)

---

## 2. Quick Setup (Repository-Based)

Software Factory setup is harness-independent: the target repository carries its own instructions, and the harness stays stock and untouched. Software Factory never modifies harness settings, providers, models, permissions, plugins, or API keys.

To connect a repository, follow [Section 4](#4-connecting-any-existing-project): copy `deploy/AGENTS.template.md` to `AGENTS.md`, replace `<path-to-software-factory>`, copy `deploy/factory.template.json` to `factory.json`, and create `docs/constitution.md`. Commit those files so `git status` is clean.

---

## 3. Manual Setup (Step by Step)

### A. Harness Entry Point

No harness-specific installation is needed. Any harness that reads `AGENTS.md` in the repository root (OpenCode, Claude Code, Codex, and others) receives the Software Factory instructions directly from the target repository.

From the target repository root, invoke Software Factory by writing `/factory <prompt>` or `Software Factory: <prompt>` (the universal fallback for harnesses that reject or transform unknown slash commands). Do not install harness junctions, custom launchers, or copies of provider/API-key configuration, and do not modify `~/.config/opencode`, `~/.claude`, or `~/.agents`.

All skills remain in the single `software-factory/skills/` store and are read by agents through the absolute paths supplied in `AGENTS.md`.

### B. Deploy OpenProject in Docker
1. Copy `deploy/docker-compose.yml` to your OpenProject data folder (e.g. `D:\openproject\docker-compose.yml`).
2. Create `.env` beside `docker-compose.yml`:
   ```env
   OPENPROJECT_PORT=18321
   OPENPROJECT_DB_PASSWORD=choose_a_db_password
   OPENPROJECT_SECRET_KEY_BASE=generate_a_48_char_random_string
   ```
3. Start OpenProject:
   ```powershell
   docker compose up -d
   ```
4. Wait until `http://localhost:18321/health_checks/default` returns `200`, then sign in with `admin` / `admin` (change password on first login).
5. Generate an API token in **My Account → Access tokens → + API token** and set user environment variables:
   - `OPENPROJECT_BASE_URL=http://localhost:18321`
   - `OPENPROJECT_API_TOKEN=<your-token>`
6. Create a project (e.g. `software-factory`), enable modules (`Work package tracking`, `Time and costs`, `Boards`, `Activity`), enable types (`Feature`, `Task`, `Bug`), and create a 5-column Board matching statuses `New`, `In progress`, `In testing`, `Closed`, `On hold`.

### C. Start the Live Panel
1. Start one live panel for all OpenProject projects:
   ```powershell
   npm run live
   # or: node src/live.mjs
   # http://127.0.0.1:18322
   ```
   Use `--port`, `--host`, `--state-dir`, `--interval`, and `--no-model-detect` as needed. Keep it running in a dedicated Herdr pane or terminal.
2. The panel reads automatically from `herdr api snapshot`, GitHub (`gh`), and the OpenProject API (plus optional run journals in `~/.software-factory/runs/*.jsonl`, overridable via `FACTORY_STATE_DIR`). If Herdr or OpenProject is temporarily unavailable, the panel keeps showing available data and a warning.
3. Model names are best-effort detected from agent pane buffers. To pin one manually, add `{"<pane-id>": "<model>"}` to `~/.software-factory/agent-models.json` and restart the panel (or wait for the next refresh).

---

## 4. Connecting Any Existing Project

Inside the target repository:
1. Copy `deploy/AGENTS.template.md` to `AGENTS.md` in the repo root and replace `<path-to-software-factory>` with the absolute path to your `software-factory` checkout (for example `D:\Project\software-factory`).
2. Copy `deploy/factory.template.json` to `factory.json` in the repo root (`.claude/factory.json` is still supported as a legacy fallback) and update:
   - `openproject.project` (OpenProject project identifier)
   - `git.defaultBranch`
   - `checks.test`, `checks.lint` (and optional `checks.typecheck`)
   - `"herdr": { "poolOnly": true }` — uses only open idle panes in your current Herdr space (`HERDR_WORKSPACE_ID`), never spawning extra panes.
   - `"worktree": false` *(optional, defaults to `true`)* — executes tickets sequentially directly in the repo directory without creating temporary `git worktree` copies on disk (forces `maxConcurrency: 1`).
3. Create `docs/constitution.md` (using `deploy/constitution.template.md` / Spec-Kit `/speckit.constitution` structure) and fill in project principles and governance rules.
4. Commit `AGENTS.md`, `factory.json`, and `docs/constitution.md` so `git status` is clean.
5. Verify directly:
   ```powershell
   gh auth status
   herdr pane list --workspace $env:HERDR_WORKSPACE_ID
   ```
6. From the target repository root, start Software Factory with `/factory <prompt>` or `Software Factory: <prompt>` in any pane of any Herdr space. That pane becomes a Senior coordinator; multiple Seniors may run concurrently, each in its own universe, and every Senior after the first creates its own `.worktrees/senior-<id>` worktree on `senior/<id>`. The agent reads `AGENTS.md`, loads the skills by absolute path, and selects Senior coordinator or Spec Orchestrator mode from the request.

Software Factory setup never modifies harness settings, providers, models, permissions, plugins, or API keys.

---

## 5. Centralized Skill Store (`skills/` & `project-skills/`)

- **Global skills**: stored in `software-factory/skills/<skill-name>/SKILL.md`.
- **Project-specific skills** (e.g. installed via `find-skill` for UI, DB, or deploy): place them in:
  ```text
  software-factory/project-skills/<openproject-project-or-repo-name>/<skill-name>/SKILL.md
  ```
  (Repo-local `<repo>/.agents/skills/<skill-name>/SKILL.md` is also discovered automatically.)
- Inspect available agent panes in your current Herdr space:
  ```powershell
  herdr pane list --workspace $env:HERDR_WORKSPACE_ID
  ```
- During `/factory`, the orchestrator reads only the compact skill index and injects the exact `SKILL.md` paths into each Herdr agent prompt (compatible with `claude`, `codex`, `gemini`, `opencode`, etc.).
