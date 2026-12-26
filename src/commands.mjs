export const COMMAND_GROUPS = [
  {
    id: "entry-points",
    title: "Entry points",
    summary: "Slash commands exposed by the Software Factory plugin.",
    commands: [
      {
        command: "/factory",
        usage: "/factory [prompt]",
        description:
          "Start the whole lifecycle: preflight, classify, immediately create a draft spec issue (explore) and OpenProject work package, transition labels through grilling, spec-ready, decompose, implement, verify, review, docs, and finalize, and close on done. Pauses at grilling questions and at the approval gate.",
      },
      {
        command: "/factory --auto",
        usage: "/factory --auto [prompt]",
        description: "Same pipeline as /factory without the approval gate.",
      },
      {
        command: "/factory --resume",
        usage: "/factory --resume #<spec-issue>",
        description:
          "Resume from existing GitHub and OpenProject state without duplicating issues. Add --auto to skip the approval gate.",
      },
      {
        command: "/factory --<stage>",
        usage: "/factory --<stage> [prompt] | /factory --<stage> #<spec-issue>",
        description:
          "Run one single stage in isolation, including its bounded rework loop when applicable, and stop after that stage without advancing. Pre-spec flags (--explore, --grilling, --spec) accept a prompt (and --grilling/--spec also accept #<spec-issue>); spec flags accept #<spec-issue>. Use /factory --resume #<spec-issue> to continue to done. Combine with --auto to skip planned approval gates while still enforcing target validation and prerequisite gates.",
        options: [
          { flag: "--explore", description: "Create the initial draft spec issue (explore) and linked OpenProject work package, inspect repo context, and stop before grilling." },
          { flag: "--grilling", description: "Transition the spec issue to grilling, run the interactive design-tree interview in a neighboring pane, and stop once synthesis is confirmed." },
          { flag: "--spec", description: "Rewrite or update the spec issue into a full specification (spec-ready) from a prompt or #<spec-issue>, then stop before decompose." },
          { flag: "--decompose", description: "Generate vertical-slice sub-issues and OpenProject subtasks for a spec, then stop before implementation." },
          { flag: "--implement", description: "Execute open implementation tickets and basic verification, then stop before review." },
          { flag: "--verify", description: "Run configured test, lint, and typecheck verification, post a checkpoint, and stop." },
          { flag: "--code-review", description: "Run read-only code review with bounded rework, post a checkpoint, and stop." },
          { flag: "--architecture", description: "Run improve-codebase-architecture including nested loop-specs up to depth 2, post a checkpoint, and stop." },
          { flag: "--security", description: "Run the read-only security audit with bounded rework, post a checkpoint, and stop." },
          { flag: "--review", description: "Run code-review, architecture, and security in order, then stop before docs and finalize." },
          { flag: "--docs", description: "Update project documentation, post a checkpoint, and stop before finalize." },
          { flag: "--finalize", description: "Run graphify update, post the Final Factory Summary, and close the spec in GitHub and OpenProject." },
        ],
      },
    ],
  },
  {
    id: "github",
    title: "GitHub (native gh)",
    summary: "Native gh CLI and GitHub REST API primitives used directly by the orchestrator.",
    commands: [
      {
        command: "gh issue create",
        usage: "gh issue create --title <title> --body <text> --label <a,b>",
        description: "Create a parent spec issue or ticket issue.",
      },
      {
        command: "gh api sub_issues",
        usage: "gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -X POST -F sub_issue_id=<id>",
        description: "Attach a created issue as a native sub-issue under a parent spec issue.",
      },
      {
        command: "gh api blocked_by",
        usage: "gh api repos/{owner}/{repo}/issues/<n>/dependencies/blocked_by -X POST -F issue_id=<blocker_id>",
        description: "Add a native blocked_by dependency edge between two issues.",
      },
      {
        command: "gh issue edit / comment / close",
        usage: "gh issue edit <n> --add-label <label> | gh issue close <n> --comment <text>",
        description: "Update labels, post comments, and close completed issues.",
      },
    ],
  },
  {
    id: "openproject",
    title: "OpenProject (REST API v3)",
    summary: "Native OpenProject API v3 endpoints called directly with Basic Auth (apikey:$OPENPROJECT_API_TOKEN).",
    commands: [
      {
        command: "POST /api/v3/projects/<id>/work_packages",
        usage: "POST $OPENPROJECT_BASE_URL/api/v3/projects/<id>/work_packages",
        description: "Create a parent work package or child subtask (with _links.parent).",
      },
      {
        command: "PATCH /api/v3/work_packages/<id>",
        usage: "PATCH $OPENPROJECT_BASE_URL/api/v3/work_packages/<id>",
        description: "Transition a work package status using its current lockVersion.",
      },
      {
        command: "POST /api/v3/work_packages/<id>/activities",
        usage: "POST $OPENPROJECT_BASE_URL/api/v3/work_packages/<id>/activities",
        description: "Post an activity comment or GitHub issue link on a work package.",
      },
      {
        command: "POST /api/v3/time_entries",
        usage: "POST $OPENPROJECT_BASE_URL/api/v3/time_entries",
        description: "Log time spent (ISO-8601 duration) on a work package.",
      },
      {
        command: "POST /api/v3/work_packages/<id>/relations",
        usage: "POST $OPENPROJECT_BASE_URL/api/v3/work_packages/<id>/relations",
        description: "Add a blocked relation between OpenProject work packages.",
      },
    ],
  },
  {
    id: "live",
    title: "Live panel",
    summary: "One dashboard automatically aggregating Herdr panes, GitHub issues, and OpenProject work packages.",
    commands: [
      {
        command: "npm run live",
        usage: "npm run live -- [--port 18322] [--host 127.0.0.1]  # or: node src/live.mjs",
        description:
          "Serve the live dashboard at / and this reference at /docs, over SSE with a JSON snapshot at /api/state.",
        options: [
          { flag: "--port <n>", description: "Port to listen on (default 18322)." },
          { flag: "--host <addr>", description: "Host to bind (default 127.0.0.1)." },
          { flag: "--state-dir <dir>", description: "Optional state directory for model overrides/journals (default ~/.software-factory/runs)." },
          { flag: "--interval <ms>", description: "Refresh interval (default 1500)." },
          { flag: "--no-model-detect", description: "Disable model detection from pane buffers." },
        ],
      },
    ],
  },
  {
    id: "skills",
    title: "Skills",
    summary:
      "Global and project skills loaded from skills/ or project-skills/<project>/<skill>/SKILL.md.",
    commands: [
      {
        command: "/herdr",
        description:
          "Official Herdr CLI skill for inspecting and coordinating neighboring agent panes.",
      },
      {
        command: "/grilling",
        description:
          "Interactive design-tree grilling in a neighboring pane: one frontier round at a time, no file edits.",
      },
      {
        command: "/to-spec",
        description:
          "In-memory spec synthesis from the prompt and grilling dialog, grounded in docs/constitution.md and CLAUDE.md.",
      },
      {
        command: "/to-tickets",
        description:
          "Decompose a spec into vertical-slice tickets with acyclic blockedBy edges.",
      },
      {
        command: "/tdd",
        description:
          "Red-green-verify vertical-slice TDD on the target branch with test and lint verification.",
      },
      {
        command: "/code-review",
        description: "Read-only dual-axis code review (standards and spec compliance) with concise human-readable findings.",
      },
      {
        command: "/improve-codebase-architecture",
        description:
          "Read-only diff-scoped architecture audit reporting ranked plain-text deepening opportunities (Strong findings can spawn nested loop-specs).",
      },
      {
        command: "/security",
        description: "Read-only diff-scoped security audit of sources, sinks, guards, injection, traversal, and secrets.",
      },
    ],
  },
];

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function commandId(name) {
  return `cmd-${String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")}`;
}

function renderOptions(options = []) {
  if (!options.length) return "";
  const rows = options
    .map(
      (option) =>
        `<tr><td class="mono flag">${escapeHtml(option.flag)}</td><td>${escapeHtml(option.description)}</td></tr>`
    )
    .join("");
  return `<table class="opts"><thead><tr><th>Option</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderCommand(command) {
  const alias = command.aliases?.length
    ? ` <span class="muted small">alias: ${command.aliases
        .map((name) => escapeHtml(name))
        .join(", ")}</span>`
    : "";
  const usage = command.usage
    ? `<pre class="usage">${escapeHtml(command.usage)}</pre>`
    : "";
  return `<article class="cmd" id="${commandId(command.command)}">
  <div class="row"><h3 class="mono">${escapeHtml(command.command)}</h3>${alias}</div>
  ${usage}
  <p class="desc">${escapeHtml(command.description)}</p>
  ${renderOptions(command.options)}
</article>`;
}

function renderGroup(group) {
  const commands = group.commands.map(renderCommand).join("\n");
  return `<section class="group" id="${escapeHtml(group.id)}">
  <h2>${escapeHtml(group.title)} <span class="muted count">${group.commands.length}</span></h2>
  <p class="muted small">${escapeHtml(group.summary)}</p>
  ${commands}
</section>`;
}

export function renderDocsHtml() {
  const groups = COMMAND_GROUPS.map(renderGroup).join("\n");
  const total = COMMAND_GROUPS.reduce((sum, group) => sum + group.commands.length, 0);
  const toc = COMMAND_GROUPS.map(
    (group) =>
      `<a class="chip" href="#${escapeHtml(group.id)}">${escapeHtml(group.title)} <span class="muted">${group.commands.length}</span></a>`
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Software Factory - Commands</title>
<style>
  :root { color-scheme: dark; --bg:#0b1020; --panel:#141b31; --panel2:#1b2440; --text:#e8edf9; --muted:#8e9bb8; --line:#2a3557; --accent:#6ea8fe; --ok:#43d19e; --warn:#f7b955; --bad:#ff6b81; }
  * { box-sizing: border-box; }
  body { margin:0; background:radial-gradient(1200px 600px at 20% -10%, #1b2a55 0%, var(--bg) 60%); color:var(--text); font:14px/1.5 "Segoe UI", system-ui, -apple-system, sans-serif; }
  a { color:var(--accent); text-decoration:none; }
  a:hover { text-decoration:underline; }
  header { position:sticky; top:0; z-index:10; backdrop-filter:blur(10px); background:rgba(11,16,32,.82); border-bottom:1px solid var(--line); padding:14px 22px; display:flex; gap:18px; align-items:center; flex-wrap:wrap; }
  h1 { font-size:18px; margin:0; letter-spacing:.2px; }
  h2 { font-size:15px; margin:0 0 4px; color:#c8d4ee; text-transform:uppercase; letter-spacing:.12em; }
  h3 { font-size:14px; margin:0; }
  .muted { color:var(--muted); }
  .small { font-size:12px; }
  .mono { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; }
  .spacer { flex:1; }
  .tabs { display:flex; gap:4px; background:rgba(142,155,184,.1); border:1px solid var(--line); border-radius:10px; padding:3px; }
  .tabs a { padding:5px 12px; border-radius:8px; color:var(--muted); font-size:13px; }
  .tabs a:hover { text-decoration:none; color:var(--text); }
  .tabs a.active { background:var(--panel2); color:var(--text); }
  main { padding:22px 22px 80px; max-width:1080px; margin:0 auto; }
  .lede { margin:0 0 6px; font-size:15px; color:#c8d4ee; }
  .toc { display:flex; gap:8px; flex-wrap:wrap; margin:14px 0 26px; }
  .chip { display:inline-flex; gap:6px; align-items:center; padding:5px 11px; border-radius:999px; border:1px solid var(--line); background:var(--panel); font-size:12px; color:#c8d4ee; }
  .chip:hover { text-decoration:none; border-color:var(--accent); color:#fff; }
  .group { margin:0 0 34px; scroll-margin-top:90px; }
  .count { font-size:12px; letter-spacing:0; }
  .cmd { background:linear-gradient(180deg, var(--panel) 0%, #11182b 100%); border:1px solid var(--line); border-radius:12px; padding:14px; margin-top:10px; scroll-margin-top:90px; }
  .row { display:flex; gap:10px; align-items:baseline; flex-wrap:wrap; }
  .usage { margin:8px 0; padding:9px 12px; border-radius:9px; background:#0c1226; border:1px solid var(--line); color:#9dc4ff; font-size:12.5px; overflow-x:auto; white-space:pre-wrap; word-break:break-word; }
  .desc { margin:8px 0 0; color:#d3dcef; }
  table { width:100%; border-collapse:collapse; margin-top:10px; }
  th, td { text-align:left; padding:6px 8px; border-bottom:1px solid rgba(42,53,87,.7); vertical-align:top; }
  th { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.08em; font-weight:600; }
  td { font-size:13px; }
  td.flag { color:#9dc4ff; white-space:nowrap; }
  @media (max-width:640px) { main { padding:14px; } header { padding:12px; } }
</style>
</head>
<body>
<header>
  <h1>Software Factory <span class="muted">Docs</span></h1>
  <nav class="tabs"><a href="/">Live</a><a class="active" href="/docs">Docs</a></nav>
  <span class="spacer"></span>
  <span class="small muted">${total} commands</span>
</header>
<main>
  <p class="lede">Reference for Software Factory: slash entry points, native GitHub (gh) and OpenProject REST API v3 calls, the Live panel, and headless skills.</p>
  <p class="muted small">Orchestration runs natively via herdr, git, gh, and OpenProject REST API v3 with no wrapper CLI. Published artifacts are English only.</p>
  <div class="toc">${toc}</div>
  ${groups}
</main>
</body>
</html>`;
}
