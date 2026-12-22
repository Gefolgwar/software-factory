import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { defaultExec } from "./shared.mjs";
import { readRunEvents, resolveStateDir } from "./journal.mjs";

const TERMINAL_STATES = new Set(["done", "failed", "waiting_human"]);
const MODEL_PATTERNS = [
  /\b(claude[\s-]+(?:[\d][\w.-]*[\s-]+)*(?:opus|sonnet|haiku)(?:[\s-]+[\d][\w.-]*)*)/i,
  /\b(gpt-?[0-9][\w.-]*)/i,
  /\b(o[134](?:-mini|-pro)?)\b/i,
  /\b(gemini[\s-]*[0-9][\w.-]*)/i,
  /\b(deepseek[\s-]*[\w.-]+)/i,
  /\b(qwen[\s-]*[\w.-]+)/i,
  /\b(kimi[\s-]*[\w.-]+)/i,
  /\b(llama[\s-]*[\w.-]+)/i,
  /\b(mistral[\s-]*[\w.-]+)/i,
];

function parseLastJson(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // Try the next line up.
    }
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function detectModelFromText(text) {
  const source = String(text ?? "");
  for (const pattern of MODEL_PATTERNS) {
    const match = source.match(pattern);
    if (!match) continue;
    const value = match[1]
      .replace(/[.,;:!?)\]}]+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (value.length >= 3) return value;
  }
  return null;
}

function normalizeTask(task = {}) {
  const issueNumber = task.issueNumber ?? task.number ?? null;
  const opKey = task.opKey ?? task.openProjectKey ?? null;
  return {
    key: String(opKey || issueNumber || task.id || task.title || "task"),
    id: task.id ?? null,
    issueNumber,
    title: task.title ?? "",
    url: task.url ?? null,
    opKey,
    blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy : [],
  };
}

function reduceRuns(events) {
  const runs = new Map();

  for (const event of events) {
    if (!event?.runId) continue;
    let run = runs.get(event.runId);
    if (!run) {
      run = {
        runId: event.runId,
        project: null,
        repo: null,
        mode: null,
        spec: null,
        opKey: null,
        stage: "unknown",
        state: "running",
        agent: null,
        detail: "",
        startedAt: event.ts || null,
        updatedAt: event.ts || null,
        tasks: new Map(),
      };
      runs.set(event.runId, run);
    }

    run.updatedAt = event.ts || run.updatedAt;
    if (event.project) run.project = event.project;
    if (event.repo) run.repo = event.repo;
    if (event.mode) run.mode = event.mode;
    if (event.spec) run.spec = event.spec;
    if (event.opKey) run.opKey = event.opKey;

    if (event.task) {
      const normalized = normalizeTask(event.task);
      const existing = run.tasks.get(normalized.key) || {
        ...normalized,
        stage: null,
        state: "queued",
        agent: null,
        detail: "",
        updatedAt: event.ts || null,
      };
      const next = { ...existing, ...normalized };
      if (event.stage) next.stage = event.stage;
      if (event.state) next.state = event.state;
      if (Object.prototype.hasOwnProperty.call(event, "agent")) next.agent = event.agent;
      if (event.detail) next.detail = event.detail;
      next.updatedAt = event.ts || next.updatedAt;
      run.tasks.set(normalized.key, next);
      if (event.stage) run.stage = event.stage;
      continue;
    }

    if (event.stage) run.stage = event.stage;
    if (event.state) run.state = event.state;
    if (event.detail) run.detail = event.detail;
    if (Object.prototype.hasOwnProperty.call(event, "agent")) run.agent = event.agent;
  }

  return [...runs.values()]
    .map((run) => ({
      ...run,
      tasks: [...run.tasks.values()].sort((a, b) =>
        String(a.updatedAt || "").localeCompare(String(b.updatedAt || ""))
      ),
    }))
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
}

function collectAssignments(events) {
  const assignments = new Map();
  for (const event of events) {
    const agent = event?.agent;
    if (!agent?.paneId) continue;
    assignments.set(agent.paneId, {
      runId: event.runId,
      project: event.project || null,
      stage: event.stage || null,
      state: event.state || null,
      task: event.task ? normalizeTask(event.task) : null,
      detail: event.detail || "",
      updatedAt: event.ts || null,
    });
  }
  return assignments;
}

async function readHerdrSnapshot({ exec, env }) {
  const res = await exec("herdr", ["api", "snapshot"], {
    env: { ...env, MSYS_NO_PATHCONV: "1" },
  });
  if (res.exitCode !== 0) {
    throw new Error((res.stderr || res.stdout || "herdr api snapshot failed").trim());
  }
  const parsed = parseLastJson(res.stdout);
  const snapshot = parsed?.result?.snapshot ?? parsed?.snapshot ?? null;
  if (!snapshot) {
    throw new Error("herdr api snapshot did not return a snapshot.");
  }
  return snapshot;
}

function extractParentKey(href) {
  const match = String(href ?? "").match(/\/work_packages\/(\d+)(?:[?#].*)?$/);
  return match ? `OP#${match[1]}` : null;
}

function hasParentCycle(node, nodes) {
  const seen = new Set([node.key]);
  let parentKey = node.parentKey;
  while (parentKey && nodes.has(parentKey)) {
    if (seen.has(parentKey)) return true;
    seen.add(parentKey);
    parentKey = nodes.get(parentKey).parentKey;
  }
  return false;
}

export function nestWorkPackages(workPackages = []) {
  const nodes = new Map();
  for (const wp of workPackages) {
    if (!wp?.key) continue;
    nodes.set(wp.key, { ...wp, children: [] });
  }
  const roots = [];
  for (const node of nodes.values()) {
    const parent =
      node.parentKey && node.parentKey !== node.key ? nodes.get(node.parentKey) : null;
    if (parent && !hasParentCycle(node, nodes)) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

async function readOpenProjectState({ env, fetch: fetchFn, cache }) {
  const baseUrl = String(env?.OPENPROJECT_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const token = String(env?.OPENPROJECT_API_TOKEN ?? "").trim();
  if (!baseUrl || !token) {
    return { ok: false, error: "OPENPROJECT_BASE_URL / OPENPROJECT_API_TOKEN are not set." };
  }

  const nowMs = Date.now();
  if (cache.value && nowMs - cache.at < 5_000) {
    return cache.value;
  }

  const authHeader = `Basic ${Buffer.from(`apikey:${token}`).toString("base64")}`;
  async function request(endpoint) {
    const response = await fetchFn(`${baseUrl}${endpoint}`, {
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      throw new Error(`OpenProject API ${endpoint} returned HTTP ${response.status}.`);
    }
    return response.json();
  }

  const collection = await request("/api/v3/projects?pageSize=100");
  const projects = (collection?._embedded?.elements ?? []).map((project) => ({
    id: String(project.id),
    identifier: project.identifier ?? String(project.id),
    name: project.name ?? project.identifier ?? String(project.id),
    url: `${baseUrl}/projects/${project.identifier ?? project.id}`,
  }));

  const ghLinkCache = (cache.ghLinks ??= new Map());
  async function readGithubIssue(wpId) {
    const at = nowMs;
    const cached = ghLinkCache.get(wpId);
    if (cached && at - cached.at < 60_000) return cached.value;
    let value = null;
    try {
      const data = await request(
        `/api/v3/work_packages/${encodeURIComponent(wpId)}/activities`
      );
      for (const activity of data?._embedded?.elements ?? []) {
        const match = String(activity?.comment?.raw ?? "").match(
          /GitHub:[^\n]*?(https?:\/\/[^\s)\]]+\/issues\/(\d+))/i
        );
        if (match) {
          value = { number: Number(match[2]), url: match[1] };
          break;
        }
      }
    } catch {
      value = null;
    }
    ghLinkCache.set(wpId, { at, value });
    return value;
  }

  const withWorkPackages = await Promise.all(
    projects.map(async (project) => {
      try {
        const data = await request(
          `/api/v3/projects/${encodeURIComponent(project.id)}/work_packages?pageSize=100`
        );
        const workPackages = await Promise.all(
          (data?._embedded?.elements ?? []).map(async (wp) => ({
            id: String(wp.id),
            key: `OP#${wp.id}`,
            subject: wp.subject ?? `Work package ${wp.id}`,
            status: wp._links?.status?.title ?? "",
            type: wp._links?.type?.title ?? "",
            parentKey: extractParentKey(wp._links?.parent?.href),
            updatedAt: wp.updatedAt ?? null,
            url: `${baseUrl}/work_packages/${wp.id}`,
            ghIssue: await readGithubIssue(wp.id),
            live: null,
          }))
        );
        return { ...project, workPackages };
      } catch (err) {
        return { ...project, workPackages: [], error: err.message };
      }
    })
  );

  const value = { ok: true, baseUrl, projects: withWorkPackages };
  cache.at = nowMs;
  cache.value = value;
  return value;
}

async function readModelOverrides(stateDir) {
  try {
    const raw = await readFile(path.join(stateDir, "agent-models.json"), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function resolveAgentModel({
  agent,
  assignment,
  overrides,
  cache,
  exec,
  env,
  detectModels,
  now,
}) {
  if (!assignment) {
    return { model: null, modelSource: null };
  }
  const override = overrides[agent.paneId];
  if (typeof override === "string" && override.trim()) {
    return { model: override.trim(), modelSource: "override" };
  }
  if (!detectModels) {
    return { model: null, modelSource: null };
  }

  const nowMs = now().getTime();
  const cached = cache.get(agent.paneId);
  if (cached && nowMs - cached.at < 60_000) {
    return cached.value;
  }

  try {
    const res = await exec(
      "herdr",
      ["agent", "read", agent.paneId, "--source", "recent-unwrapped", "--lines", "80"],
      { env: { ...env, MSYS_NO_PATHCONV: "1" } }
    );
    const model = res.exitCode === 0 ? detectModelFromText(res.stdout) : null;
    const value = { model, modelSource: model ? "buffer" : null };
    cache.set(agent.paneId, { at: nowMs, value });
    return value;
  } catch {
    const value = { model: null, modelSource: null };
    cache.set(agent.paneId, { at: nowMs, value });
    return value;
  }
}

export async function buildLiveState({
  env = process.env,
  exec = defaultExec,
  fetch: fetchFn = globalThis.fetch,
  stateDir,
  liveUrl = null,
  detectModels = true,
  now = () => new Date(),
  modelCache = new Map(),
  openProjectCache = { at: 0, value: null },
  events = null,
} = {}) {
  const resolvedStateDir = stateDir || resolveStateDir(env);
  const warnings = [];
  const journalEvents = events || (await readRunEvents({ dir: resolvedStateDir, env }));
  const runs = reduceRuns(journalEvents);
  const assignments = collectAssignments(journalEvents);

  let herdr = { agents: [], workspaces: [] };
  try {
    herdr = await readHerdrSnapshot({ exec, env });
  } catch (err) {
    warnings.push(`Herdr: ${err.message}`);
  }

  const workspaceLabels = new Map(
    (herdr.workspaces ?? []).map((workspace) => [
      workspace.workspace_id,
      workspace.label ?? workspace.workspace_id,
    ])
  );
  const overrides = await readModelOverrides(resolvedStateDir);
  const agents = await Promise.all(
    (herdr.agents ?? []).map(async (agent) => {
      const assignment = assignments.get(agent.pane_id) || null;
      const model = await resolveAgentModel({
        agent,
        assignment,
        overrides,
        cache: modelCache,
        exec,
        env,
        detectModels,
        now,
      });
      return {
        paneId: agent.pane_id,
        harness: agent.agent ?? null,
        status: agent.agent_status ?? "unknown",
        workspaceId: agent.workspace_id ?? null,
        workspaceLabel: workspaceLabels.get(agent.workspace_id) ?? null,
        cwd: agent.cwd ?? null,
        title: agent.terminal_title_stripped ?? agent.terminal_title ?? null,
        focused: Boolean(agent.focused),
        model: model.model,
        modelSource: model.modelSource,
        assignment: assignment
          ? {
              ...assignment,
              active: !TERMINAL_STATES.has(String(assignment.state ?? "")),
            }
          : null,
      };
    })
  );

  let openProject = { ok: false, error: "not loaded", projects: [] };
  try {
    openProject = await readOpenProjectState({
      env,
      fetch: fetchFn,
      cache: openProjectCache,
    });
  } catch (err) {
    openProject = { ok: false, error: err.message, projects: [] };
  }
  if (!openProject.ok) {
    warnings.push(`OpenProject: ${openProject.error}`);
  }

  const resolvedByPane = new Map(agents.map((agent) => [agent.paneId, agent]));
  const enrichAgent = (agent) => {
    if (!agent?.paneId) return agent;
    const info = resolvedByPane.get(agent.paneId);
    if (!info) return agent;
    return {
      ...agent,
      harness: agent.harness || info.harness || null,
      model: agent.model || info.model || null,
      modelSource: agent.modelSource || info.modelSource || null,
      workspaceId: agent.workspaceId || info.workspaceId || null,
      workspaceLabel: agent.workspaceLabel || info.workspaceLabel || null,
      title: agent.title || info.title || null,
    };
  };
  for (const run of runs) {
    run.agent = enrichAgent(run.agent);
    run.tasks = run.tasks.map((task) => ({ ...task, agent: enrichAgent(task.agent) }));
  }

  const tasksByOpKey = new Map();
  for (const run of runs) {
    for (const task of run.tasks) {
      if (!task.opKey) continue;
      tasksByOpKey.set(task.opKey, { run, task });
    }
  }

  const runsByOpKey = new Map();
  for (const run of runs) {
    if (run.opKey) runsByOpKey.set(run.opKey, run);
  }

  const projects = (openProject.projects ?? []).map((project) => ({
    ...project,
    runs: runs.filter((run) => run.project === project.identifier),
    workPackages: nestWorkPackages(
      (project.workPackages ?? []).map((wp) => {
        const hit = tasksByOpKey.get(wp.key);
        const specRun = runsByOpKey.get(wp.key);
        const journalGh = hit
          ? { number: hit.task.issueNumber, url: hit.task.url }
          : { number: specRun?.spec?.number ?? null, url: specRun?.spec?.url ?? null };
        const base = {
          ...wp,
          mode: hit?.run.mode ?? specRun?.mode ?? null,
          ghIssue: journalGh.number != null ? journalGh : wp.ghIssue ?? null,
        };
        if (!hit) return base;
        return {
          ...base,
          live: {
            runId: hit.run.runId,
            project: hit.run.project,
            stage: hit.task.stage,
            state: hit.task.state,
            agent: hit.task.agent,
            detail: hit.task.detail,
            updatedAt: hit.task.updatedAt,
          },
        };
      })
    ),
  }));

  return {
    ok: true,
    generatedAt: now().toISOString(),
    liveUrl,
    openproject: {
      ok: openProject.ok,
      baseUrl: openProject.baseUrl ?? String(env?.OPENPROJECT_BASE_URL ?? "").replace(/\/+$/, ""),
      error: openProject.error ?? null,
    },
    projects,
    runs,
    agents,
    warnings,
  };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderDashboardHtml({ refreshIntervalMs = 1500 } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Software Factory - Live</title>
<style>
  :root { color-scheme: dark; --bg:#0b1020; --panel:#141b31; --panel2:#1b2440; --text:#e8edf9; --muted:#8e9bb8; --line:#2a3557; --accent:#6ea8fe; --ok:#43d19e; --warn:#f7b955; --bad:#ff6b81; }
  * { box-sizing: border-box; }
  body { margin:0; background:radial-gradient(1200px 600px at 20% -10%, #1b2a55 0%, var(--bg) 60%); color:var(--text); font:14px/1.45 "Segoe UI", system-ui, -apple-system, sans-serif; }
  a { color:var(--accent); text-decoration:none; }
  a:hover { text-decoration:underline; }
  header { position:sticky; top:0; z-index:10; backdrop-filter:blur(10px); background:rgba(11,16,32,.82); border-bottom:1px solid var(--line); padding:14px 22px; display:flex; gap:18px; align-items:center; flex-wrap:wrap; }
  h1 { font-size:18px; margin:0; letter-spacing:.2px; }
  h2 { font-size:15px; margin:22px 0 10px; color:#c8d4ee; text-transform:uppercase; letter-spacing:.12em; }
  .dot { width:9px; height:9px; border-radius:50%; background:var(--bad); display:inline-block; box-shadow:0 0 12px currentColor; }
  .dot.live { background:var(--ok); }
  .muted { color:var(--muted); }
  .spacer { flex:1; }
  main { padding:18px 22px 60px; max-width:1500px; margin:0 auto; }
  .summary { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:8px; }
  .stat { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:10px 14px; min-width:130px; }
  .stat b { display:block; font-size:20px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(420px, 1fr)); gap:14px; }
  .card { background:linear-gradient(180deg, var(--panel) 0%, #11182b 100%); border:1px solid var(--line); border-radius:14px; padding:14px; }
  .card h3 { margin:0 0 6px; font-size:15px; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; letter-spacing:.02em; border:1px solid transparent; }
  .b-running { background:rgba(110,168,254,.14); color:#9dc4ff; border-color:rgba(110,168,254,.35); }
  .b-wait { background:rgba(247,185,85,.14); color:#ffd28a; border-color:rgba(247,185,85,.4); }
  .b-done { background:rgba(67,209,158,.14); color:#8ff0c9; border-color:rgba(67,209,158,.35); }
  .b-bad { background:rgba(255,107,129,.14); color:#ff9aa9; border-color:rgba(255,107,129,.4); }
  .b-neutral { background:rgba(142,155,184,.12); color:#b8c3dc; border-color:rgba(142,155,184,.3); }
  table { width:100%; border-collapse:collapse; margin-top:8px; }
  th, td { text-align:left; padding:7px 8px; border-bottom:1px solid rgba(42,53,87,.7); vertical-align:top; }
  th { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.08em; font-weight:600; }
  td { font-size:13px; }
  .agent { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:12px; }
  .empty { padding:18px; text-align:center; color:var(--muted); }
  .small { font-size:12px; }
  .mono { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; }
  .scroll { max-height:420px; overflow:auto; }
  .warn { color:#ffd28a; }
  .tree-cell { display:flex; align-items:flex-start; }
  .tree-toggle { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:16px; height:17px; margin-right:4px; padding:0; border:0; background:transparent; color:var(--muted); font-size:11px; line-height:1; cursor:pointer; }
  .tree-toggle:hover { color:var(--text); }
  .tree-toggle.leaf { pointer-events:none; }
  tr.wp-spec td { background:rgba(110,168,254,.07); }
  tr.wp-spec td:first-child { box-shadow:inset 3px 0 0 var(--spec-color); }
  tr.wp-spec.spec-feat { --spec-color:#6ea8fe; }
  tr.wp-spec.spec-fix { --spec-color:#f7b955; }
  tr.wp-spec.spec-bug { --spec-color:#ff6b81; }
  tr.wp-spec.spec-fix td { background:rgba(247,185,85,.07); }
  tr.wp-spec.spec-bug td { background:rgba(255,107,129,.08); }
  tr.wp-spec .wp-link { font-weight:600; }
  .badge.b-spec-feat { background:rgba(110,168,254,.16); color:#9dc4ff; border-color:rgba(110,168,254,.4); }
  .badge.b-spec-fix { background:rgba(247,185,85,.16); color:#ffd28a; border-color:rgba(247,185,85,.4); }
  .badge.b-spec-bug { background:rgba(255,107,129,.16); color:#ff9aa9; border-color:rgba(255,107,129,.4); }
  .gh-ref { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:11px; padding:1px 6px; border-radius:6px; border:1px solid rgba(142,155,184,.35); color:#c8d4ee; background:rgba(142,155,184,.1); white-space:nowrap; }
  a.gh-ref:hover { text-decoration:none; border-color:var(--accent); color:#fff; }
  @media (max-width:640px) { .grid { grid-template-columns:1fr; } main { padding:12px; } header { padding:12px; } }
</style>
</head>
<body>
<header>
  <h1>Software Factory <span class="muted">Live</span></h1>
  <span class="row"><span id="conn-dot" class="dot"></span><span id="conn-text" class="small muted">connecting...</span></span>
  <span class="spacer"></span>
  <span id="updated" class="small muted"></span>
  <a id="op-link" class="small" href="#" target="_blank" rel="noreferrer">OpenProject</a>
</header>
<main>
  <div class="summary" id="summary"></div>
  <div id="warnings"></div>
  <h2>Runs</h2>
  <div class="grid" id="runs"><div class="empty">Loading...</div></div>
  <h2>Herdr agents</h2>
  <div class="card scroll" id="agents"><div class="empty">Loading...</div></div>
  <h2>OpenProject projects</h2>
  <div class="grid" id="projects"><div class="empty">Loading...</div></div>
</main>
<script>
  var stateLabels = {
    running: "running", queued: "queued", waiting_agent: "waiting for agent",
    waiting_dependency: "waiting for dependency", waiting_human: "waiting for human",
    done: "done", failed: "failed", blocked: "blocked", unknown: "unknown"
  };
  var stageLabels = {
    preflight: "preflight", classify: "classify", grilling: "grilling", plan: "spec + tickets",
    awaiting_approval: "approval gate", resume: "resume", execute: "execute",
    quality: "quality", review: "code review", architecture: "architecture",
    security: "security", finalize: "finalize", done: "done", failed: "failed", unknown: "-"
  };
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function stateClass(state) {
    if (state === "running") return "b-running";
    if (state === "waiting_human" || state === "waiting_agent" || state === "waiting_dependency" || state === "queued" || state === "blocked") return "b-wait";
    if (state === "done") return "b-done";
    if (state === "failed") return "b-bad";
    return "b-neutral";
  }
  function stateBadge(state) {
    return '<span class="badge ' + stateClass(state) + '">' + esc(stateLabels[state] || state || "-") + '</span>';
  }
  function stageBadge(stage) {
    return '<span class="badge b-neutral">' + esc(stageLabels[stage] || stage || "-") + '</span>';
  }
  function agentText(agent) {
    if (!agent) return '<span class="muted">-</span>';
    var parts = [];
    if (agent.paneId) parts.push(agent.paneId);
    if (agent.harness) parts.push(agent.harness);
    if (agent.model) parts.push(agent.model + (agent.modelSource === "buffer" ? " (buffer)" : ""));
    return '<span class="agent">' + esc(parts.join(" | ") || "-") + '</span>';
  }
  function timeText(ts) {
    if (!ts) return "-";
    var d = new Date(ts);
    if (isNaN(d.getTime())) return esc(ts);
    return d.toLocaleTimeString("en-US");
  }
  function renderSummary(state) {
    var runs = state.runs || [];
    var agents = state.agents || [];
    var waitingHuman = runs.filter(function (r) { return r.state === "waiting_human"; }).length;
    var working = agents.filter(function (a) { return a.status === "working"; }).length;
    var waitingAgents = runs.reduce(function (n, r) {
      return n + (r.tasks || []).filter(function (t) { return t.state === "waiting_agent"; }).length;
    }, 0);
    var el = document.getElementById("summary");
    el.innerHTML =
      '<div class="stat"><span class="muted small">Runs</span><b>' + runs.length + '</b></div>' +
      '<div class="stat"><span class="muted small">Waiting for human</span><b>' + waitingHuman + '</b></div>' +
      '<div class="stat"><span class="muted small">Agents working</span><b>' + working + '</b></div>' +
      '<div class="stat"><span class="muted small">Tasks waiting for agent</span><b>' + waitingAgents + '</b></div>';
  }
  function renderRuns(state) {
    var runs = state.runs || [];
    var el = document.getElementById("runs");
    if (!runs.length) { el.innerHTML = '<div class="empty">No runs yet. Start /factory in Herdr.</div>'; return; }
    el.innerHTML = runs.slice(0, 40).map(function (run) {
      var tasks = run.tasks || [];
      var taskRows = tasks.map(function (task) {
        var title = task.title || (task.issueNumber ? "Ticket #" + task.issueNumber : task.key);
        var link = task.url ? '<a href="' + esc(task.url) + '" target="_blank" rel="noreferrer">' + esc(title) + '</a>' : esc(title);
        return '<tr><td>' + link + (task.opKey ? ' <span class="muted small">' + esc(task.opKey) + '</span>' : '') + '</td>' +
          '<td>' + stageBadge(task.stage) + '</td><td>' + stateBadge(task.state) + '</td>' +
          '<td>' + agentText(task.agent) + '</td><td class="small muted">' + esc(task.detail || "") + '</td></tr>';
      }).join("");
      var specTitle = run.spec && run.spec.title ? run.spec.title : (run.project || run.runId);
      var specLink = run.spec && run.spec.url ? '<a href="' + esc(run.spec.url) + '" target="_blank" rel="noreferrer">' + esc(specTitle) + '</a>' : esc(specTitle);
      return '<div class="card">' +
        '<div class="row"><h3>' + specLink + '</h3>' + stateBadge(run.state) + stageBadge(run.stage) +
        (run.mode ? '<span class="badge b-neutral">' + esc(run.mode) + '</span>' : '') + '</div>' +
        '<div class="small muted">' + esc(run.project || "no project") + ' | ' + esc(run.runId) + ' | updated ' + timeText(run.updatedAt) + '</div>' +
        (run.detail ? '<div class="small" style="margin-top:6px">' + esc(run.detail) + '</div>' : '') +
        (run.agent ? '<div class="small" style="margin-top:4px">Agent: ' + agentText(run.agent) + '</div>' : '') +
        (taskRows ? '<table><thead><tr><th>Task</th><th>Stage</th><th>State</th><th>Agent</th><th>Details</th></tr></thead><tbody>' + taskRows + '</tbody></table>' : '<div class="empty small">No tasks yet</div>') +
        '</div>';
    }).join("");
  }
  function renderAgents(state) {
    var agents = state.agents || [];
    var el = document.getElementById("agents");
    if (!agents.length) { el.innerHTML = '<div class="empty">Herdr returned no agents.</div>'; return; }
    var rows = agents.map(function (agent) {
      var a = agent.assignment;
      var task = a && a.task ? (a.task.title || ("Ticket #" + a.task.issueNumber)) : "";
      return '<tr><td class="mono">' + esc(agent.paneId) + '</td>' +
        '<td>' + esc(agent.workspaceLabel || agent.workspaceId || "-") + '</td>' +
        '<td>' + esc(agent.harness || "-") + '</td>' +
        '<td>' + esc(agent.model || "-") + (agent.modelSource === "buffer" ? ' <span class="muted small">(buffer)</span>' : '') + '</td>' +
        '<td>' + stateBadge(agent.status) + '</td>' +
        '<td class="small">' + (a ? stageBadge(a.stage) + " " + stateBadge(a.state) + " " + esc(task) : '<span class="muted">-</span>') + '</td></tr>';
    }).join("");
    el.innerHTML = '<table><thead><tr><th>Pane</th><th>Workspace</th><th>Harness</th><th>Model</th><th>Herdr</th><th>Current work</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  var collapsed = {};
  var lastState = null;
  function isWpCollapsed(projectId, key) {
    return collapsed[projectId + "|" + key] === true;
  }
  function toggleWp(button) {
    var id = button.getAttribute("data-project") + "|" + button.getAttribute("data-key");
    if (collapsed[id]) delete collapsed[id];
    else collapsed[id] = true;
    if (lastState) renderProjects(lastState);
  }
  function specKind(wp) {
    var mode = String(wp.mode || "").toLowerCase();
    if (mode === "feat" || mode === "feature") return "feat";
    if (mode === "bug") return "bug";
    if (mode === "fix" || mode === "hotfix") return "fix";
    var type = String(wp.type || "").toLowerCase();
    if (type.indexOf("bug") >= 0) return "bug";
    if (type.indexOf("fix") >= 0) return "fix";
    var match = String(wp.subject || "").toLowerCase().match(/^(feat|feature|fix|hotfix|bug)\b/);
    if (match) {
      if (match[1] === "feature") return "feat";
      if (match[1] === "hotfix") return "fix";
      return match[1];
    }
    return "feat";
  }
  function ghRef(wp) {
    var gh = wp.ghIssue;
    if (!gh || gh.number == null) return "";
    var label = esc("GH#" + gh.number);
    return gh.url
      ? ' <a class="gh-ref" href="' + esc(gh.url) + '" target="_blank" rel="noreferrer">' + label + '</a>'
      : ' <span class="gh-ref">' + label + '</span>';
  }
  function renderWpRows(nodes, projectId, depth, out) {
    (nodes || []).forEach(function (wp) {
      var children = wp.children || [];
      var hasChildren = children.length > 0;
      var isCollapsed = hasChildren && isWpCollapsed(projectId, wp.key);
      var isSpec = depth === 0 && (hasChildren || Boolean(wp.mode));
      var kind = isSpec ? specKind(wp) : null;
      var rowClass = depth > 0 ? "wp-child" : (isSpec ? "wp-spec spec-" + kind : "wp-root");
      var live = wp.live;
      var toggle = hasChildren
        ? '<button type="button" class="tree-toggle" data-project="' + esc(projectId) + '" data-key="' + esc(wp.key) + '" onclick="toggleWp(this)" title="' + (isCollapsed ? "Expand" : "Collapse") + '">' + (isCollapsed ? "&#9656;" : "&#9662;") + '</button>'
        : (depth > 0 ? '<span class="tree-toggle leaf"></span>' : '');
      out.push('<tr class="' + rowClass + '"><td><div class="tree-cell" style="padding-left:' + (depth * 16) + 'px">' + toggle +
        '<span><a class="wp-link" href="' + esc(wp.url) + '" target="_blank" rel="noreferrer">' + esc(wp.subject) + '</a>' +
        (wp.key ? ' <span class="muted small">' + esc(wp.key) + '</span>' : '') + ghRef(wp) + '</span></div></td>' +
        '<td>' + (isSpec ? '<span class="badge b-spec-' + kind + '" title="Spec">spec: ' + kind + '</span> ' : '') + esc(wp.type || "-") + '</td><td>' + esc(wp.status || "-") + '</td>' +
        '<td>' + (live ? stageBadge(live.stage) + " " + stateBadge(live.state) : '<span class="muted">-</span>') + '</td>' +
        '<td>' + (live ? agentText(live.agent) : '<span class="muted">-</span>') + '</td></tr>');
      if (hasChildren && !isCollapsed) renderWpRows(children, projectId, depth + 1, out);
    });
    return out;
  }
  function renderProjects(state) {
    var projects = state.projects || [];
    var el = document.getElementById("projects");
    if (!projects.length) {
      var error = state.openproject && state.openproject.error ? state.openproject.error : "No OpenProject projects.";
      el.innerHTML = '<div class="empty">' + esc(error) + '</div>';
      return;
    }
    el.innerHTML = projects.map(function (project) {
      var rows = renderWpRows(project.workPackages || [], project.identifier, 0, []).join("");
      var runs = (project.runs || []).length;
      return '<div class="card">' +
        '<div class="row"><h3><a href="' + esc(project.url) + '" target="_blank" rel="noreferrer">' + esc(project.name) + '</a></h3>' +
        '<span class="badge b-neutral">' + esc(project.identifier) + '</span>' +
        '<span class="muted small">' + runs + ' run(s)</span></div>' +
        (project.error ? '<div class="small warn">' + esc(project.error) + '</div>' : '') +
        (rows ? '<table><thead><tr><th>Work package</th><th>Type</th><th>OpenProject</th><th>Live stage</th><th>Agent</th></tr></thead><tbody>' + rows + '</tbody></table>' : '<div class="empty small">No work packages</div>') +
        '</div>';
    }).join("");
  }
  function render(state) {
    lastState = state;
    document.getElementById("updated").textContent = "updated " + timeText(state.generatedAt);
    var opLink = document.getElementById("op-link");
    if (state.openproject && state.openproject.baseUrl) opLink.href = state.openproject.baseUrl;
    var warnings = state.warnings || [];
    document.getElementById("warnings").innerHTML = warnings.length
      ? '<div class="card small warn">' + warnings.map(esc).join("<br>") + '</div>'
      : "";
    renderSummary(state);
    renderRuns(state);
    renderAgents(state);
    renderProjects(state);
  }
  function setConn(live, text) {
    var dot = document.getElementById("conn-dot");
    dot.className = "dot" + (live ? " live" : "");
    document.getElementById("conn-text").textContent = text;
  }
  function start() {
    if (typeof EventSource === "function") {
      var es = new EventSource("/events");
      es.onopen = function () { setConn(true, "live"); };
      es.onerror = function () { setConn(false, "reconnecting..."); };
      es.onmessage = function (event) {
        try { render(JSON.parse(event.data)); setConn(true, "live"); } catch (err) {}
      };
      return;
    }
    setConn(false, "polling");
    setInterval(function () {
      fetch("/api/state").then(function (r) { return r.json(); }).then(render).catch(function () {});
    }, ${Number(refreshIntervalMs) || 1500});
  }
  start();
</script>
</body>
</html>`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

export async function startLiveServer({
  port = Number(process.env.FACTORY_LIVE_PORT || 4173),
  host = "127.0.0.1",
  env = process.env,
  exec = defaultExec,
  fetch: fetchFn = globalThis.fetch,
  stateDir,
  pollIntervalMs = 1500,
  detectModels = true,
  now = () => new Date(),
} = {}) {
  const resolvedStateDir = stateDir || resolveStateDir(env);
  const clients = new Set();
  const modelCache = new Map();
  const openProjectCache = { at: 0, value: null };
  let latest = {
    ok: false,
    generatedAt: now().toISOString(),
    liveUrl: null,
    projects: [],
    runs: [],
    agents: [],
    warnings: ["Starting the live panel..."],
  };
  let refreshInFlight = null;

  async function refresh() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
      latest = await buildLiveState({
        env,
        exec,
        fetch: fetchFn,
        stateDir: resolvedStateDir,
        liveUrl: `http://${host}:${server?.address()?.port ?? port}`,
        detectModels,
        now,
        modelCache,
        openProjectCache,
      });
      return latest;
    })()
      .catch((err) => {
        latest = {
          ...latest,
          ok: false,
          generatedAt: now().toISOString(),
          warnings: [`Live refresh failed: ${err.message}`],
        };
        return latest;
      })
      .finally(() => {
        refreshInFlight = null;
      });
    return refreshInFlight;
  }

  function broadcast(state) {
    const payload = `data: ${JSON.stringify(state)}\n\n`;
    for (const res of clients) {
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  let server = null;
  server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
    } catch {
      sendJson(res, 400, { ok: false, error: "Invalid URL." });
      return;
    }

    if (url.pathname === "/") {
      const html = renderDashboardHtml({ refreshIntervalMs: pollIntervalMs });
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (url.pathname === "/api/state") {
      sendJson(res, 200, latest);
      return;
    }

    if (url.pathname === "/health") {
      sendJson(res, 200, { ok: true, generatedAt: latest.generatedAt });
      return;
    }

    if (url.pathname === "/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(": connected\n\n");
      res.write(`data: ${JSON.stringify(latest)}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found." });
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  const actualPort = server.address().port;
  const liveUrl = `http://${host}:${actualPort}`;
  await refresh();
  latest = { ...latest, liveUrl };
  broadcast(latest);

  const timer = setInterval(async () => {
    await refresh();
    broadcast(latest);
  }, Math.max(250, pollIntervalMs));
  if (typeof timer.unref === "function") timer.unref();

  return {
    server,
    host,
    port: actualPort,
    url: liveUrl,
    getState: () => latest,
    refresh,
    async close() {
      clearInterval(timer);
      for (const res of clients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      clients.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
