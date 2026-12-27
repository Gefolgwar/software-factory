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

- Always discover and reuse existing idle/done agent panes across all tabs of `$HERDR_WORKSPACE_ID` first (`herdr pane list --workspace "$HERDR_WORKSPACE_ID"` and `herdr agent list`). Never run `herdr tab create`, `herdr workspace create`, `herdr pane split`, or `herdr agent start` when running under `/factory` (Existing-Pool Only) or unless the user explicitly asks to create a new pane/tab.
- Only when explicitly requested outside `/factory` pool mode: split (`herdr pane split --current --direction right --cwd "$PWD" --no-focus`, or `down` for tall/narrow panes) and start an agent with `herdr agent start <name> --kind <kind> --pane <pane-id>`.
- Send prompts and wait cleanly without timeout polling:
  ```bash
  herdr agent prompt <target> "<text>"
  herdr agent wait <target>
  ```
  Run `herdr agent wait <target>` (or `herdr agent prompt <target> "<text>" --wait`) without `--timeout` and without `--until idle` — Herdr's wait is event-driven and settles immediately on `idle`, `done`, or `blocked` (`--until idle` misses unfocused `done` and `blocked` states; `agent prompt --wait` rejects with `agent_blocked` if already waiting on a prompt). When the calling harness supports background shell commands with completion notifications (such as `run_in_background: true`), run `herdr agent wait <target>` in the background instead of blocking on a foreground timeout; use `herdr agent wait <target> --until blocked` only when waiting for a specific state, and `herdr agent send-keys <target> esc` / `ctrl+c` for interactive keys.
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
