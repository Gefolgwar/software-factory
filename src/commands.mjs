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
          "Run the sequential GitHub-first lifecycle directly from a free-form task prompt: explore, grilling, spec, decompose, implement, verify, review, docs, finalize, and done. Pauses at grilling questions and the spec/tickets approval gate unless --auto is set.",
      },
      {
        command: "/factory #<issue>",
        usage: "/factory #<issue> [notes]",
        description:
          "Attach to an existing GitHub issue and either start from exploration or resume from its current stage:* label without creating a duplicate issue.",
      },
      {
        command: "/factory OP#<n>",
        usage: "/factory OP#<n> [notes]",
        description:
          "Start from an existing OpenProject work package, find or create its linked GitHub issue, and keep both trackers synchronized through the pipeline.",
      },
      {
        command: "/factory --auto",
        usage: "/factory --auto [task | #<issue> | OP#<n>]",
        description: "Run the same pipeline as /factory unattended, skipping the approval gate.",
      },
      {
        command: "/factory --resume",
        usage: "/factory --resume [#<issue> | OP#<n>]",
        description:
          "Resume from the GitHub stage:* label and issue metadata block without local state files or duplicate issues. Add --auto to skip the approval gate.",
      },
    ],
  },
  {
    id: "openproject",
    title: "OpenProject",
    summary: "Thin OpenProject v3 work package client: parent and child work packages, relations, comments, worklogs, and lookup.",
    commands: [
      {
        command: "factory-cli op create-parent",
        aliases: ["openproject"],
        usage: "factory-cli op create-parent --summary <text> [--description <text>]",
        description: "Create the parent work package for a spec.",
        options: [
          { flag: "--summary <text>", description: "Work package subject." },
          { flag: "--description <text>", description: "Work package description." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op create-subtask",
        usage: "factory-cli op create-subtask --parent-key <OP#n> --summary <text>",
        description: "Create a child work package under a parent.",
        options: [
          { flag: "--parent-key <OP#n>", description: "Parent work package key." },
          { flag: "--summary <text>", description: "Work package subject." },
          { flag: "--description <text>", description: "Work package description." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op transition",
        usage: "factory-cli op transition --key <OP#n> --status <status>",
        description: "Move a work package to a status.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--status <status>", description: "Target status." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op comment",
        usage: "factory-cli op comment --key <OP#n> --body <text>",
        description: "Add a comment to a work package.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--body <text>", description: "Comment text." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op worklog",
        usage: "factory-cli op worklog --key <OP#n> --time-spent <duration> [--body <text>]",
        description: "Log time on a work package.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--time-spent <duration>", description: "Duration such as 1m or 2h." },
          { flag: "--body <text>", description: "Worklog comment." },
          { flag: "--spent-on <date>", description: "Date the time was spent." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op link-github",
        usage: "factory-cli op link-github --key <OP#n> --url <url> [--title <text>]",
        description: "Attach a GitHub issue link to a work package.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--url <url>", description: "GitHub issue URL." },
          { flag: "--title <text>", description: "Link title." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op add-relation",
        usage: "factory-cli op add-relation --key <OP#n> --to <OP#n> [--type blocked]",
        description: "Add a relation such as blocked between work packages.",
        options: [
          { flag: "--key <OP#n>", description: "Source work package key." },
          { flag: "--to <OP#n>", description: "Target work package key." },
          { flag: "--type <type>", description: "Relation type (default blocked)." },
          { flag: "--description <text>", description: "Relation description." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op get",
        usage: "factory-cli op get --key <OP#n>",
        description: "Read a work package by key.",
        options: [
          { flag: "--key <OP#n>", description: "Work package key." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
      {
        command: "factory-cli op list",
        usage: "factory-cli op list [--query <text>] [--status <status>] [--parent-key <OP#n>] [--page-size <n>]",
        description:
          "List work packages in the configured project with optional subject/status/parent filters and resolved GitHub issue links.",
        options: [
          { flag: "--query <text>", description: "Filter work packages by subject text." },
          { flag: "--status <status>", description: "Filter by status name or config key." },
          { flag: "--parent-key <OP#n>", description: "Filter by parent work package." },
          { flag: "--page-size <n>", description: "Maximum work packages to return (default 50)." },
          { flag: "--cwd <dir>", description: "Target repository." },
        ],
      },
    ],
  },
  {
    id: "live",
    title: "Live panel",
    summary: "GitHub-first observability for every stage:* issue, Herdr pane, and OpenProject project.",
    commands: [
      {
        command: "factory-cli live",
        aliases: ["dashboard"],
        usage: "factory-cli live [--port 18322] [--host 127.0.0.1]",
        description:
          "Serve the live dashboard at / and this command reference at /docs, over SSE with a JSON snapshot at /api/state. Reads GitHub Issues (stage:* labels and issue metadata), OpenProject, and herdr api snapshot with zero local state files.",
        options: [
          { flag: "--port <n>", description: "Port to listen on (default 18322)." },
          { flag: "--host <addr>", description: "Host to bind (default 127.0.0.1)." },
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
      {
        command: "/docs",
        description:
          "Update real project documentation for stage:docs when public behavior, CLI, API, or configuration changed, without adding factory Markdown.",
      },
      {
        command: "/pr",
        description:
          "Format feat pull request bodies and fix summaries with Closes, OpenProject keys, evidence, and merge danger.",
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
  <p class="lede">Every command that ships with Software Factory: the /factory entry point (task, #issue, OP#n, --resume, --auto), factory-cli live and op subcommands, and the current skills.</p>
  <p class="muted small">GitHub Issues are the single source of truth for pipeline state, stage:* labels, and run metadata. Every factory-cli command prints deterministic JSON on stdout and exits non-zero on failure. Published artifacts are English only.</p>
  <div class="toc">${toc}</div>
  ${groups}
</main>
</body>
</html>`;
}
