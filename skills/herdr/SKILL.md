---
name: herdr
description: "Control Herdr, a terminal multiplexer for coding agents. Use only when the user explicitly mentions Herdr or asks to use Herdr to inspect or control panes, tabs, workspaces, commands, or another agent. Do not use merely because a task could benefit from a background terminal, delegation, or parallel work. Requires HERDR_ENV=1."
---

# Herdr

Verify `test "${HERDR_ENV:-}" = 1` before issuing commands; if unset, stop. Run `herdr --help` or `herdr <group>` (`agent`, `pane`, `workspace`, `tab`) if you need less common options. Never run bare `herdr` (it opens the TUI) or `herdr server stop`.

## Primitives & Caller Context

- Handles: workspace `w1`, tab `w1:t1`, pane `w1:p1`. Herdr exports `$HERDR_WORKSPACE_ID`, `$HERDR_TAB_ID`, and `$HERDR_PANE_ID`.
- Use `--current` or explicit IDs/agent names (never rely on UI focus). Parse IDs from JSON responses.
- `pane` commands control raw terminals; `agent` commands control recognized coding agents (`idle`, `working`, `blocked`, `done`, `unknown`). Both `idle` and `done` mean ready for input; `blocked` means an approval/question prompt is active.

Discover state:
```bash
herdr pane list --workspace "$HERDR_WORKSPACE_ID"
herdr agent list
```

## Coordinate Neighboring Agents

- Split only when needed (`herdr pane split --current --direction right --cwd "$PWD" --no-focus`, or `down` for tall/narrow panes) and start an agent with `herdr agent start <name> --kind <kind> --pane <pane-id>`.
- Send prompts and wait cleanly:
  ```bash
  herdr agent prompt <target> "<text>" --wait --timeout 120000
  ```
  `--wait` waits for `working`/`blocked` activity and settles on `idle`, `done`, or `blocked` (rejects with `agent_blocked` if already waiting on a prompt). Use `herdr agent wait <target> --until blocked` only when waiting for a specific state, and `herdr agent send-keys <target> esc` / `ctrl+c` for interactive keys.
- Read output cleanly:
  ```bash
  herdr agent get <target>
  herdr agent read <target> --source recent-unwrapped --lines 120
  ```
  - Use `--source recent-unwrapped` (soft wraps joined) when reading replies and transcripts.
  - Use `--source visible` only for short status/viewport checks (avoid reading full replies from `visible`, which includes full-screen TUI bars/padding).
  - If an agent runs on the terminal's alternate screen and the reply is truncated or heavily obscured by TUI framing, ask it as a fallback to write its complete Markdown reply into `os.tmpdir()` and return only the file path, then read and delete that temp file.

## Run Ordinary Commands

```bash
herdr pane run <pane-id> "npm test"
herdr pane wait-output <pane-id> --match "pass" --timeout 120000
herdr pane read <pane-id> --source recent-unwrapped --lines 120
```

## Safety

- Always pass `--no-focus` for background splits/commands unless asked to switch focus.
- Do not close panes, tabs, or workspaces you did not create without explicit permission.
