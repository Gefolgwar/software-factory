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

## Coordinate Agents & Workspaces

- **Ownership:** In `/factory` Senior mode (any pane of any Herdr space), that pane becomes a Senior; multiple Seniors may run concurrently, each with its own universe. Before dispatching anything, a Senior counts active Seniors across all Herdr spaces (`herdr agent list` / `herdr api snapshot`): if more than one Senior is working (`seniorCount > 1`), it creates its own isolated worktree `.worktrees/senior-<id>` on branch `senior/<id>` (`git worktree add -b senior/<id> .worktrees/senior-<id> <targetBranch>`) and uses it as its universe root; the first Senior with `seniorCount = 1` works in the repository root. Senior plans dependency waves, executes parallel specs in isolated `git worktree` directories (`.worktrees/spec-<N>`) on dedicated branches (`feat/<slug>`), opens one dedicated tab per spec Orchestrator (`herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<repo-path>" --label "orchestrator-spec-<N>" --no-focus`), merges completed spec branches, cleans up spec worktrees (`git worktree remove --force .worktrees/spec-<N>`) and its own Senior worktree (`git worktree remove --force .worktrees/senior-<id>`) after finalizing, and closes finished Orchestrator tabs via `herdr tab close <tab-id>`. Never reuse, modify, or close another Senior's universe, worktree, or tabs. In `/factory` Orchestrator mode, the Orchestrator creates one dedicated tab per sub-agent (`herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd "<repo-path>" --label <role-or-ticket> --no-focus`) and starts that sub-agent from the agreed harness/model pool with `herdr agent start <name> --kind <kind> --pane <pane-id>`. Once a worker task is complete and its report has been read, the Orchestrator immediately closes the worker tab via `herdr tab close <tab-id>` to avoid lingering terminal clutter.
- **One Agent per Tab & Immediate Cleanup:** Every sub-agent and spec Orchestrator gets its own Herdr tab. In `/factory`, worker tabs are short-lived and immediately closed via `herdr tab close <tab-id>` as soon as the worker finishes and its output is processed. When tabs are reused instead of closed, a finished tab may be reused for a later dispatch only after resetting it with `/clear` (Claude/Gemini) or `/new` (OpenCode/Codex). Never run `herdr pane split` and never share one terminal/tab between agents; never spawn harness-native subagents (`Agent` / `Task` tool / built-in subagents).
- **Scope Boundaries:** Do not run `herdr workspace create` unless the user explicitly asks. Outside `/factory`, discover existing idle/done agent panes (`herdr pane list --workspace "$HERDR_WORKSPACE_ID"`, `herdr agent list`) and only create tabs/workspaces when the user explicitly requests it. Never close panes, tabs, or workspaces you did not create without explicit permission (in `/factory`, Orchestrators close only their own created worker tabs via `herdr tab close <tab-id>`).
- Send prompts and wait cleanly without timeout polling:
  ```bash
  herdr agent prompt <target> "<text>"
  herdr agent wait <target>
  ```
  Run `herdr agent wait <target>` (or `herdr agent prompt <target> "<text>" --wait`) without `--timeout` and without `--until idle` — Herdr's wait is event-driven and settles immediately on `idle`, `done`, or `blocked` (`--until idle` misses unfocused `done` and `blocked` states; `agent prompt --wait` rejects with `agent_blocked` if already waiting on a prompt). When the calling harness supports background shell commands with completion notifications (such as `run_in_background: true`), run `herdr agent wait <target>` in the background instead of blocking on a foreground timeout; use `herdr agent wait <target> --until blocked` only when waiting for a specific state, and `herdr agent send-keys <target> esc` / `ctrl+c` for interactive keys.
- **Narrate Pane Messages With Quotes:** When you prompt or read another agent pane, describe the situation and your action in your visible reply, then quote in quotation marks the exact text you send to that pane and the exact text you receive back (verbatim or a faithful excerpt), using the same situation → action → quoted-text format in both directions.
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
