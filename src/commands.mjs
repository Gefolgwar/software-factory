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
          "Start the whole lifecycle: preflight, classify, grilling, spec and ticket synthesis, publication, approval gate, frontier execution, quality loop, and finalize. Pauses at the grilling questions and at the approval gate.",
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
    ],
  },
  {
    id: "github",
    title: "GitHub",
    summary: "Native issue, sub-issue, blocker, and label primitives.",
    commands: [
      {
        command: "github create-issue",
        usage: "factory-cli github create-issue --title <title> [--body <text>] [--labels a,b]",
        description: "Create a standalone issue.",
        options: [
          { flag: "--title <title>", description: "Issue title." },
          { flag: "--body <text>", description: "Issue body." },
          { flag: "--labels <a,b>", description: "Comma-separated labels." },
          { flag: "--cwd <dir>", description: "Target repository." },
          { flag: "--repo <owner/name>", description: "GitHub repository override." },
        ],
      },
      {
        command: "github create-subissue",
        usage: "factory-cli github create-subissue --parent <issue> --title <title> [--labels a,b]",
        description: "Create a native sub-issue under a parent spec issue.",
        options: [
          { flag: "--parent <issue>", description: "Parent issue number." },
          { flag: "--title <title>", description: "Sub-issue title." },
          { flag: "--body <text>", description: "Sub-issue body." },
          { flag: "--labels <a,b>", description: "Comma-separated labels." },
        ],
      },
      {
        command: "github add-blocker",
        usage: "factory-cli github add-blocker --issue <n> --blocked-by <n>",
        description: "Add a native blocked_by edge between two issues.",
        options: [
          { flag: "--issue <n>", description: "Blocked issue number." },
          { flag: "--blocked-by <n>", description: "Blocking issue number." },
        ],
      },
      {
        command: "github frontier",
        usage: "factory-cli github frontier --parent <issue> [--exclude-labels a,b]",
        description: "List open sub-issues whose blockers are closed.",
        options: [
          { flag: "--parent <issue>", description: "Parent spec issue number." },
          { flag: "--exclude-labels <a,b>", description: "Labels to skip." },
        ],
      },
      {
        command: "github tree",
        usage: "factory-cli github tree --parent <issue>",
        description: "Read a spec issue, its sub-issues, and the frontier.",
        options: [{ flag: "--parent <issue>", description: "Parent spec issue number." }],
      },
      {
        command: "github add-labels",
        usage: "factory-cli github add-labels --issue <n> --labels a,b",
        description: "Add labels to an issue.",
        options: [
          { flag: "--issue <n>", description: "Issue number." },
          { flag: "--labels <a,b>", description: "Comma-separated labels." },
        ],
      },
      {
        command: "github comment",
        usage: "factory-cli github comment --issue <n> --body <text>",
        description: "Post a comment on an issue.",
        options: [
          { flag: "--issue <n>", description: "Issue number." },
          { flag: "--body <text>", description: "Comment text." },
        ],
      },
      {
        command: "github close",
        usage: "factory-cli github close --issue <n> [--comment <text>]",
        description: "Close an issue with an optional comment.",
        options: [
          { flag: "--issue <n>", description: "Issue number." },
          { flag: "--comment <text>", description: "Closing comment." },
        ],
      },
    ],
  },
  {
    id: "openproject",
    title: "OpenProject",
    summary: "Parent and child work packages, relations, comments, and worklogs.",
    commands: [
      {
        command: "openproject create-parent",
        usage: "factory-cli openproject create-parent --summary <text> [--description <text>]",
        description: "Create the parent work package for a spec.",
        options: [
          { flag: "--summary <text>", description: "Work package subject." },
          { flag: "--description <text>", description: "Work package description." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "openproject create-subtask",
        usage: "factory-cli openproject create-subtask --parent-key <OP#n> --summary <text>",
        description: "Create a child work package under a parent.",
        options: [
          { flag: "--parent-key <OP#n>", description: "Parent work package key." },
          { flag: "--summary <text>", description: "Work package subject." },
          { flag: "--description <text>", description: "Work package description." },
        ],
      },
      {
        command: "openproject transition",
        usage: "factory-cli openproject transition --key <OP#n> --status <status>",
        description: "Move a work package to a status.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--status <status>", description: "Target status." },
        ],
      },
      {
        command: "openproject comment",
        usage: "factory-cli openproject comment --key <OP#n> --body <text>",
        description: "Add a comment to a work package.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--body <text>", description: "Comment text." },
        ],
      },
      {
        command: "openproject worklog",
        usage: "factory-cli openproject worklog --key <OP#n> --time-spent <duration> [--body <text>]",
        description: "Log time on a work package.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--time-spent <duration>", description: "Duration such as 1m or 2h." },
          { flag: "--body <text>", description: "Worklog comment." },
          { flag: "--spent-on <date>", description: "Date the time was spent." },
        ],
      },
      {
        command: "openproject link-github",
        usage: "factory-cli openproject link-github --key <OP#n> --url <url> [--title <text>]",
        description: "Attach a GitHub issue link to a work package.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--url <url>", description: "GitHub issue URL." },
          { flag: "--title <text>", description: "Link title." },
        ],
      },
      {
        command: "openproject add-relation",
        usage: "factory-cli openproject add-relation --key <OP#n> --to <OP#n> [--type blocked]",
        description: "Add a relation such as blocked between work packages.",
        options: [
          { flag: "--key <OP#n>", description: "Source work package key." },
          { flag: "--to <OP#n>", description: "Target work package key." },
          { flag: "--type <type>", description: "Relation type (default blocked)." },
          { flag: "--description <text>", description: "Relation description." },
        ],
      },
      {
        command: "openproject get",
        usage: "factory-cli openproject get --key <OP#n>",
        description: "Read a work package by key.",
        options: [{ flag: "--key <OP#n>", description: "Work package key." }],
      },
    ],
  },
  {
    id: "live",
    title: "Live panel",
    summary: "One dashboard for every run, pane, and OpenProject project.",
    commands: [
      {
        command: "factory-cli live",
        aliases: ["dashboard"],
        usage: "factory-cli live [--port 18322] [--host 127.0.0.1]",
        description:
          "Serve the live dashboard at / and this command reference at /docs, over SSE with a JSON snapshot at /api/state.",
        options: [
          { flag: "--port <n>", description: "Port to listen on (default 18322)." },
          { flag: "--host <addr>", description: "Host to bind (default 127.0.0.1)." },
          { flag: "--state-dir <dir>", description: "Run journal directory (default ~/.software-factory/runs)." },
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
          "Red-green-verify vertical-slice TDD inside an isolated temporary Git worktree with target-branch merge-back verification.",
      },
      {
        command: "/code-review",
        description: "Read-only dual-axis code review (standards and spec compliance) with concise human-readable findings.",
      },
      {
        command: "/architecture",
        description: "Read-only diff-scoped architecture and deepening review with concise human-readable findings.",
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
        .map((name) => `factory-cli ${escapeHtml(name)}`)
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
  <p class="lede">Every command that ships with Software Factory: slash entry points, factory-cli subcommands, Herdr controls, GitHub and OpenProject primitives, worktree helpers, and headless skills.</p>
  <p class="muted small">Every factory-cli command prints deterministic JSON on stdout and exits non-zero on failure. Published artifacts are English only.</p>
  <div class="toc">${toc}</div>
  ${groups}
</main>
</body>
</html>`;
}
