# Software Factory — Installation & Deployment Guide

This package is self-contained (zero npm dependencies) and bundles:
- `bin/factory-cli.mjs` + `src/` — deterministic CLI & orchestration runtime
- `skills/` — centralized **global** skill store (`factory`, `herdr`, `grilling`, `to-spec`, `to-tickets`, `tdd`, `code-review`, `architecture`, `security`, `pr`)
- `project-skills/` — centralized **project-specific** skill store (`project-skills/<project-name>/<skill-name>/SKILL.md`)
- `deploy/` — Docker Compose for OpenProject 15 + config/constitution templates
- `scripts/setup.ps1` — one-command Windows setup script
- `scripts/provision-live-link.ps1` — adds the `Factory Live` link to the OpenProject user profile

---

## 1. Prerequisites on a New Machine

- **Node.js** >= 20 (`node -v`)
- **Git** & **GitHub CLI** (`gh auth login`)
- **Herdr** installed and running (`HERDR_ENV=1`) with at least one agent harness (`claude`, `codex`, `gemini`, `opencode`, etc.)
- **Docker Desktop** (for local OpenProject)

---

## 2. Quick Setup (Automated)

Extract or clone `software-factory`, then run from PowerShell:

```powershell
# Basic setup: installs factory-cli globally and links ONLY /factory into ~/.claude/skills/factory and ~/.claude-five/skills/factory (when present)
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1

# Full setup with local OpenProject in Docker (default port 18321) + project + 5-column Board + API token:
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1 -WithOpenProject -Port 18321 -Project software-factory -UserLogin gefolgwar
```

Restart your Herdr session / terminal afterwards so the new `OPENPROJECT_BASE_URL` and `OPENPROJECT_API_TOKEN` user environment variables take effect.

---

## 3. Manual Setup (Step by Step)

### A. Install `factory-cli` and Orchestrator Skill (No Context Bloat)
1. In the `software-factory` folder:
   ```powershell
   npm link
   ```
2. Expose **only** the orchestrator `/factory` skill to Claude Code so worker panes and other harnesses do not load all skills into every context window:
2. Expose **only** the orchestrator `/factory` skill to Claude Code so worker panes and other harnesses do not load all skills into every context window. Repeat for each profile you use (`~/.claude`, `~/.claude-five`):
   ```powershell
   New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.claude\skills" | Out-Null
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.claude\skills\factory" -Target "<path-to-software-factory>\skills\factory"
   New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.claude-five\skills" | Out-Null
   New-Item -ItemType Junction -Path "$env:USERPROFILE\.claude-five\skills\factory" -Target "<path-to-software-factory>\skills\factory"
   ```
   *(All other global skills remain in the single `software-factory/skills/` store and are injected by path into worker prompts only when needed — they are read from the local `software-factory` skill store, not from a Claude Code plugin.)*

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

### C. Start the Live Panel and Link It in OpenProject
1. Start one live panel for all OpenProject projects:
   ```powershell
   factory-cli live
   # http://127.0.0.1:18322
   ```
   Use `--port`, `--host`, `--interval`, and `--no-model-detect` as needed. Keep it running in a dedicated Herdr pane or terminal.
2. Add the link to the OpenProject user profile:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\provision-live-link.ps1 -Port 18322 -UserLogin gefolgwar
   ```
   The script is idempotent, removes old `Factory Live` project-overview widgets, creates a `Factory Live` user custom field, and sets its Markdown link value for the selected user. `scripts/setup.ps1 -WithOpenProject` runs it automatically.
3. The panel derives pipeline state, stage progression, and active orchestrator/pane assignments from GitHub Issues (`stage:*` labels and issue metadata), plus `herdr api snapshot` and the OpenProject API, with zero local state files. If Herdr or OpenProject is temporarily unavailable, the panel keeps showing GitHub runs and a warning.
4. Model names are best-effort detected from agent pane buffers and Claude session files.

---

## 4. Connecting Any Existing Project

Inside the target repository:
1. Copy `deploy/factory.template.json` to `.claude/factory.json` and update:
   - `openproject.project` (OpenProject project identifier)
   - `git.defaultBranch`
   - `checks.test`, `checks.lint` (and optional `checks.typecheck`)
   - `"herdr": { "poolOnly": true }` — uses only open idle panes in your current Herdr space (`HERDR_WORKSPACE_ID`), never spawning extra panes.
   - `"worktree": false` *(optional, defaults to `true`)* — executes tickets sequentially directly in the repo directory without creating temporary `git worktree` copies on disk (forces `maxConcurrency: 1`).
2. Create `docs/constitution.md` (using `deploy/constitution.template.md` / Spec-Kit `/speckit.constitution` structure) and fill in project principles and governance rules.
3. Commit `.claude/factory.json` and `docs/constitution.md` so `git status` is clean.
4. Verify the native toolchain and OpenProject connection:
   ```powershell
   gh auth status
   git -C <target-repo> remote -v
   herdr api snapshot
   factory-cli op list --cwd <target-repo>
   ```
   Start `factory-cli live` to confirm the target project and its GitHub issues appear in the panel.

*(You can also run `.\scripts\setup.ps1 -TargetRepo <path> -Project <op-project>` to scaffold these two files automatically.)*

---

## 5. Centralized Skill Store (`skills/` & `project-skills/`)

- **Global skills**: stored in `software-factory/skills/<skill-name>/SKILL.md`.
- **Project-specific skills** (e.g. installed via `find-skill` for UI, DB, or deploy): place them in:
  ```text
  software-factory/project-skills/<openproject-project-or-repo-name>/<skill-name>/SKILL.md
  ```
  (Repo-local `<repo>/.agents/skills/<skill-name>/SKILL.md` is also discovered automatically.)
- Inspect what the orchestrator sees for a project by listing the matching `SKILL.md` files in `skills/` and `project-skills/<openproject-project-or-repo-name>/`, plus repo-local `<target-repo>/.agents/skills/`.
- Inspect available agent panes in your current Herdr space with native Herdr commands:
  ```powershell
  herdr pane list --workspace $env:HERDR_WORKSPACE_ID
  herdr agent list
  ```
- During `/factory`, the orchestrator uses native `gh`, `git`, `herdr`, and `graphify` commands plus `factory-cli op` for OpenProject, reads only the compact skill index, and injects the exact `SKILL.md` paths into each Herdr agent prompt (compatible with `claude`, `codex`, `gemini`, `opencode`, etc.). Use `factory-cli live` to monitor active runs and assigned panes.
