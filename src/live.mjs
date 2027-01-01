import http from "node:http";
import { realpathSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  defaultExec,
  readWindowsUserEnvVar,
  refreshOpenProjectEnvOn401,
  resolveGithubState,
  resolveGithubType,
  stripGithubPrefix,
} from "./shared.mjs";
import { readRunEvents, resolveStateDir } from "./journal.mjs";
import { renderDocsHtml } from "./commands.mjs";

const TERMINAL_STATES = new Set(["done", "failed", "stopped", "waiting_human"]);
const MODEL_CACHE_TTL_MS = 5_000;
const GITHUB_CACHE_TTL_MS = 30_000;
const STATUS_MODEL_PATTERNS = [
  /\b(?:Build|Plan)\s+·\s+([^\s·]+)/gi,
  /\b([\w./:-]+)\s+·\s+(?:API Usage Billing|Claude\s+(?:Max|Pro|Team|Enterprise))/gi,
];
const MODEL_PATTERNS = [
  /\b(claude[\s-]+(?:[\d][\w.-]*[\s-]+)*(?:opus|sonnet|haiku)(?:[\s-]+[\d][\w.-]*)*)/gi,
  /\b(gpt-?[0-9][\w.-]*)/gi,
  /\b(o[134](?:-mini|-pro)?)\b/gi,
  /\b(gemini[\s-]*[0-9][\w.-]*)/gi,
  /\b(deepseek[\s-]*[\w.-]+)/gi,
  /\b(qwen[\s-]*[\w.-]+)/gi,
  /\b(kimi[\s-]*[\w.-]+)/gi,
  /\b(llama[\s-]*[\w.-]+)/gi,
  /\b(mistral[\s-]*[\w.-]+)/gi,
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

function structuredErrorMessage(detail) {
  const text = String(detail ?? "").trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    const message = parsed?.error?.message ?? parsed?.message;
    return typeof message === "string" && message.trim() ? message.trim() : null;
  } catch {
    return null;
  }
}

export function humanizeDetail(detail) {
  const text = String(detail ?? "").trim();
  const message = structuredErrorMessage(text);
  if (!message) return text;
  return message.charAt(0).toUpperCase() + message.slice(1);
}

function normalizeState(state, detail) {
  if (state !== "waiting_human") return state;
  if (structuredErrorMessage(detail)) return "failed";
  const text = String(detail ?? "").trim();
  if (/^(spawn\b|timed out\b|verification failed\b|post-merge verification failed\b|quality stage\b|fixer pane\b|rework cap exceeded\b|quality loop escalated\b)/i.test(text)) {
    return "failed";
  }
  return state;
}

function lowerFirst(text) {
  const value = String(text ?? "");
  return value ? value.charAt(0).toLowerCase() + value.slice(1) : value;
}

function isClosedOpStatus(status) {
  return /^(closed|rejected|done|archived)$/i.test(String(status ?? "").trim());
}

function isPaneAssignedToTask(pane, run, task) {
  const assignment = pane?.assignment;
  if (!assignment || assignment.runId !== run.runId) return false;
  return assignment.task?.key === task.key;
}

function reconcileLiveStatuses(runs, agents, closedOpKeys = new Set(), { herdrAvailable = true } = {}) {
  const agentByPane = new Map(agents.map((agent) => [agent.paneId, agent]));
  const runsById = new Map(runs.map((run) => [run.runId, run]));
  for (const run of runs) {
    let workingTask = null;
    let pausedTask = null;
    for (const task of run.tasks) {
      if (task.opKey && closedOpKeys.has(task.opKey)) {
        if (task.state !== "done") {
          task.state = "done";
          task.detail = "Closed in OpenProject";
        }
        if (task.agent?.providerPause) {
          task.agent = { ...task.agent, providerPause: null };
        }
        continue;
      }
      const paneId = task.agent?.paneId;
      const pane = paneId ? agentByPane.get(paneId) : null;
      if (!isPaneAssignedToTask(pane, run, task)) {
        if (task.agent?.providerPause) {
          task.agent = { ...task.agent, providerPause: null };
        }
        continue;
      }
      if (task.state === "done") continue;
      if (pane?.providerPause) {
        task.state = "retrying";
        task.detail = pane.providerPause.detail;
        pausedTask = task;
        continue;
      }
      if (!paneId || pane?.status !== "working") continue;
      if (/\bprovider error\b/i.test(task.detail || "")) continue;
      if (["waiting_human", "failed", "waiting_agent"].includes(task.state)) {
        task.state = "running";
        task.detail = task.detail
          ? `Agent is still working; ${lowerFirst(task.detail)}`
          : "Agent is still working";
      }
      if (task.state === "running") workingTask = task;
    }
    const orchPaneId = run.orchestrator?.paneId ?? null;
    const orchPane = orchPaneId ? agentByPane.get(orchPaneId) : null;
    const specClosedInOp = Boolean(run.opKey && closedOpKeys.has(run.opKey));
    if (specClosedInOp) {
      run.state = "done";
    } else if (
      run.stage === "plan" &&
      run.state === "done" &&
      (run.tasks.some((task) => task.state !== "done") ||
        orchPane?.factorySkillUsed ||
        orchPane?.status === "working")
    ) {
      run.state = "running";
    } else if (pausedTask && (run.state === "failed" || run.state === "waiting_human")) {
      run.state = "running";
    }
    if (pausedTask) {
      run.detail = pausedTask.detail;
    } else if (workingTask && (run.state === "failed" || run.state === "waiting_human")) {
      run.state = "running";
      run.detail = "Agent is still working in Herdr";
    }
    if (herdrAvailable) {
      const hasWorkingAssignedAgent = agents.some(
        (agent) =>
          agent.assignment?.runId === run.runId &&
          (agent.status === "working" || Boolean(agent.providerPause))
      );
      const hasWorkingWorkspacePeer =
        Boolean(orchPane?.factorySkillUsed && orchPane?.workspaceId) &&
        agents.some(
          (agent) =>
            agent.paneId !== orchPaneId &&
            agent.workspaceId === orchPane.workspaceId &&
            (agent.status === "working" || Boolean(agent.providerPause))
        );
      const hasLiveActivity =
        orchPane?.status === "working" ||
        hasWorkingAssignedAgent ||
        hasWorkingWorkspacePeer ||
        Boolean(workingTask) ||
        Boolean(pausedTask);
      const hasHerdrAnchor = Boolean(
        orchPaneId || run.agent?.paneId || run.tasks.some((task) => Boolean(task.agent?.paneId))
      );
      if (!hasLiveActivity && hasHerdrAnchor) {
        if (!TERMINAL_STATES.has(run.state)) {
          run.state = "stopped";
          run.detail = "Stopped (no active Herdr panes)";
        } else if (run.state === "waiting_human" && orchPaneId && !orchPane) {
          run.state = "stopped";
          run.detail = "Stopped (orchestrator pane closed)";
        }
        if (run.state !== "waiting_human") {
          for (const task of run.tasks) {
            if (!TERMINAL_STATES.has(task.state)) {
              task.state = "stopped";
              task.detail = "Stopped (no active Herdr panes)";
            }
          }
        }
      }
    }
  }
  const activeRunByOrchestrator = new Map();
  for (const run of runs) {
    const orchPane = run.orchestrator?.paneId;
    if (!orchPane) continue;
    if (TERMINAL_STATES.has(run.state) && run.state !== "waiting_human") continue;
    const prev = activeRunByOrchestrator.get(orchPane);
    if (!prev || String(run.updatedAt || "") > String(prev.updatedAt || "")) {
      activeRunByOrchestrator.set(orchPane, run);
    }
  }
  for (const agent of agents) {
    const orchRun = activeRunByOrchestrator.get(agent.paneId);
    if (orchRun) {
      agent.role = "orchestrator";
      agent.orchestratingRunId = orchRun.runId;
      if (
        agent.assignment &&
        agent.assignment.runId !== orchRun.runId &&
        (TERMINAL_STATES.has(String(agent.assignment.state ?? "")) ||
          String(orchRun.updatedAt || "") >= String(agent.assignment.updatedAt || ""))
      ) {
        agent.assignment = null;
      }
    } else if (agent.factorySkillUsed) {
      agent.role = "orchestrator";
    } else {
      agent.role = "worker";
    }
    const assignment = agent.assignment;
    if (!assignment) continue;
    if (assignment.task?.opKey && closedOpKeys.has(assignment.task.opKey)) {
      assignment.state = "done";
      assignment.active = false;
      assignment.detail = "Closed in OpenProject";
      continue;
    }
    const run = runsById.get(assignment.runId);
    if (run && run.state === "stopped" && !TERMINAL_STATES.has(String(assignment.state ?? ""))) {
      assignment.state = "stopped";
      assignment.active = false;
      assignment.detail = "Stopped (no active Herdr panes)";
      continue;
    }
    if (!assignment.task && agent.status !== "working" && run && (run.tasks.length > 0 || TERMINAL_STATES.has(run.state))) {
      assignment.state = TERMINAL_STATES.has(run.state) ? run.state : "done";
      assignment.active = false;
      continue;
    }
    if (agent.providerPause) {
      assignment.state = "retrying";
      assignment.active = false;
      assignment.detail = agent.providerPause.detail;
      continue;
    }
    const providerPause = /\bprovider error\b/i.test(assignment.detail || "");
    if (agent.status === "working" && !providerPause && ["waiting_human", "failed", "waiting_agent"].includes(assignment.state)) {
      assignment.state = "running";
      assignment.active = true;
      assignment.detail = assignment.detail
        ? `Agent is still working; ${lowerFirst(assignment.detail)}`
        : "Agent is still working";
    } else {
      assignment.active = !TERMINAL_STATES.has(String(assignment.state ?? ""));
    }
  }
}

function isValidDetectedModel(value) {
  if (!value || value.length < 3) return false;
  if (/^[<\[{].*[>\]}]$/.test(value)) return false;
  if (/^(model|unknown|none|null|undefined)$/i.test(value)) return false;
  return true;
}

function lastRegexMatch(text, pattern) {
  let last = null;
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  for (const match of text.matchAll(re)) {
    const candidate = match[1]
      ?.replace(/[.,;:!?)\]}]+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (isValidDetectedModel(candidate)) {
      last = candidate;
    }
  }
  return last;
}

export function detectModelFromText(text, harness = null) {
  const source = String(text ?? "");
  for (const pattern of STATUS_MODEL_PATTERNS) {
    const value = lastRegexMatch(source, pattern);
    if (value) return value;
  }
  if (harness === "claude") return null;
  const tail = source.split(/\r?\n/).slice(-40).join("\n");
  for (const pattern of MODEL_PATTERNS) {
    const value = lastRegexMatch(tail, pattern);
    if (value) return value;
  }
  return null;
}

const RETRY_PATTERN = /\bRetrying in (\d+)s\s*·\s*attempt (\d+)\s*·\s*([^\n]+(?:\n[ \t]+[^\n]+)*)/i;

export function detectProviderPause(text) {
  const match = String(text ?? "").match(RETRY_PATTERN);
  if (!match) return null;
  const message = match[3].replace(/\s+/g, " ").replace(/["'.,;:\s]+$/, "").trim();
  if (!message) return null;
  const model = message.match(/\bmodel\s+([^\s,;]+)/i);
  return {
    retryInSeconds: Number(match[1]),
    attempt: Number(match[2]),
    model: model ? model[1].replace(/[.,;:!?)\]}]+$/, "") : null,
    detail: `Retrying in ${match[1]}s · attempt ${match[2]} · ${message}`,
  };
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
        orchestrator: null,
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
    if (event.orchestrator?.paneId) run.orchestrator = event.orchestrator;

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
      if (event.state) next.state = normalizeState(event.state, event.detail);
      if (event.agentReleased && next.state === "running") {
        next.agent = null;
      } else if (Object.prototype.hasOwnProperty.call(event, "agent")) {
        next.agent = event.agent;
      }
      if (event.detail) next.detail = humanizeDetail(event.detail);
      next.updatedAt = event.ts || next.updatedAt;
      run.tasks.set(normalized.key, next);
      if (event.stage) run.stage = event.stage;
      continue;
    }

    if (event.stage) run.stage = event.stage;
    if (event.state) run.state = normalizeState(event.state, event.detail);
    if (event.detail) run.detail = humanizeDetail(event.detail);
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
    const orchPane = event?.orchestrator?.paneId;
    if (orchPane && event?.runId) {
      const existing = assignments.get(orchPane);
      if (existing && existing.runId !== event.runId) {
        assignments.delete(orchPane);
      }
    }
    if (event?.runId && !event.task && TERMINAL_STATES.has(String(event.state ?? ""))) {
      const normalizedState = normalizeState(event.state, event.detail);
      for (const [, existing] of assignments.entries()) {
        if (existing.runId === event.runId && !existing.task && !TERMINAL_STATES.has(String(existing.state ?? ""))) {
          existing.state = normalizedState;
        }
      }
    }
    const agent = event?.agent;
    if (!agent?.paneId) continue;
    if (event.agentReleased) {
      assignments.delete(agent.paneId);
      continue;
    }
    assignments.set(agent.paneId, {
      runId: event.runId,
      project: event.project || null,
      stage: event.stage || null,
      state: event.state ? normalizeState(event.state, event.detail) : null,
      task: event.task ? normalizeTask(event.task) : null,
      detail: humanizeDetail(event.detail || ""),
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

async function readOpenProjectState({ env, exec, fetch: fetchFn, cache }) {
  let baseUrl = String(env?.OPENPROJECT_BASE_URL ?? "").trim().replace(/\/+$/, "");
  let token = String(env?.OPENPROJECT_API_TOKEN ?? "").trim();
  if ((!baseUrl || !token) && process.platform === "win32" && env === process.env) {
    const [regUrl, regToken] = await Promise.all([
      baseUrl ? null : readWindowsUserEnvVar("OPENPROJECT_BASE_URL", exec),
      token ? null : readWindowsUserEnvVar("OPENPROJECT_API_TOKEN", exec),
    ]);
    if (regUrl) {
      baseUrl = regUrl.replace(/\/+$/, "");
      env.OPENPROJECT_BASE_URL = baseUrl;
    }
    if (regToken) {
      token = regToken;
      env.OPENPROJECT_API_TOKEN = token;
    }
  }
  if (!baseUrl || !token) {
    return { ok: false, error: "OPENPROJECT_BASE_URL / OPENPROJECT_API_TOKEN are not set." };
  }

  const nowMs = Date.now();
  if (cache.value && nowMs - cache.at < 5_000) {
    return cache.value;
  }

  const buildAuthHeader = () => `Basic ${Buffer.from(`apikey:${token}`).toString("base64")}`;
  let authHeader = buildAuthHeader();
  async function request(endpoint, allowRefresh = true) {
    const response = await fetchFn(`${baseUrl}${endpoint}`, {
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
      },
    });
    if (response.status === 401 && allowRefresh && (await refreshOpenProjectEnvOn401({ env, exec }))) {
      baseUrl = String(env?.OPENPROJECT_BASE_URL ?? "").trim().replace(/\/+$/, "");
      token = String(env?.OPENPROJECT_API_TOKEN ?? "").trim();
      authHeader = buildAuthHeader();
      return request(endpoint, false);
    }
    if (!response.ok) {
      throw new Error(`OpenProject API ${endpoint} returned HTTP ${response.status}.`);
    }
    return response.json();
  }

  const [collection, me] = await Promise.all([
    request("/api/v3/projects?pageSize=100"),
    request("/api/v3/users/me").catch(() => null),
  ]);
  const user =
    me && typeof me === "object" && (me.login || me.name)
      ? {
          id: me.id != null ? String(me.id) : null,
          login: me.login ?? null,
          name: me.name ?? me.login ?? null,
        }
      : null;
  const projects = (collection?._embedded?.elements ?? []).map((project) => ({
    id: String(project.id),
    identifier: project.identifier ?? String(project.id),
    name: project.name ?? project.identifier ?? String(project.id),
    url: `${baseUrl}/projects/${project.identifier ?? project.id}`,
  }));

  const boardsByProject = new Map();
  const statusMap = new Map();
  try {
    const [gridsData, statusesData] = await Promise.all([
      request("/api/v3/grids?pageSize=100").catch(() => null),
      request("/api/v3/statuses").catch(() => null),
    ]);
    for (const status of statusesData?._embedded?.elements ?? []) {
      const id = String(status?.id ?? "");
      if (id) {
        statusMap.set(id, {
          id,
          name: status.name ?? id,
          isClosed: Boolean(status.isClosed),
          color: status.color ?? null,
        });
      }
    }

    const boardGrids = (gridsData?._embedded?.elements ?? []).filter((grid) =>
      /^\/projects\/([^/]+)\/boards(?:\/|$)/.test(String(grid?._links?.scope?.href ?? ""))
    );
    await Promise.all(
      boardGrids.map(async (grid) => {
        const scopeMatch = String(grid?._links?.scope?.href ?? "").match(
          /^\/projects\/([^/]+)\/boards/
        );
        if (!scopeMatch) return;
        const projectIdentifier = decodeURIComponent(scopeMatch[1]);
        const widgets = [...(grid.widgets ?? [])]
          .filter((w) => w?.identifier === "work_package_query" && w?.options?.queryId != null)
          .sort((a, b) => (a.startRow - b.startRow) || (a.startColumn - b.startColumn));
        const columns = await Promise.all(
          widgets.map(async (widget) => {
            const queryId = widget.options.queryId;
            try {
              const query = await request(
                `/api/v3/queries/${encodeURIComponent(queryId)}?pageSize=100`
              );
              const results = query?._embedded?.results;
              const items = (results?._embedded?.elements ?? []).map((wp) => ({
                id: String(wp.id),
                key: `OP#${wp.id}`,
                subject: wp.subject ?? `Work package ${wp.id}`,
                status: wp._links?.status?.title ?? "",
                type: wp._links?.type?.title ?? "",
                priority: wp._links?.priority?.title ?? "",
                assignee: wp._links?.assignee?.title ?? null,
                parentKey: extractParentKey(wp._links?.parent?.href),
                parentTitle: wp._links?.parent?.title ?? null,
                updatedAt: wp.updatedAt ?? null,
                url: `${baseUrl}/work_packages/${wp.id}`,
              }));
              const statusFilter = (widget.options?.filters ?? []).find((f) => f?.status)?.status;
              const statusId = Array.isArray(statusFilter?.values)
                ? String(statusFilter.values[0] ?? "")
                : statusFilter?.values != null
                  ? String(statusFilter.values)
                  : "";
              const statusInfo = statusId ? statusMap.get(statusId) : null;
              return {
                widgetId: String(widget.id ?? queryId),
                queryId: String(queryId),
                name: query?.name ?? statusInfo?.name ?? `Column ${widget.startColumn ?? ""}`.trim(),
                column: widget.startColumn ?? 0,
                statusId: statusId || null,
                statusColor: statusInfo?.color ?? null,
                isClosed: statusInfo?.isClosed ?? false,
                total: Number.isFinite(results?.total) ? results.total : items.length,
                items,
              };
            } catch (err) {
              return {
                widgetId: String(widget.id ?? queryId),
                queryId: String(queryId),
                name: `Column ${widget.startColumn ?? ""}`.trim(),
                column: widget.startColumn ?? 0,
                statusId: null,
                statusColor: null,
                isClosed: false,
                total: 0,
                items: [],
                error: err.message,
              };
            }
          })
        );
        const list = boardsByProject.get(projectIdentifier) ?? [];
        list.push({
          id: String(grid.id),
          name: grid.name || `Board #${grid.id}`,
          url: `${baseUrl}/projects/${encodeURIComponent(projectIdentifier)}/boards/${grid.id}`,
          columns,
        });
        boardsByProject.set(projectIdentifier, list);
      })
    );
  } catch {
    // Boards are optional; keep project work packages working if grids fail.
  }

  const ghLinkCache = (cache.ghLinks ??= new Map());
  async function readGithubIssue(wpId, descriptionRaw, subjectRaw = "") {
    const descMatch = String(descriptionRaw ?? "").match(
      /GitHub:[^\n]*?(https?:\/\/[^\s)\]]+\/issues\/(\d+))/i
    );
    if (descMatch) {
      return { number: Number(descMatch[2]), url: descMatch[1] };
    }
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
    if (!value) {
      const subjectMatch = String(subjectRaw ?? "").match(/^\s*\[#(\d+)\]/);
      if (subjectMatch) {
        value = { number: Number(subjectMatch[1]), url: null };
      }
    }
    ghLinkCache.set(wpId, { at, value });
    return value;
  }

  const wpFilters = encodeURIComponent(JSON.stringify([{ status: { operator: "*", values: [] } }]));
  const wpSort = encodeURIComponent(JSON.stringify([["id", "desc"]]));
  const withWorkPackages = await Promise.all(
    projects.map(async (project) => {
      try {
        let data;
        try {
          data = await request(
            `/api/v3/projects/${encodeURIComponent(project.id)}/work_packages?pageSize=100&filters=${wpFilters}&sortBy=${wpSort}`
          );
        } catch (err) {
          if (!/HTTP 404\b/.test(err?.message || "")) throw err;
          data = await request(
            `/api/v3/projects/${encodeURIComponent(project.id)}/work_packages?pageSize=100`
          );
        }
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
            ghIssue: await readGithubIssue(wp.id, wp.description?.raw, wp.subject),
            live: null,
          }))
        );
        const boards = boardsByProject.get(project.identifier) ?? boardsByProject.get(project.id) ?? [];
        return { ...project, boards, workPackages };
      } catch (err) {
        const boards = boardsByProject.get(project.identifier) ?? boardsByProject.get(project.id) ?? [];
        return { ...project, boards, workPackages: [], error: err.message };
      }
    })
  );

  const value = { ok: true, baseUrl, user, projects: withWorkPackages };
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

function normalizeFsPath(value) {
  if (!value) return "";
  const resolved = path.resolve(String(value));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function readTailText(filePath, maxBytes = 65_536) {
  const info = await stat(filePath);
  const len = Math.min(info.size, maxBytes);
  if (len <= 0) return "";
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, info.size - len);
    return buf.toString("utf8");
  } finally {
    await fh.close();
  }
}

async function readClaudeSessionModel({ profileDir, cwd, sessionId }) {
  if (sessionId) {
    const projectSlug = String(cwd || "").replace(/[^a-zA-Z0-9-]/g, "-");
    const jsonlPath = path.join(profileDir, "projects", projectSlug, `${sessionId}.jsonl`);
    try {
      const tail = await readTailText(jsonlPath);
      const lines = tail.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim();
        if (!line) continue;
        try {
          const entry = JSON.parse(line);
          const model = entry?.requestedModel || entry?.params?.model || entry?.message?.model || null;
          if (typeof model === "string" && isValidDetectedModel(model.trim())) {
            return model.trim();
          }
        } catch {
          // Ignore partial first line or malformed entry.
        }
      }
    } catch {
      // Session jsonl may not exist yet.
    }
  }
  try {
    const raw = await readFile(path.join(profileDir, "settings.json"), "utf8");
    const settings = JSON.parse(raw);
    const model = settings?.model;
    if (typeof model === "string" && isValidDetectedModel(model.trim())) {
      return model.trim();
    }
  } catch {
    // Ignore missing or unreadable settings.json.
  }
  return null;
}

async function listClaudeSessions(env) {
  const home = String(env?.USERPROFILE ?? env?.HOME ?? homedir()).trim();
  if (!home) return [];
  const profileDirs = [];
  const explicitDir = String(env?.CLAUDE_CONFIG_DIR ?? "").trim();
  if (explicitDir) profileDirs.push(explicitDir);
  try {
    const entries = await readdir(home, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith(".claude")) {
        const dir = path.join(home, entry.name);
        if (!profileDirs.includes(dir)) profileDirs.push(dir);
      }
    }
  } catch {
    // Ignore unreadable home directory.
  }

  const sessions = [];
  for (const profileDir of profileDirs) {
    const sessionsDir = path.join(profileDir, "sessions");
    let files;
    try {
      files = await readdir(sessionsDir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await readFile(path.join(sessionsDir, file), "utf8");
        const parsed = JSON.parse(raw);
        if (!parsed?.sessionId || !parsed?.cwd) continue;
        if (parsed.pid && !isPidAlive(Number(parsed.pid))) continue;
        sessions.push({
          profileDir,
          pid: Number(parsed.pid) || null,
          sessionId: String(parsed.sessionId),
          cwd: String(parsed.cwd),
          cwdKey: normalizeFsPath(parsed.cwd),
          name: typeof parsed.name === "string" ? parsed.name.trim() : "",
          updatedAt: Number(parsed.updatedAt) || 0,
        });
      } catch {
        // Ignore malformed session files.
      }
    }
  }
  return sessions;
}

const FACTORY_SKILL_RE = /^\/?(?:software-factory:)?factory$/i;

function matchTerminalTitle(sessionTitle, terminalTitle) {
  const target = String(sessionTitle ?? "").trim();
  const title = String(terminalTitle ?? "").trim();
  if (!target || !title) return false;
  if (target === title) return true;
  if (/(?:…|\.{3})$/.test(title)) {
    const prefix = title.replace(/(?:…|\.{3})$/, "").trim();
    if (prefix.length >= 6 && target.startsWith(prefix)) return true;
  }
  return false;
}

function findClaudeSessionForAgent(agent, claudeSessions) {
  if ((agent.agent ?? null) !== "claude" || !agent.cwd || !claudeSessions.length) return null;
  const cwdKey = normalizeFsPath(agent.cwd);
  const matchingCwd = claudeSessions.filter((s) => s.cwdKey === cwdKey);
  if (!matchingCwd.length) return null;

  const title = String(agent.terminal_title_stripped ?? agent.terminal_title ?? "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  const isGenericTitle = !title || /^claude code$/i.test(title);
  let target = null;
  if (!isGenericTitle) {
    target =
      matchingCwd.find((s) => s.name && s.name === title) ||
      matchingCwd.find((s) => s.name && matchTerminalTitle(s.name, title)) ||
      null;
  }
  if (!target && matchingCwd.length === 1) {
    target = matchingCwd[0];
  }
  return target;
}

function claudeSessionJsonlPath({ profileDir, cwd, sessionId }) {
  if (!sessionId) return null;
  const projectSlug = String(cwd || "").replace(/[^a-zA-Z0-9-]/g, "-");
  return path.join(profileDir, "projects", projectSlug, `${sessionId}.jsonl`);
}

export function detectFactorySkillInSessionJsonl(text) {
  const source = String(text ?? "");
  if (!source) return false;
  let active = false;
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (
      !line.includes("/clear") &&
      !line.includes("/factory") &&
      !line.includes("software-factory:factory") &&
      !line.includes('"Skill"') &&
      !line.includes('"factory"')
    ) {
      continue;
    }
    try {
      const entry = JSON.parse(line);
      if (entry?.type === "user" && typeof entry?.message?.content === "string") {
        const content = entry.message.content;
        if (content.includes("<command-name>/clear</command-name>")) {
          active = false;
        }
        if (/<command-name>\s*\/(?:software-factory:)?factory\s*<\/command-name>/i.test(content)) {
          active = true;
        }
      } else if (entry?.type === "assistant" && Array.isArray(entry?.message?.content)) {
        for (const block of entry.message.content) {
          if (
            block?.type === "tool_use" &&
            block?.name === "Skill" &&
            FACTORY_SKILL_RE.test(String(block?.input?.skill ?? "").trim())
          ) {
            active = true;
          }
        }
      } else if (
        entry?.type === "call-started" &&
        entry?.name === "Skill" &&
        FACTORY_SKILL_RE.test(String(entry?.input?.skill ?? "").trim())
      ) {
        active = true;
      }
    } catch {
      // Ignore malformed JSONL lines.
    }
  }
  return active;
}

export function detectFactorySkillInOpenCodeParts(parts) {
  for (const part of parts ?? []) {
    const rawData = part?.data;
    if (!rawData) continue;
    let parsed = rawData;
    if (typeof rawData === "string") {
      if (!/factory/i.test(rawData)) continue;
      try {
        parsed = JSON.parse(rawData);
      } catch {
        continue;
      }
    }
    const kind = String(part?.type ?? parsed?.type ?? "").toLowerCase();
    const toolName = String(parsed?.name ?? parsed?.tool ?? "").trim();
    if (kind !== "tool" || !/^skill$/i.test(toolName)) continue;
    const input = parsed?.state?.input ?? parsed?.input ?? {};
    const skillName = String(input.id ?? input.name ?? input.skill ?? "").trim();
    if (FACTORY_SKILL_RE.test(skillName)) return true;
    const content = parsed?.state?.content;
    if (
      Array.isArray(content) &&
      content.some((block) => /<skill_content\s+name=["'](?:software-factory:)?factory["']/i.test(String(block?.text ?? "")))
    ) {
      return true;
    }
  }
  return false;
}

function resolveOpenCodeDbPath(env) {
  const explicitDir = String(env?.OPENCODE_DATA_DIR ?? "").trim();
  if (explicitDir) return path.join(explicitDir, "opencode.db");
  const xdgData = String(env?.XDG_DATA_HOME ?? "").trim();
  if (xdgData) return path.join(xdgData, "opencode", "opencode.db");
  const home = String(env?.USERPROFILE ?? env?.HOME ?? homedir()).trim();
  if (!home) return null;
  return path.join(home, ".local", "share", "opencode", "opencode.db");
}

async function listOpenCodeSessions(env, cwdKeys) {
  if (!cwdKeys?.size) return [];
  const dbPath = resolveOpenCodeDbPath(env);
  if (!dbPath) return [];
  try {
    await stat(dbPath);
  } catch {
    return [];
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    return [];
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => String(row.name))
    );
    const sessionTable = tables.has("session_v2") ? "session_v2" : tables.has("session") ? "session" : null;
    const partTable =
      sessionTable === "session_v2" && tables.has("session_part")
        ? "session_part"
        : tables.has("part")
          ? "part"
          : null;
    if (!sessionTable || !partTable) return [];

    const rows = db
      .prepare(
        `SELECT id, directory, title, time_updated FROM ${sessionTable} WHERE directory IS NOT NULL AND title IS NOT NULL AND title != '' ORDER BY time_updated DESC LIMIT 200`
      )
      .all();
    const matched = [];
    for (const row of rows) {
      const cwdKey = normalizeFsPath(row.directory);
      if (!cwdKeys.has(cwdKey)) continue;
      matched.push({
        id: String(row.id),
        cwdKey,
        title: String(row.title).trim(),
        timeUpdated: Number(row.time_updated) || 0,
      });
    }
    if (!matched.length) return [];

    const partCols = new Set(
      db.prepare(`PRAGMA table_info(${partTable})`).all().map((col) => String(col.name))
    );
    const hasTypeCol = partCols.has("type");
    const partStmt = hasTypeCol
      ? db.prepare(`SELECT type, data FROM ${partTable} WHERE session_id = ? AND type = 'tool' AND data LIKE '%factory%'`)
      : db.prepare(`SELECT data FROM ${partTable} WHERE session_id = ? AND data LIKE '%factory%'`);

    return matched.map((session) => ({
      ...session,
      factorySkillUsed: detectFactorySkillInOpenCodeParts(partStmt.all(session.id)),
    }));
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

function findOpenCodeSessionForAgent(agent, openCodeSessions) {
  if ((agent.agent ?? null) !== "opencode" || !agent.cwd || !openCodeSessions.length) return null;
  const cwdKey = normalizeFsPath(agent.cwd);
  const matchingCwd = openCodeSessions.filter((s) => s.cwdKey === cwdKey);
  if (!matchingCwd.length) return null;

  const title = String(agent.terminal_title_stripped ?? agent.terminal_title ?? "")
    .replace(/^OC\s*\|\s*/i, "")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  if (!title || /^opencode$/i.test(title)) return null;

  return (
    matchingCwd.find((s) => s.title === title) ||
    matchingCwd.find((s) => matchTerminalTitle(s.title, title)) ||
    null
  );
}

async function readClaudeSessionFactorySkill(session) {
  const jsonlPath = claudeSessionJsonlPath(session);
  if (!jsonlPath) return false;
  try {
    const raw = await readFile(jsonlPath, "utf8");
    return detectFactorySkillInSessionJsonl(raw);
  } catch {
    return false;
  }
}

async function resolveClaudeSessionModel(agent, claudeSessions) {
  const target = findClaudeSessionForAgent(agent, claudeSessions);
  if (!target) return null;
  return readClaudeSessionModel(target);
}

async function resolveAgentFactorySkill(agent, { claudeSessions, openCodeSessions }) {
  if ((agent.agent ?? null) === "claude") {
    const target = findClaudeSessionForAgent(agent, claudeSessions);
    return target ? readClaudeSessionFactorySkill(target) : false;
  }
  if ((agent.agent ?? null) === "opencode") {
    const target = findOpenCodeSessionForAgent(agent, openCodeSessions);
    return Boolean(target?.factorySkillUsed);
  }
  return false;
}

async function readAgentBuffer({ exec, env, paneId }) {
  const res = await exec(
    "herdr",
    ["agent", "read", paneId, "--source", "visible", "--lines", "120"],
    { env: { ...env, MSYS_NO_PATHCONV: "1" } }
  );
  return res.exitCode === 0 ? String(res.stdout ?? "") : "";
}

async function resolveAgentSignals({
  agent,
  overrides,
  claudeSessions,
  cache,
  exec,
  env,
  detectModels,
  now,
}) {
  const override = overrides[agent.pane_id];
  const overrideModel = typeof override === "string" && override.trim() ? override.trim() : null;
  if (!detectModels) {
    return {
      model: overrideModel,
      modelSource: overrideModel ? "override" : null,
      providerPause: null,
    };
  }

  const nowMs = now().getTime();
  const cached = cache.get(agent.pane_id);
  if (cached && nowMs - cached.at < MODEL_CACHE_TTL_MS) {
    return cached.value;
  }

  try {
    const text = await readAgentBuffer({ exec, env, paneId: agent.pane_id });
    const detected = detectModelFromText(text, agent.agent ?? null);
    const providerPause = agent.agent_status === "working" ? detectProviderPause(text) : null;
    const sessionModel =
      !overrideModel && !detected && !providerPause?.model
        ? await resolveClaudeSessionModel(agent, claudeSessions)
        : null;
    const model = overrideModel || detected || providerPause?.model || sessionModel || null;
    const modelSource = overrideModel
      ? "override"
      : detected || providerPause?.model
        ? "buffer"
        : sessionModel
          ? "session"
          : null;
    const value = {
      model,
      modelSource,
      providerPause,
    };
    cache.set(agent.pane_id, { at: nowMs, value });
    return value;
  } catch {
    const sessionModel = !overrideModel ? await resolveClaudeSessionModel(agent, claudeSessions) : null;
    const value = {
      model: overrideModel || sessionModel || null,
      modelSource: overrideModel ? "override" : sessionModel ? "session" : null,
      providerPause: null,
    };
    cache.set(agent.pane_id, { at: nowMs, value });
    return value;
  }
}

function extractGithubRepoFromUrl(url) {
  const match = String(url ?? "").match(/github\.com[:/]([^/\s]+\/[^/\s#?]+?)(?:\.git)?(?:[/?#].*)?$/i);
  return match ? match[1] : null;
}

async function resolveProjectGithubRepo({ project, runs, agents, exec, env }) {
  const projectRuns = runs.filter((r) => r.project === project.identifier);
  for (const r of projectRuns) {
    if (r.repo && /^[^/\s]+\/[^/\s]+$/.test(r.repo)) return r.repo;
    const fromSpec = extractGithubRepoFromUrl(r.spec?.url);
    if (fromSpec) return fromSpec;
    for (const t of r.tasks || []) {
      const fromTask = extractGithubRepoFromUrl(t.url);
      if (fromTask) return fromTask;
    }
  }
  const walkWps = (nodes) => {
    for (const wp of nodes || []) {
      const fromWp = extractGithubRepoFromUrl(wp.ghIssue?.url);
      if (fromWp) return fromWp;
      const child = walkWps(wp.children);
      if (child) return child;
    }
    return null;
  };
  const fromWp = walkWps(project.workPackages);
  if (fromWp) return fromWp;

  const projectIdLower = String(project.identifier || "").toLowerCase();
  const projectNameLower = String(project.name || "").toLowerCase();
  const cwds = [...new Set(
    [
      ...projectRuns.map((r) => r.cwd),
      ...agents
        .filter((a) => {
          const ws = String(a.workspaceLabel || "").toLowerCase();
          const cwd = String(a.cwd || "").toLowerCase();
          return (
            (projectIdLower && (ws === projectIdLower || cwd.includes(projectIdLower))) ||
            (projectNameLower && (ws === projectNameLower || cwd.includes(projectNameLower)))
          );
        })
        .map((a) => a.cwd),
    ].filter(Boolean)
  )];
  for (const cwd of cwds) {
    try {
      const res = await exec("git", ["remote", "get-url", "origin"], { cwd, env });
      if (res.exitCode === 0) {
        const slug = extractGithubRepoFromUrl(res.stdout.trim());
        if (slug) return slug;
      }
    } catch {
      // Ignore unreachable cwd.
    }
  }
  return null;
}

async function readGithubRepoSnapshot({ repo, issueNumbers = [], exec, env, cache }) {
  if (!repo || !repo.includes("/")) return { stats: null, openIssues: [], closedLoopSpecs: [], issuesByNumber: new Map() };
  const uniqueExtras = [...new Set(
    (issueNumbers || [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0)
  )].sort((a, b) => a - b);
  const cacheKey = `${repo}|${uniqueExtras.join(",")}`;
  const nowMs = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && nowMs - cached.at < GITHUB_CACHE_TTL_MS) {
    return cached.value;
  }

  const [owner, name] = repo.split("/", 2);
  const issueBaseFields =
    "number title state url body labels(first: 20) { nodes { name } } parent { number title state url } blockedBy(first: 20) { nodes { number state } }";
  const subIssueFields =
    "number title state url labels(first: 20) { nodes { name } } parent { number title state url }";
  const issueFields = issueBaseFields;
  const loopSpecFields = `${issueBaseFields} subIssues(first: 20) { nodes { ${subIssueFields} } }`;
  const openSpecFields = `${issueBaseFields} subIssues(first: 30) { nodes { ${subIssueFields} } }`;
  const extraAliases = uniqueExtras
    .slice(0, 60)
    .map((num) => `i${num}: issue(number: ${num}) { ${issueFields} }`)
    .join(" ");
  const query = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { nameWithOwner url openIssues: issues(states: OPEN, first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { ${issueFields} } } openSpecs: issues(states: OPEN, labels: ["spec"], first: 10, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${openSpecFields} } } openLoopSpecs: issues(states: OPEN, labels: ["loop-spec"], first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${loopSpecFields} } } closedIssues: issues(states: CLOSED) { totalCount } closedLoopSpecs: issues(states: CLOSED, labels: ["loop-spec"], first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { ${loopSpecFields} } } openPrs: pullRequests(states: OPEN) { totalCount } mergedPrs: pullRequests(states: MERGED) { totalCount } ${extraAliases} } }`;

  const normalizeIssueNode = (node, parentFallback = null) => {
    if (!node || node.number == null) return null;
    const labels = (node.labels?.nodes || []).map((l) => l?.name).filter(Boolean);
    const openBlockers = (node.blockedBy?.nodes || [])
      .filter((b) => String(b?.state || "").toUpperCase() !== "CLOSED")
      .map((b) => Number(b.number));
    const parentSource = node.parent?.number != null ? node.parent : parentFallback;
    const parent = parentSource && parentSource.number != null
      ? {
          number: Number(parentSource.number),
          title: parentSource.title || "",
          state: String(parentSource.state || "OPEN").toLowerCase(),
          url: parentSource.url || null,
        }
      : null;
    const rawState = String(node.state || "OPEN").toLowerCase();
    const { state: ghState, readyForHuman } = resolveGithubState({
      state: rawState,
      labels,
      openBlockers,
    });
    const ghType = resolveGithubType({
      labels,
      body: node.body || "",
      title: node.title || "",
      isSubtask: Boolean(parent),
    });
    return {
      number: Number(node.number),
      title: node.title || "",
      url: node.url || `https://github.com/${repo}/issues/${node.number}`,
      rawState,
      state: ghState,
      readyForHuman,
      type: ghType,
      labels,
      openBlockers,
      parent,
    };
  };

  let value = { stats: null, openIssues: [], closedLoopSpecs: [], hasOpenIssueNodes: false, issuesByNumber: new Map() };
  try {
    const res = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { env });
    if (res.exitCode === 0) {
      const parsed = parseLastJson(res.stdout);
      const repoData = parsed?.data?.repository;
      if (repoData) {
        const stats = {
          repo: repoData.nameWithOwner || repo,
          url: repoData.url || `https://github.com/${repo}`,
          openIssues: repoData.openIssues?.totalCount ?? 0,
          closedIssues: repoData.closedIssues?.totalCount ?? 0,
          openPrs: repoData.openPrs?.totalCount ?? 0,
          mergedPrs: repoData.mergedPrs?.totalCount ?? 0,
        };
        const issuesByNumber = new Map();
        const openIssues = [];
        const closedLoopSpecs = [];
        const hasOpenIssueNodes = Array.isArray(repoData.openIssues?.nodes);
        const addSubIssues = (nodes, parentNode) => {
          const parentFallback = parentNode
            ? {
                number: parentNode.number,
                title: parentNode.title,
                state: parentNode.rawState === "closed" ? "CLOSED" : "OPEN",
                url: parentNode.url,
              }
            : null;
          for (const node of nodes ?? []) {
            const item = normalizeIssueNode(node, parentFallback);
            if (item && !issuesByNumber.has(item.number)) {
              issuesByNumber.set(item.number, item);
            }
          }
        };
        for (const node of repoData.openIssues?.nodes ?? []) {
          const item = normalizeIssueNode(node);
          if (!item) continue;
          issuesByNumber.set(item.number, item);
          openIssues.push(item);
        }
        for (const node of repoData.openSpecs?.nodes ?? []) {
          const item = normalizeIssueNode(node);
          if (item && !issuesByNumber.has(item.number)) {
            issuesByNumber.set(item.number, item);
          }
          if (item) addSubIssues(node?.subIssues?.nodes, item);
        }
        for (const node of repoData.openLoopSpecs?.nodes ?? []) {
          const item = normalizeIssueNode(node);
          if (item && !issuesByNumber.has(item.number)) {
            issuesByNumber.set(item.number, item);
            openIssues.push(item);
          }
          if (item) addSubIssues(node?.subIssues?.nodes, item);
        }
        for (const node of repoData.closedLoopSpecs?.nodes ?? []) {
          const item = normalizeIssueNode(node);
          if (!item) continue;
          if (!issuesByNumber.has(item.number)) {
            issuesByNumber.set(item.number, item);
          }
          closedLoopSpecs.push(item);
          addSubIssues(node?.subIssues?.nodes, item);
        }
        for (const num of uniqueExtras) {
          const item = normalizeIssueNode(repoData[`i${num}`]);
          if (item) {
            issuesByNumber.set(item.number, item);
          }
        }
        value = { stats, openIssues, closedLoopSpecs, hasOpenIssueNodes, issuesByNumber };
      }
    }
  } catch {
    value = cached?.value ?? value;
  }
  cache.set(cacheKey, { at: nowMs, value });
  return value;
}

function normalizeOpStatusToCanonical(status) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!s) return "open";
  if (s === "archived") return "archived";
  if (s === "closed" || s === "done" || s === "rejected") return "closed";
  if (s === "blocked" || s === "on hold") return "blocked";
  if (s === "in-review" || s === "in review" || s === "in testing" || s === "tested") return "in-review";
  if (s === "in-progress" || s === "in progress" || s === "developed") return "in-progress";
  return "open";
}

function buildOpenProjectTasks({ openIssues, flatWorkPackages, opByGhNumber, wpByKey }) {
  const nodesByKey = new Map();
  const rootOrder = [];
  const seenOpKeys = new Set();

  for (const issue of openIssues) {
    const linkedWp = opByGhNumber.get(issue.number) || null;
    if (linkedWp?.key) seenOpKeys.add(linkedWp.key);
    const parentNumber = issue.parent?.number ?? null;
    const nodeKey = `gh:${issue.number}`;
    nodesByKey.set(nodeKey, {
      key: linkedWp?.key ?? null,
      ghIssue: { number: issue.number, url: issue.url },
      title: issue.title,
      subject: issue.title,
      type: issue.type,
      state: issue.state,
      readyForHuman: issue.readyForHuman,
      labels: issue.labels,
      openBlockers: issue.openBlockers,
      parentGhNumber: parentNumber,
      parentKey: linkedWp?.parentKey ?? null,
      url: linkedWp?.url ?? null,
      opStatus: linkedWp?.status ?? null,
      live: linkedWp?.live ?? null,
      unlinkedOp: false,
      children: [],
    });
    rootOrder.push(nodeKey);
  }

  const roots = [];
  for (const nodeKey of rootOrder) {
    const node = nodesByKey.get(nodeKey);
    const parentNodeKey = node.parentGhNumber != null ? `gh:${node.parentGhNumber}` : null;
    const parentNode = parentNodeKey && parentNodeKey !== nodeKey ? nodesByKey.get(parentNodeKey) : null;
    if (parentNode) {
      parentNode.children.push(node);
    } else {
      roots.push(node);
    }
  }

  // Include open OpenProject work packages that have no GitHub link (flagged as unlinked).
  const unlinkedOpenWps = [];
  for (const wp of flatWorkPackages) {
    if (seenOpKeys.has(wp.key)) continue;
    if (wp.ghIssue?.number != null) continue;
    if (isClosedOpStatus(wp.status)) continue;
    unlinkedOpenWps.push(wp);
  }
  const nestedUnlinked = nestWorkPackages(unlinkedOpenWps);
  const mapUnlinked = (wp, isSubtask = false) => ({
    key: wp.key,
    ghIssue: null,
    title: stripGithubPrefix(wp.subject),
    subject: stripGithubPrefix(wp.subject),
    type: resolveGithubType({
      title: wp.subject,
      mode: wp.mode,
      type: wp.type,
      isSubtask: isSubtask || Boolean(wp.parentKey),
    }),
    state: normalizeOpStatusToCanonical(wp.status),
    readyForHuman: false,
    labels: [],
    openBlockers: [],
    parentGhNumber: null,
    parentKey: wp.parentKey ?? null,
    url: wp.url ?? null,
    opStatus: wp.status ?? null,
    live: wp.live ?? null,
    unlinkedOp: true,
    children: (wp.children || []).map((child) => mapUnlinked(child, true)),
  });
  for (const wp of nestedUnlinked) {
    const parentWp = wp.parentKey ? wpByKey.get(wp.parentKey) : null;
    const parentGhNum = parentWp?.ghIssue?.number ?? null;
    const mapped = mapUnlinked(wp, Boolean(parentGhNum != null));
    const parentNode = parentGhNum != null ? nodesByKey.get(`gh:${parentGhNum}`) : null;
    if (parentNode) {
      parentNode.children.push(mapped);
    } else {
      roots.push(mapped);
    }
  }

  return roots;
}

export const REVIEW_SUB_STAGES = Object.freeze([
  { id: "code-review", label: "code-review" },
  { id: "improve-codebase-architecture", label: "improve-codebase-architecture" },
  { id: "security", label: "security" },
]);

export const PIPELINE_STAGES = Object.freeze([
  { id: "explore", label: "explore" },
  { id: "grilling", label: "grilling" },
  { id: "spec", label: "spec" },
  { id: "to-tickets", label: "to-tickets" },
  { id: "implement", label: "implement" },
  { id: "verify", label: "verify" },
  { id: "review", label: "review", subStages: REVIEW_SUB_STAGES },
  { id: "docs", label: "docs" },
  { id: "finalize", label: "finalize + graphify . update" },
  { id: "done", label: "done" },
]);

function classifyChildKind(child = {}) {
  const labels = new Set(
    (Array.isArray(child.labels) ? child.labels : [])
      .map((l) => String(typeof l === "string" ? l : l?.name ?? "").trim().toLowerCase())
      .filter(Boolean)
  );
  const type = String(child.ghType ?? child.type ?? "").trim().toLowerCase();
  if (labels.has("loop-spec") || type === "loop-spec") return "loop-spec";
  if (labels.has("factory:security") || labels.has("security") || type === "security") return "security";
  if (
    labels.has("factory:architecture") ||
    labels.has("architecture") ||
    labels.has("improve-codebase-architecture") ||
    type === "architecture"
  ) {
    return "architecture";
  }
  if (labels.has("factory:review") || labels.has("review") || type === "review") return "review";
  return "task";
}

export function resolveSpecPipeline({ spec, project = null, children = [], run = null } = {}) {
  const normalizedChildren = (children || []).map((child) => ({
    ...child,
    kind: child.kind || classifyChildKind(child),
    isOpen: Boolean(child.isOpen),
    inProgress: Boolean(child.inProgress),
    readyForHuman: Boolean(child.readyForHuman),
  }));

  const implTasks = normalizedChildren.filter((c) => c.kind === "task");
  const openImplTasks = implTasks.filter((c) => c.isOpen);
  const closedImplTasks = implTasks.filter((c) => !c.isOpen);

  const reviewFindings = normalizedChildren.filter((c) => c.kind === "review");
  const openReviewFindings = reviewFindings.filter((c) => c.isOpen);
  const closedReviewFindings = reviewFindings.filter((c) => !c.isOpen);

  const archFindings = normalizedChildren.filter((c) => c.kind === "architecture");
  const openArchFindings = archFindings.filter((c) => c.isOpen);
  const closedArchFindings = archFindings.filter((c) => !c.isOpen);

  const loopSpecs = normalizedChildren.filter((c) => c.kind === "loop-spec");
  const openLoopSpecs = loopSpecs.filter((c) => c.isOpen);
  const closedLoopSpecs = loopSpecs.filter((c) => !c.isOpen);

  const secFindings = normalizedChildren.filter((c) => c.kind === "security");
  const openSecFindings = secFindings.filter((c) => c.isOpen);
  const closedSecFindings = secFindings.filter((c) => !c.isOpen);

  const openAllFindings = [...openReviewFindings, ...openArchFindings, ...openLoopSpecs, ...openSecFindings];
  const closedAllFindings = [...closedReviewFindings, ...closedArchFindings, ...closedLoopSpecs, ...closedSecFindings];

  const specLabels = new Set(
    (Array.isArray(spec?.labels) ? spec.labels : [])
      .map((l) => String(l ?? "").trim().toLowerCase())
      .filter(Boolean)
  );
  const labelStage = specLabels.has("finalize")
    ? "finalize"
    : specLabels.has("docs")
      ? "docs"
      : specLabels.has("review")
        ? "review"
        : specLabels.has("verify")
          ? "verify"
          : specLabels.has("implement")
            ? "implement"
            : specLabels.has("to-tickets") || specLabels.has("decompose")
              ? "to-tickets"
              : specLabels.has("spec-ready")
                ? "spec"
                : specLabels.has("grilling")
                  ? "grilling"
                  : specLabels.has("explore")
                    ? "explore"
                    : null;
  const isLoopSpec = Boolean(spec?.isLoopSpec) || specLabels.has("loop-spec");
  const loopParentNumber = spec?.loopParentNumber ?? null;
  const loopDepth = Number.isInteger(spec?.loopDepth) ? spec.loopDepth : isLoopSpec ? 1 : 0;
  const hasApprovedLabel = specLabels.has("approved");
  const hasStartedWork =
    closedImplTasks.length > 0 ||
    implTasks.some((t) => t.inProgress) ||
    reviewFindings.length > 0 ||
    archFindings.length > 0 ||
    loopSpecs.length > 0 ||
    secFindings.length > 0;
  const specClosed = Boolean(spec?.closed);
  const runStage = run?.stage || null;
  const runState = run?.state || null;

  let currentStage = "to-tickets";
  let reason = "";

  if (specClosed || (runStage === "done" && runState === "done")) {
    currentStage = "done";
    reason = "Spec closed";
  } else if (
    (runStage === "finalize" || labelStage === "finalize") &&
    openImplTasks.length === 0 &&
    openAllFindings.length === 0
  ) {
    currentStage = "finalize";
    reason = run?.detail || "Finalizing spec & updating graphify";
  } else if (
    (runStage === "docs" || labelStage === "docs") &&
    openImplTasks.length === 0 &&
    openAllFindings.length === 0
  ) {
    currentStage = "docs";
    reason = run?.detail || "Updating docs";
  } else if (normalizedChildren.length === 0) {
    const normalizedRunStage = runStage === "decompose" ? "to-tickets" : runStage;
    const preChildStage =
      labelStage === "explore" ||
      labelStage === "grilling" ||
      labelStage === "spec" ||
      labelStage === "to-tickets"
        ? labelStage
        : normalizedRunStage === "explore" ||
            normalizedRunStage === "grilling" ||
            normalizedRunStage === "spec" ||
            normalizedRunStage === "to-tickets"
          ? normalizedRunStage
          : null;
    if (preChildStage) {
      currentStage = preChildStage;
      reason = run?.detail || `In ${preChildStage} stage`;
    } else if (labelStage === "verify" || labelStage === "review") {
      currentStage = labelStage;
      reason = run?.detail || `In ${labelStage} stage`;
    } else {
      currentStage = "to-tickets";
      reason = run?.detail || "Spec created; tickets not created yet";
    }
  } else if (openImplTasks.length > 0) {
    currentStage = "implement";
    reason =
      !hasApprovedLabel && !hasStartedWork
        ? `Awaiting approval (${openImplTasks.length} ticket(s))`
        : `${closedImplTasks.length}/${implTasks.length} ticket(s) done`;
  } else if (openReviewFindings.length > 0) {
    currentStage = "review";
    reason = `${openReviewFindings.length} open code-review finding(s)`;
  } else if (openLoopSpecs.length > 0) {
    currentStage = "review";
    reason = `${openLoopSpecs.length} open architecture loop-spec(s)`;
  } else if (openArchFindings.length > 0) {
    currentStage = "review";
    reason = `${openArchFindings.length} open architecture finding(s)`;
  } else if (openSecFindings.length > 0) {
    currentStage = "review";
    reason = `${openSecFindings.length} open security finding(s)`;
  } else if (runStage === "verify" || labelStage === "verify") {
    currentStage = "verify";
    reason = run?.detail || "Verifying implementation";
  } else if (
    labelStage === "review" ||
    runStage === "review" ||
    runStage === "code-review" ||
    runStage === "architecture" ||
    runStage === "improve-codebase-architecture" ||
    runStage === "loop-spec" ||
    runStage === "security" ||
    runStage === "quality"
  ) {
    currentStage = "review";
    reason = run?.detail || `In review (${runStage || labelStage})`;
  } else if (secFindings.length > 0) {
    currentStage = "docs";
    reason = "All tickets & review findings closed — next: docs & finalize";
  } else if (loopSpecs.length > 0) {
    currentStage = "review";
    reason = "Architecture loop-spec(s) closed — next: security audit";
  } else if (archFindings.length > 0) {
    currentStage = "review";
    reason = "Architecture findings closed — next: security audit";
  } else if (reviewFindings.length > 0) {
    currentStage = "review";
    reason = "Code-review findings closed — next: improve-codebase-architecture & security";
  } else {
    currentStage = "verify";
    reason = `All ${implTasks.length} ticket(s) closed — awaiting verify & review`;
  }

  const currentStageIndex = PIPELINE_STAGES.findIndex((s) => s.id === currentStage);
  const activeStageOpenItems =
    currentStage === "implement"
      ? openImplTasks
      : currentStage === "review"
        ? openAllFindings
        : [];
  const blocked =
    currentStage !== "done" &&
    (Boolean(spec?.readyForHuman) ||
      activeStageOpenItems.some((item) => item.readyForHuman) ||
      runState === "failed");

  const metaForStage = (id) => {
    if (id === "implement" && implTasks.length > 0) return `${closedImplTasks.length}/${implTasks.length}`;
    if (id === "review") {
      if (openAllFindings.length > 0) {
        const parts = [];
        if (openReviewFindings.length > 0) parts.push(`code-review: ${openReviewFindings.length}`);
        if (openLoopSpecs.length > 0) parts.push(`loop-spec: ${openLoopSpecs.length}`);
        if (openArchFindings.length > 0) parts.push(`arch: ${openArchFindings.length}`);
        if (openSecFindings.length > 0) parts.push(`sec: ${openSecFindings.length}`);
        return `${parts.join(", ")} open`;
      }
      if (closedAllFindings.length > 0) return `${closedAllFindings.length} fixed`;
    }
    return null;
  };

  const reviewStageIndex = PIPELINE_STAGES.findIndex((s) => s.id === "review");
  let activeReviewSubId = null;
  if (currentStage === "review") {
    if (openReviewFindings.length > 0 || runStage === "code-review") {
      activeReviewSubId = "code-review";
    } else if (
      openLoopSpecs.length > 0 ||
      openArchFindings.length > 0 ||
      runStage === "architecture" ||
      runStage === "improve-codebase-architecture" ||
      runStage === "loop-spec"
    ) {
      activeReviewSubId = "improve-codebase-architecture";
    } else if (openSecFindings.length > 0 || runStage === "security") {
      activeReviewSubId = "security";
    } else if (loopSpecs.length > 0 || archFindings.length > 0) {
      activeReviewSubId = "security";
    } else if (reviewFindings.length > 0) {
      activeReviewSubId = "improve-codebase-architecture";
    } else {
      activeReviewSubId = "code-review";
    }
  }
  const activeReviewSubIdx = activeReviewSubId
    ? REVIEW_SUB_STAGES.findIndex((s) => s.id === activeReviewSubId)
    : -1;

  const metaForReviewSub = (id) => {
    if (id === "code-review") {
      if (openReviewFindings.length > 0) return `${openReviewFindings.length} open`;
      if (closedReviewFindings.length > 0) return `${closedReviewFindings.length} fixed`;
      return null;
    }
    if (id === "improve-codebase-architecture") {
      if (openLoopSpecs.length > 0) return `loop: ${openLoopSpecs.length} open`;
      if (openArchFindings.length > 0) return `${openArchFindings.length} open`;
      if (closedLoopSpecs.length > 0 && closedArchFindings.length > 0) {
        return `${closedLoopSpecs.length} looped, ${closedArchFindings.length} fixed`;
      }
      if (closedLoopSpecs.length > 0) return `${closedLoopSpecs.length} looped`;
      if (closedArchFindings.length > 0) return `${closedArchFindings.length} fixed`;
      return null;
    }
    if (id === "security") {
      if (openSecFindings.length > 0) return `${openSecFindings.length} open`;
      if (closedSecFindings.length > 0) return `${closedSecFindings.length} fixed`;
      return null;
    }
    return null;
  };

  const reviewSubStages = REVIEW_SUB_STAGES.map((sub, idx) => {
    let status = "pending";
    if (currentStage === "done" || currentStageIndex > reviewStageIndex) {
      status = "done";
    } else if (currentStage === "review") {
      if (idx < activeReviewSubIdx) status = "done";
      else if (idx === activeReviewSubIdx) status = blocked ? "blocked" : "current";
    }
    return {
      id: sub.id,
      label: sub.label,
      status,
      meta: metaForReviewSub(sub.id),
    };
  });

  const stages = PIPELINE_STAGES.map((stage, idx) => {
    let status = "pending";
    if (currentStage === "done" || idx < currentStageIndex) status = "done";
    else if (idx === currentStageIndex) status = blocked ? "blocked" : "current";
    const entry = {
      id: stage.id,
      label: stage.label,
      status,
      meta: metaForStage(stage.id),
    };
    if (stage.id === "review") entry.subStages = reviewSubStages;
    return entry;
  });

  const activeFindings = (currentStage === "review" ? openAllFindings : []).map((f) => ({
    number: f.number ?? null,
    title: f.title ?? "",
    url: f.url ?? null,
    opKey: f.opKey ?? null,
    opUrl: f.opUrl ?? null,
    kind: f.kind,
    readyForHuman: Boolean(f.readyForHuman),
  }));

  const pastReview = currentStage === "docs" || currentStage === "finalize" || currentStage === "done";
  const loopStatus =
    openLoopSpecs.length > 0 || runStage === "loop-spec"
      ? "active"
      : pastReview
        ? closedLoopSpecs.length > 0
          ? "done"
          : "skipped"
        : closedLoopSpecs.length > 0
          ? "done"
          : "pending";
  const forwardStatus = pastReview ? "taken" : loopStatus === "active" ? "paused" : "pending";
  const branchDirection =
    loopStatus === "active" ? "loop" : forwardStatus === "taken" ? "straight" : "pending";

  return {
    project: project
      ? {
          id: project.id ?? null,
          identifier: project.identifier ?? null,
          name: project.name ?? project.identifier ?? null,
          url: project.url ?? null,
        }
      : null,
    spec: {
      number: spec?.number ?? null,
      title: stripGithubPrefix(spec?.title ?? ""),
      url: spec?.url ?? null,
      opKey: spec?.opKey ?? null,
      opUrl: spec?.opUrl ?? null,
      ghType: spec?.ghType ?? "feat",
      ghState: spec?.ghState ?? (specClosed ? "closed" : "open"),
      readyForHuman: Boolean(spec?.readyForHuman),
      isLoopSpec,
      loopParentNumber,
      loopDepth,
    },
    currentStage,
    reason,
    blocked,
    runId: run?.runId ?? null,
    runState,
    branch: {
      direction: branchDirection,
      loopStatus,
      forwardStatus,
      activeLoopSpecs: openLoopSpecs.map((ls) => ({
        number: ls.number ?? null,
        title: ls.title ?? "",
        url: ls.url ?? null,
      })),
      closedLoopCount: closedLoopSpecs.length,
    },
    counts: {
      implTotal: implTasks.length,
      implClosed: closedImplTasks.length,
      reviewOpen: openReviewFindings.length,
      reviewClosed: closedReviewFindings.length,
      loopSpecOpen: openLoopSpecs.length,
      loopSpecClosed: closedLoopSpecs.length,
      architectureOpen: openArchFindings.length,
      architectureClosed: closedArchFindings.length,
      securityOpen: openSecFindings.length,
      securityClosed: closedSecFindings.length,
    },
    activeFindings,
    children: normalizedChildren.map((child) => ({
      number: child.number ?? null,
      title: child.title ?? "",
      url: child.url ?? null,
      opKey: child.opKey ?? null,
      opUrl: child.opUrl ?? null,
      kind: child.kind,
      isOpen: Boolean(child.isOpen),
      inProgress: Boolean(child.inProgress),
      readyForHuman: Boolean(child.readyForHuman),
      ghType: child.ghType ?? null,
      labels: Array.isArray(child.labels) ? child.labels : [],
    })),
    stages,
  };
}

function collectProjectSpecPipelines({
  project,
  ghSnapshot,
  enrichedFlatWps,
  enrichedOpByGhNumber,
  projectRuns,
  opUrlForKey,
}) {
  const issuesByNumber = ghSnapshot?.issuesByNumber ?? new Map();
  const openIssues = ghSnapshot?.openIssues ?? [];
  const runBySpecNumber = new Map();
  const runByOpKey = new Map();
  for (const run of projectRuns || []) {
    if (run.spec?.number != null && !runBySpecNumber.has(Number(run.spec.number))) {
      runBySpecNumber.set(Number(run.spec.number), run);
    }
    if (run.opKey && !runByOpKey.has(run.opKey)) {
      runByOpKey.set(run.opKey, run);
    }
  }

  const childrenByParentGh = new Map();
  for (const issue of issuesByNumber.values()) {
    const parentNum = issue.parent?.number;
    if (parentNum == null) continue;
    const list = childrenByParentGh.get(parentNum) ?? [];
    list.push(issue);
    childrenByParentGh.set(parentNum, list);
  }

  const childrenByParentOp = new Map();
  for (const wp of enrichedFlatWps || []) {
    if (!wp.parentKey) continue;
    const list = childrenByParentOp.get(wp.parentKey) ?? [];
    list.push(wp);
    childrenByParentOp.set(wp.parentKey, list);
  }

  const collectChildrenForSpec = (specNumber, specOpKey) => {
    const map = new Map();
    const upsert = (key, data) => {
      const prev = map.get(key);
      if (!prev) {
        map.set(key, data);
        return;
      }
      map.set(key, {
        ...prev,
        ...data,
        number: data.number ?? prev.number,
        title: data.title || prev.title,
        url: data.url || prev.url,
        opKey: data.opKey || prev.opKey,
        opUrl: data.opUrl || prev.opUrl,
        labels: data.labels?.length ? data.labels : prev.labels,
        ghType: data.ghType || prev.ghType,
        isOpen: data.ghKnown ? data.isOpen : prev.ghKnown ? prev.isOpen : data.isOpen,
        ghKnown: Boolean(data.ghKnown || prev.ghKnown),
        inProgress: Boolean(data.inProgress || prev.inProgress),
        readyForHuman: Boolean(data.readyForHuman || prev.readyForHuman),
      });
    };

    if (specNumber != null) {
      for (const issue of childrenByParentGh.get(Number(specNumber)) ?? []) {
        const linkedWp = enrichedOpByGhNumber.get(issue.number) || null;
        upsert(`gh:${issue.number}`, {
          number: issue.number,
          title: issue.title,
          url: issue.url,
          opKey: linkedWp?.key ?? null,
          opUrl: linkedWp?.url ?? null,
          labels: issue.labels ?? [],
          ghType: issue.type,
          isOpen: issue.rawState !== "closed",
          ghKnown: true,
          inProgress: issue.state === "in-progress" || linkedWp?.live?.state === "running",
          readyForHuman: Boolean(issue.readyForHuman),
        });
      }
    }

    if (specOpKey) {
      for (const wp of childrenByParentOp.get(specOpKey) ?? []) {
        const ghNum = wp.ghIssue?.number != null ? Number(wp.ghIssue.number) : null;
        const ghNode = ghNum != null ? issuesByNumber.get(ghNum) : null;
        const key = ghNum != null ? `gh:${ghNum}` : `op:${wp.key}`;
        upsert(key, {
          number: ghNum,
          title: stripGithubPrefix(ghNode?.title || wp.subject),
          url: ghNode?.url ?? wp.ghIssue?.url ?? null,
          opKey: wp.key,
          opUrl: wp.url ?? opUrlForKey(wp.key),
          labels: ghNode?.labels ?? [],
          ghType: ghNode?.type ?? wp.ghType,
          isOpen: ghNode ? ghNode.rawState !== "closed" : !isClosedOpStatus(wp.status),
          ghKnown: Boolean(ghNode),
          inProgress:
            ghNode?.state === "in-progress" ||
            wp.ghState === "in-progress" ||
            wp.live?.state === "running",
          readyForHuman: Boolean(ghNode?.readyForHuman || wp.readyForHuman),
        });
      }
    }

    for (const run of projectRuns || []) {
      const matches =
        (specNumber != null && run.spec?.number === Number(specNumber)) ||
        (specOpKey && run.opKey === specOpKey);
      if (!matches) continue;
      for (const task of run.tasks || []) {
        const ghNum = task.issueNumber != null ? Number(task.issueNumber) : null;
        const ghNode = ghNum != null ? issuesByNumber.get(ghNum) : null;
        const key = ghNum != null ? `gh:${ghNum}` : task.opKey ? `op:${task.opKey}` : `task:${task.key}`;
        upsert(key, {
          number: ghNum,
          title: ghNode?.title || task.title,
          url: ghNode?.url ?? task.url ?? null,
          opKey: task.opKey ?? null,
          opUrl: task.opKey ? opUrlForKey(task.opKey) : null,
          labels: ghNode?.labels ?? [],
          ghType: ghNode?.type ?? task.ghType ?? null,
          isOpen: ghNode ? ghNode.rawState !== "closed" : task.state !== "done",
          ghKnown: Boolean(ghNode),
          inProgress: ghNode?.state === "in-progress" || task.state === "running",
          readyForHuman: Boolean(ghNode?.readyForHuman),
        });
      }
    }

    return [...map.values()];
  };

  const results = [];
  const seenGh = new Set();
  const seenOp = new Set();

  for (const issue of openIssues) {
    const normalizedLabels = (issue.labels || []).map((l) => String(l).trim().toLowerCase());
    const hasLoopSpecLabel = normalizedLabels.includes("loop-spec");
    if (issue.parent && !hasLoopSpecLabel) continue;
    const linkedWp = enrichedOpByGhNumber.get(issue.number) || null;
    const opKey = linkedWp?.key ?? null;
    const hasSpecLabel = normalizedLabels.includes("spec") || hasLoopSpecLabel;
    const hasChildren =
      (childrenByParentGh.get(issue.number)?.length ?? 0) > 0 ||
      (opKey ? (childrenByParentOp.get(opKey)?.length ?? 0) > 0 : false);
    const matchingRun =
      runBySpecNumber.get(issue.number) || (opKey ? runByOpKey.get(opKey) : null) || null;
    if (!hasSpecLabel && !hasChildren && !matchingRun) continue;

    seenGh.add(issue.number);
    if (opKey) seenOp.add(opKey);
    const children = collectChildrenForSpec(issue.number, opKey);
    results.push(
      resolveSpecPipeline({
        project,
        spec: {
          number: issue.number,
          title: issue.title,
          url: issue.url,
          opKey,
          opUrl: linkedWp?.url ?? (opKey ? opUrlForKey(opKey) : null),
          labels: issue.labels ?? [],
          ghType: issue.type,
          ghState: issue.state,
          readyForHuman: issue.readyForHuman,
          closed: false,
          isLoopSpec: hasLoopSpecLabel,
          loopParentNumber: issue.parent?.number ?? null,
        },
        children,
        run: matchingRun,
      })
    );
  }

  for (const issue of ghSnapshot?.closedLoopSpecs ?? []) {
    if (issue?.number == null || seenGh.has(issue.number)) continue;
    const normalizedLabels = (issue.labels || []).map((l) => String(l).trim().toLowerCase());
    if (!normalizedLabels.includes("loop-spec")) continue;
    const linkedWp = enrichedOpByGhNumber.get(issue.number) || null;
    const opKey = linkedWp?.key ?? null;
    const matchingRun =
      runBySpecNumber.get(issue.number) || (opKey ? runByOpKey.get(opKey) : null) || null;
    seenGh.add(issue.number);
    if (opKey) seenOp.add(opKey);
    const children = collectChildrenForSpec(issue.number, opKey);
    results.push(
      resolveSpecPipeline({
        project,
        spec: {
          number: issue.number,
          title: issue.title,
          url: issue.url,
          opKey,
          opUrl: linkedWp?.url ?? (opKey ? opUrlForKey(opKey) : null),
          labels: issue.labels ?? [],
          ghType: issue.type,
          ghState: issue.state || "closed",
          readyForHuman: false,
          closed: true,
          isLoopSpec: true,
          loopParentNumber: issue.parent?.number ?? null,
        },
        children,
        run: matchingRun,
      })
    );
  }

  for (const wp of enrichedFlatWps || []) {
    if (wp.parentKey || isClosedOpStatus(wp.status)) continue;
    if (seenOp.has(wp.key)) continue;
    const ghNum = wp.ghIssue?.number != null ? Number(wp.ghIssue.number) : null;
    if (ghNum != null && seenGh.has(ghNum)) continue;
    const ghNode = ghNum != null ? issuesByNumber.get(ghNum) : null;
    if (ghNode && ghNode.rawState === "closed") continue;
    const hasChildren = (childrenByParentOp.get(wp.key)?.length ?? 0) > 0;
    const matchingRun =
      (ghNum != null ? runBySpecNumber.get(ghNum) : null) || runByOpKey.get(wp.key) || null;
    if (!hasChildren && !matchingRun) continue;

    seenOp.add(wp.key);
    if (ghNum != null) seenGh.add(ghNum);
    const children = collectChildrenForSpec(ghNum, wp.key);
    results.push(
      resolveSpecPipeline({
        project,
        spec: {
          number: ghNum,
          title: stripGithubPrefix(ghNode?.title || wp.subject),
          url: ghNode?.url ?? wp.ghIssue?.url ?? null,
          opKey: wp.key,
          opUrl: wp.url ?? opUrlForKey(wp.key),
          labels: ghNode?.labels ?? [],
          ghType: ghNode?.type ?? wp.ghType,
          ghState: ghNode?.state ?? wp.ghState,
          readyForHuman: Boolean(ghNode?.readyForHuman || wp.readyForHuman),
          closed: false,
        },
        children,
        run: matchingRun,
      })
    );
  }

  return results;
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
  githubCache = new Map(),
  events = null,
} = {}) {
  const resolvedStateDir = stateDir || resolveStateDir(env);
  const warnings = [];
  const journalEvents = events || (await readRunEvents({ dir: resolvedStateDir, env }));
  const runs = reduceRuns(journalEvents);
  const assignments = collectAssignments(journalEvents);

  let herdr = { agents: [], workspaces: [] };
  let herdrAvailable = false;
  try {
    herdr = await readHerdrSnapshot({ exec, env });
    herdrAvailable = true;
  } catch (err) {
    warnings.push(`Herdr: ${err.message}`);
  }

  const workspaceLabels = new Map(
    (herdr.workspaces ?? []).map((workspace) => [
      workspace.workspace_id,
      workspace.label ?? workspace.workspace_id,
    ])
  );
  const tabLabels = new Map(
    (herdr.tabs ?? []).map((tab) => {
      const label = typeof tab.label === "string" && tab.label.trim() ? tab.label.trim() : null;
      return [tab.tab_id, label];
    })
  );
  const overrides = await readModelOverrides(resolvedStateDir);
  const openCodeCwdKeys = new Set(
    (herdr.agents ?? [])
      .filter((agent) => (agent.agent ?? null) === "opencode" && agent.cwd)
      .map((agent) => normalizeFsPath(agent.cwd))
  );
  const [claudeSessions, openCodeSessions] = await Promise.all([
    listClaudeSessions(env),
    listOpenCodeSessions(env, openCodeCwdKeys),
  ]);
  const agents = await Promise.all(
    (herdr.agents ?? []).map(async (agent) => {
      const assignment = assignments.get(agent.pane_id) || null;
      const [signals, factorySkillUsed] = await Promise.all([
        resolveAgentSignals({
          agent,
          overrides,
          claudeSessions,
          cache: modelCache,
          exec,
          env,
          detectModels,
          now,
        }),
        resolveAgentFactorySkill(agent, { claudeSessions, openCodeSessions }),
      ]);
      return {
        paneId: agent.pane_id,
        tabId: agent.tab_id ?? null,
        tabLabel: (agent.tab_id && tabLabels.get(agent.tab_id)) ?? null,
        harness: agent.agent ?? null,
        status: agent.agent_status ?? "unknown",
        workspaceId: agent.workspace_id ?? null,
        workspaceLabel: workspaceLabels.get(agent.workspace_id) ?? null,
        cwd: agent.cwd ?? null,
        title: agent.terminal_title_stripped ?? agent.terminal_title ?? null,
        focused: Boolean(agent.focused),
        role: "worker",
        factorySkillUsed,
        orchestratingRunId: null,
        model: signals.model,
        modelSource: signals.modelSource,
        providerPause: signals.providerPause,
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
      exec,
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
      providerPause: agent.providerPause || info.providerPause || null,
      tabId: agent.tabId || info.tabId || null,
      tabLabel: agent.tabLabel || info.tabLabel || null,
      workspaceId: agent.workspaceId || info.workspaceId || null,
      workspaceLabel: agent.workspaceLabel || info.workspaceLabel || null,
      title: agent.title || info.title || null,
    };
  };
  for (const run of runs) {
    run.orchestrator = enrichAgent(run.orchestrator);
    run.agent = enrichAgent(run.agent);
    run.tasks = run.tasks.map((task) => ({ ...task, agent: enrichAgent(task.agent) }));
  }
  const closedOpKeys = new Set();
  for (const project of openProject.projects ?? []) {
    for (const wp of project.workPackages ?? []) {
      if (isClosedOpStatus(wp.status)) {
        closedOpKeys.add(wp.key);
      }
    }
  }
  reconcileLiveStatuses(runs, agents, closedOpKeys, { herdrAvailable });
  for (const run of runs) {
    run.orchestrator = enrichAgent(run.orchestrator);
  }

  const orchestratorBySpec = new Map();
  const agentByPaneId = new Map(agents.map((agent) => [agent.paneId, agent]));
  const registerSpecOrchestrator = (specNumber, agent) => {
    const num = Number(specNumber);
    if (!Number.isInteger(num) || num <= 0 || !agent) return;
    if (!orchestratorBySpec.has(num)) orchestratorBySpec.set(num, agent);
  };
  for (const agent of agents) {
    const tabMatch = String(agent.tabLabel ?? "").match(/^orchestrator-spec-(\d+)\b/i);
    if (tabMatch) registerSpecOrchestrator(tabMatch[1], agent);
    if (agent.orchestratingRunId) {
      const run = runs.find((candidate) => candidate.runId === agent.orchestratingRunId);
      if (run?.spec?.number != null) registerSpecOrchestrator(run.spec.number, agent);
    }
  }
  for (const run of runs) {
    if (run.spec?.number == null) continue;
    if (TERMINAL_STATES.has(run.state) && run.state !== "waiting_human") continue;
    const paneId = run.orchestrator?.paneId;
    if (paneId && agentByPaneId.has(paneId)) {
      registerSpecOrchestrator(run.spec.number, agentByPaneId.get(paneId));
    }
  }
  for (const agent of orchestratorBySpec.values()) {
    agent.role = "orchestrator";
  }
  const attachOrchestrator = (entry) => {
    const num = entry?.spec?.number != null ? Number(entry.spec.number) : null;
    const agent = num != null ? orchestratorBySpec.get(num) || null : null;
    return {
      ...entry,
      orchestrator: agent
        ? {
            paneId: agent.paneId,
            tabId: agent.tabId ?? null,
            tabLabel: agent.tabLabel ?? null,
            workspaceId: agent.workspaceId ?? null,
            workspaceLabel: agent.workspaceLabel ?? null,
            cwd: agent.cwd ?? null,
            harness: agent.harness ?? null,
            model: agent.model ?? null,
            status: agent.status ?? null,
            role: agent.role ?? "orchestrator",
          }
        : null,
    };
  };

  const specByOpKey = new Map();
  const specByProject = new Map();
  for (const run of runs) {
    if (run.spec?.number != null) {
      if (run.opKey && !specByOpKey.has(run.opKey)) {
        specByOpKey.set(run.opKey, run.spec);
      }
      if (run.project && !specByProject.has(run.project)) {
        specByProject.set(run.project, { spec: run.spec, opKey: run.opKey || null });
      }
    }
  }
  for (const run of runs) {
    if (run.spec) continue;
    if (run.opKey && specByOpKey.has(run.opKey)) {
      run.spec = specByOpKey.get(run.opKey);
    } else if (!run.opKey && run.project && specByProject.has(run.project)) {
      const inferred = specByProject.get(run.project);
      run.spec = inferred.spec;
      if (inferred.opKey) run.opKey = inferred.opKey;
    }
  }

  const tasksByOpKey = new Map();
  const tasksByGhNumber = new Map();
  for (const run of runs) {
    for (const task of run.tasks) {
      if (task.opKey) {
        const prev = tasksByOpKey.get(task.opKey);
        if (!prev || String(task.updatedAt || "") > String(prev.task.updatedAt || "")) {
          tasksByOpKey.set(task.opKey, { run, task });
        }
      }
      if (task.issueNumber != null) {
        const num = Number(task.issueNumber);
        const prev = tasksByGhNumber.get(num);
        if (!prev || String(task.updatedAt || "") > String(prev.task.updatedAt || "")) {
          tasksByGhNumber.set(num, { run, task });
        }
      }
    }
  }

  const runsByOpKey = new Map();
  for (const run of runs) {
    if (run.opKey && !runsByOpKey.has(run.opKey)) runsByOpKey.set(run.opKey, run);
  }

  const opBaseUrl = openProject.baseUrl ?? String(env?.OPENPROJECT_BASE_URL ?? "").replace(/\/+$/, "");
  const opUrlForKey = (opKey) => {
    const match = String(opKey ?? "").match(/^(?:OP#)?(\d+)$/i);
    return match && opBaseUrl ? `${opBaseUrl}/work_packages/${match[1]}` : null;
  };
  const allGithubIssuesByNumber = new Map();

  const projects = await Promise.all(
    (openProject.projects ?? []).map(async (project) => {
      const flatWorkPackages = (project.workPackages ?? []).map((wp) => {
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
      });

      const wpByKey = new Map(flatWorkPackages.map((wp) => [wp.key, wp]));
      const opByGhNumber = new Map();
      for (const wp of flatWorkPackages) {
        if (wp.ghIssue?.number != null) {
          opByGhNumber.set(Number(wp.ghIssue.number), wp);
        }
      }

      const workPackages = nestWorkPackages(flatWorkPackages);
      const projectRuns = runs.filter((run) => run.project === project.identifier);
      const githubRepo = await resolveProjectGithubRepo({
        project: { ...project, workPackages },
        runs: projectRuns,
        agents,
        exec,
        env,
      });

      const referencedNumbers = [];
      for (const wp of flatWorkPackages) {
        if (wp.ghIssue?.number != null) referencedNumbers.push(wp.ghIssue.number);
      }
      for (const run of projectRuns) {
        if (run.spec?.number != null) referencedNumbers.push(run.spec.number);
        for (const t of run.tasks || []) {
          if (t.issueNumber != null) referencedNumbers.push(t.issueNumber);
        }
      }

      const ghSnapshot = githubRepo
        ? await readGithubRepoSnapshot({
            repo: githubRepo,
            issueNumbers: referencedNumbers,
            exec,
            env,
            cache: githubCache,
          })
        : { stats: null, openIssues: [], hasOpenIssueNodes: false, issuesByNumber: new Map() };

      const issuesByNumber = ghSnapshot.issuesByNumber;
      for (const [num, issue] of issuesByNumber.entries()) {
        allGithubIssuesByNumber.set(num, issue);
      }

      const enrichWpMeta = (wp) => {
        const ghNum = wp.ghIssue?.number != null ? Number(wp.ghIssue.number) : null;
        const ghNode = ghNum != null ? issuesByNumber.get(ghNum) : null;
        const ghType = ghNode
          ? ghNode.type
          : resolveGithubType({
              title: wp.subject,
              mode: wp.mode,
              type: wp.type,
              isSubtask: Boolean(wp.parentKey),
            });
        const ghState = ghNode ? ghNode.state : normalizeOpStatusToCanonical(wp.status);
        const readyForHuman = ghNode ? ghNode.readyForHuman : false;
        const nextGhIssue =
          ghNum != null
            ? {
                number: ghNum,
                url: ghNode?.url ?? wp.ghIssue?.url ?? (githubRepo ? `https://github.com/${githubRepo}/issues/${ghNum}` : null),
              }
            : null;
        return {
          ...wp,
          ghIssue: nextGhIssue,
          ghType,
          ghState,
          readyForHuman,
        };
      };

      const enrichedFlatWps = flatWorkPackages.map(enrichWpMeta);
      const enrichedWpByKey = new Map(enrichedFlatWps.map((wp) => [wp.key, wp]));
      const enrichedOpByGhNumber = new Map();
      for (const wp of enrichedFlatWps) {
        if (wp.ghIssue?.number != null) {
          enrichedOpByGhNumber.set(Number(wp.ghIssue.number), wp);
        }
      }

      // Attach live status from journal by GH number for open issues without OP match.
      for (const issue of ghSnapshot.openIssues) {
        const linked = enrichedOpByGhNumber.get(issue.number);
        if (linked && !linked.live) {
          const hit = tasksByGhNumber.get(issue.number);
          if (hit) {
            linked.live = {
              runId: hit.run.runId,
              project: hit.run.project,
              stage: hit.task.stage,
              state: hit.task.state,
              agent: hit.task.agent,
              detail: hit.task.detail,
              updatedAt: hit.task.updatedAt,
            };
          }
        }
      }

      const boards = (project.boards ?? []).map((board) => ({
        ...board,
        columns: (board.columns ?? []).map((col) => {
          const isClosedCol = Boolean(col.isClosed) || /^done\b|^closed\b/i.test(String(col.name ?? "").trim());
          const enrichedItems = (col.items ?? []).map((item) => {
            const wp = enrichedWpByKey.get(item.key);
            const subjGhMatch = String(item.subject ?? "").match(/^\s*\[#(\d+)\]/);
            const ghNum = wp?.ghIssue?.number ?? (subjGhMatch ? Number(subjGhMatch[1]) : null);
            const ghNode = ghNum != null ? issuesByNumber.get(ghNum) : null;
            const parentWp = item.parentKey ? enrichedWpByKey.get(item.parentKey) : null;
            const parentGhNum = ghNode?.parent?.number ?? parentWp?.ghIssue?.number ?? null;
            const parentGhNode =
              parentGhNum != null
                ? issuesByNumber.get(parentGhNum) || ghNode?.parent || null
                : null;
            const ghIssue =
              ghNum != null
                ? {
                    number: ghNum,
                    url:
                      ghNode?.url ??
                      wp?.ghIssue?.url ??
                      (githubRepo ? `https://github.com/${githubRepo}/issues/${ghNum}` : null),
                  }
                : null;
            const parentGhIssue =
              parentGhNum != null
                ? {
                    number: parentGhNum,
                    url:
                      parentGhNode?.url ??
                      parentWp?.ghIssue?.url ??
                      (githubRepo ? `https://github.com/${githubRepo}/issues/${parentGhNum}` : null),
                    state: parentGhNode?.rawState ?? parentGhNode?.state ?? null,
                  }
                : null;
            const ghType = ghNode
              ? ghNode.type
              : resolveGithubType({
                  title: item.subject,
                  mode: wp?.mode,
                  type: item.type,
                  isSubtask: Boolean(item.parentKey || parentGhNum != null),
                });
            const ghState = ghNode ? ghNode.state : normalizeOpStatusToCanonical(item.status);
            const readyForHuman = ghNode ? ghNode.readyForHuman : false;
            return {
              ...item,
              subject: stripGithubPrefix(ghNode?.title || item.subject),
              updatedAt: item.updatedAt ?? wp?.updatedAt ?? null,
              project: {
                id: project.id,
                identifier: project.identifier,
                name: project.name,
                url: project.url,
              },
              ghIssue,
              ghType,
              ghState,
              readyForHuman,
              parentGhIssue,
              parentUrl: item.parentKey ? opUrlForKey(item.parentKey) : null,
              live: wp?.live ?? null,
            };
          });

          const visibleItems = isClosedCol
            ? enrichedItems.filter((item) => {
                const hasParent = Boolean(item.parentKey || item.parentGhIssue);
                if (!hasParent) return false;
                const parentGhState = item.parentGhIssue?.state;
                if (parentGhState) {
                  return String(parentGhState).toLowerCase() === "open";
                }
                const parentWp = item.parentKey ? enrichedWpByKey.get(item.parentKey) : null;
                return parentWp ? !isClosedOpStatus(parentWp.status) : false;
              })
            : enrichedItems;

          return {
            ...col,
            isClosed: isClosedCol,
            total: isClosedCol ? visibleItems.length : col.total,
            items: visibleItems,
          };
        }),
      }));

      const openTasks = ghSnapshot.hasOpenIssueNodes
        ? buildOpenProjectTasks({
            openIssues: ghSnapshot.openIssues,
            flatWorkPackages: enrichedFlatWps,
            opByGhNumber: enrichedOpByGhNumber,
            wpByKey: enrichedWpByKey,
          })
        : (() => {
            const openWps = enrichedFlatWps.filter((wp) => !isClosedOpStatus(wp.status));
            const nested = nestWorkPackages(openWps);
            const mapWpNode = (wp, isSubtask = false) => ({
              key: wp.key,
              ghIssue: wp.ghIssue ?? null,
              title: stripGithubPrefix(wp.subject),
              subject: stripGithubPrefix(wp.subject),
              type: wp.ghType || resolveGithubType({
                title: wp.subject,
                mode: wp.mode,
                type: wp.type,
                isSubtask: isSubtask || Boolean(wp.parentKey),
              }),
              state: wp.ghState || normalizeOpStatusToCanonical(wp.status),
              readyForHuman: Boolean(wp.readyForHuman),
              labels: [],
              openBlockers: [],
              parentGhNumber: null,
              parentKey: wp.parentKey ?? null,
              url: wp.url ?? null,
              opStatus: wp.status ?? null,
              live: wp.live ?? null,
              unlinkedOp: !wp.ghIssue,
              children: (wp.children || []).map((child) => mapWpNode(child, true)),
            });
            return nested.map((wp) => mapWpNode(wp, false));
          })();

      const specPipelines = collectProjectSpecPipelines({
        project,
        ghSnapshot,
        enrichedFlatWps,
        enrichedOpByGhNumber,
        projectRuns,
        opUrlForKey,
      });

      return {
        ...project,
        boards,
        github: ghSnapshot.stats,
        runs: projectRuns,
        workPackages: nestWorkPackages(enrichedFlatWps),
        openTasks,
        specPipelines,
      };
    })
  );

  for (const run of runs) {
    run.opUrl = opUrlForKey(run.opKey);
    const specGh = run.spec?.number != null ? allGithubIssuesByNumber.get(Number(run.spec.number)) : null;
    if (run.spec) {
      run.spec = {
        ...run.spec,
        ghType: specGh?.type ?? resolveGithubType({ title: run.spec.title, mode: run.mode, isSubtask: false }),
        ghState: specGh?.state ?? (run.state === "done" ? "closed" : "open"),
        readyForHuman: Boolean(specGh?.readyForHuman),
      };
    }
    run.tasks = run.tasks.map((task) => {
      const taskGh = task.issueNumber != null ? allGithubIssuesByNumber.get(Number(task.issueNumber)) : null;
      return {
        ...task,
        opUrl: opUrlForKey(task.opKey),
        ghType: taskGh?.type ?? resolveGithubType({ title: task.title, mode: run.mode, isSubtask: true }),
        ghState: taskGh?.state ?? (task.state === "done" ? "closed" : task.state === "running" ? "in-progress" : "open"),
        readyForHuman: Boolean(taskGh?.readyForHuman),
      };
    });
  }
  for (const agent of agents) {
    if (agent.assignment?.task) {
      const t = agent.assignment.task;
      const taskGh = t.issueNumber != null ? allGithubIssuesByNumber.get(Number(t.issueNumber)) : null;
      agent.assignment.task = {
        ...t,
        opUrl: opUrlForKey(t.opKey),
        ghType: taskGh?.type ?? resolveGithubType({ title: t.title, isSubtask: true }),
        ghState: taskGh?.state ?? null,
        readyForHuman: Boolean(taskGh?.readyForHuman),
      };
    }
  }

  const livePaneIds = new Set(agents.map((agent) => agent.paneId).filter(Boolean));
  const isSpecOrchestratorAgent = (agent) =>
    Boolean(agent?.orchestratingRunId) ||
    /^orchestrator-spec-\d+\b/i.test(String(agent?.tabLabel ?? "")) ||
    Boolean(agent?.assignment?.task);
  const isSeniorAgent = (agent) =>
    Boolean(agent?.factorySkillUsed) && !isSpecOrchestratorAgent(agent);
  const hasFactorySession = agents.some(isSeniorAgent);
  const runIsClosed = (run) =>
    String(run.spec?.ghState ?? "").toLowerCase() === "closed" ||
    Boolean(run.opKey && closedOpKeys.has(run.opKey));
  const runHasLiveAnchor = (run) =>
    [run.orchestrator?.paneId, run.agent?.paneId, ...run.tasks.map((task) => task.agent?.paneId)]
      .filter(Boolean)
      .some((paneId) => livePaneIds.has(paneId));
  const hasActiveRun = runs.some(
    (run) =>
      !["done", "failed", "stopped"].includes(String(run.state ?? "")) &&
      !runIsClosed(run) &&
      herdrAvailable &&
      runHasLiveAnchor(run)
  );
  const active = hasFactorySession || hasActiveRun;

  const specPipelines = [];
  const seenPipelineSpecs = new Set();
  const pipelineKey = (projectId, specNumber, opKey) =>
    `${projectId || ""}|${specNumber != null ? `gh:${specNumber}` : opKey ? `op:${opKey}` : ""}`;
  for (const project of projects) {
    for (const entry of project.specPipelines || []) {
      const key = pipelineKey(project.identifier, entry.spec?.number, entry.spec?.opKey);
      if (seenPipelineSpecs.has(key)) continue;
      seenPipelineSpecs.add(key);
      specPipelines.push(attachOrchestrator(entry));
    }
  }
  for (const run of runs) {
    if (!run.spec) continue;
    const specNumber = run.spec.number != null ? Number(run.spec.number) : null;
    const key = pipelineKey(run.project, specNumber, run.opKey);
    if (seenPipelineSpecs.has(key)) continue;
    const specGh = specNumber != null ? allGithubIssuesByNumber.get(specNumber) : null;
    const isClosed =
      (specGh && specGh.rawState === "closed") ||
      (run.opKey && closedOpKeys.has(run.opKey)) ||
      (run.stage === "done" && run.state === "done");
    if (isClosed) continue;
    seenPipelineSpecs.add(key);
    const children = (run.tasks || []).map((task) => {
      const taskGh = task.issueNumber != null ? allGithubIssuesByNumber.get(Number(task.issueNumber)) : null;
      return {
        number: task.issueNumber ?? null,
        title: taskGh?.title || task.title,
        url: taskGh?.url ?? task.url ?? null,
        opKey: task.opKey ?? null,
        opUrl: task.opUrl ?? null,
        labels: taskGh?.labels ?? [],
        ghType: taskGh?.type ?? task.ghType,
        isOpen: taskGh ? taskGh.rawState !== "closed" : task.state !== "done",
        inProgress: taskGh?.state === "in-progress" || task.state === "running",
        readyForHuman: Boolean(taskGh?.readyForHuman || task.readyForHuman),
      };
    });
    specPipelines.push(
      attachOrchestrator(
        resolveSpecPipeline({
          project: run.project ? { id: null, identifier: run.project, name: run.project, url: null } : null,
          spec: {
            number: specNumber,
            title: specGh?.title || run.spec.title,
            url: specGh?.url ?? run.spec.url ?? null,
            opKey: run.opKey ?? null,
            opUrl: run.opUrl ?? null,
            labels: specGh?.labels ?? [],
            ghType: run.spec.ghType,
            ghState: run.spec.ghState,
            readyForHuman: run.spec.readyForHuman,
            closed: false,
          },
          children,
          run,
        })
      )
    );
  }
  specPipelines.sort((a, b) => {
    const pCmp = String(a.project?.name || "").localeCompare(String(b.project?.name || ""));
    if (pCmp !== 0) return pCmp;
    return (Number(b.spec?.number) || 0) - (Number(a.spec?.number) || 0);
  });

  return {
    ok: true,
    active,
    generatedAt: now().toISOString(),
    liveUrl,
    openproject: {
      ok: openProject.ok,
      baseUrl: openProject.baseUrl ?? String(env?.OPENPROJECT_BASE_URL ?? "").replace(/\/+$/, ""),
      user: openProject.user ?? null,
      error: openProject.error ?? null,
    },
    pipelineStages: PIPELINE_STAGES,
    specPipelines,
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
  :root { color-scheme: dark; --bg:#050811; --panel:#0B1220; --panel2:#1b2440; --text:#e8edf9; --muted:#8e9bb8; --line:#2a3557; --accent:#38BDF8; --ok:#43d19e; --warn:#f7b955; --bad:#ff6b81; }
  * { box-sizing: border-box; }
  [hidden] { display:none !important; }
  body { margin:0; background:radial-gradient(1200px 600px at 20% -10%, #1b2a55 0%, var(--bg) 60%); color:var(--text); font:14px/1.45 "Segoe UI", system-ui, -apple-system, sans-serif; }
  a { color:var(--accent); text-decoration:none; }
  a:hover { text-decoration:underline; }
  header { position:sticky; top:0; z-index:10; backdrop-filter:blur(10px); background:rgba(5,8,17,.88); border-bottom:1px solid var(--line); padding:10px 18px; display:flex; gap:16px; align-items:center; flex-wrap:wrap; }
  h1 { font-size:17px; margin:0; letter-spacing:.2px; }
  h2 { font-size:15px; margin:22px 0 10px; color:#c8d4ee; text-transform:uppercase; letter-spacing:.12em; }
  .tabs { display:flex; gap:4px; background:rgba(142,155,184,.1); border:1px solid var(--line); border-radius:10px; padding:3px; }
  .tabs a { padding:5px 12px; border-radius:8px; color:var(--muted); font-size:13px; }
  .tabs a:hover { text-decoration:none; color:var(--text); }
  .tabs a.active { background:var(--panel2); color:var(--text); }
  .dot { width:9px; height:9px; border-radius:50%; background:var(--bad); display:inline-block; box-shadow:0 0 12px currentColor; }
  .dot.live { background:var(--ok); }
  .muted { color:var(--muted); }
  .spacer { flex:1; }
  main { padding:14px 18px 60px; max-width:1700px; margin:0 auto; }
  .summary { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:10px; }
  .stat { background:#0B1220; border:1px solid var(--line); border-radius:12px; padding:10px 14px; min-width:130px; }
  .stat b { display:block; font-size:20px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(420px, 1fr)); gap:14px; }
  .card { background:linear-gradient(180deg, #0B1220 0%, #11182b 100%); border:1px solid var(--line); border-radius:14px; padding:14px; }
  .card h3 { margin:0 0 6px; font-size:15px; }
  .card-head h3 { overflow-wrap:anywhere; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; letter-spacing:.02em; border:1px solid transparent; }
  .b-running { background:rgba(56,189,248,.14); color:#7dd3fc; border-color:rgba(56,189,248,.35); }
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
  tr.wp-spec td { background:rgba(56,189,248,.07); }
  tr.wp-spec td:first-child { box-shadow:inset 3px 0 0 var(--spec-color); }
  tr.wp-spec.spec-feat { --spec-color:#38BDF8; }
  tr.wp-spec.spec-fix { --spec-color:#FBBF24; }
  tr.wp-spec.spec-bug { --spec-color:#FB7185; }
  tr.wp-spec.spec-fix td { background:rgba(251,191,36,.07); }
  tr.wp-spec.spec-bug td { background:rgba(251,113,133,.08); }
  tr.wp-spec .wp-link { font-weight:600; }
  .badge.b-spec-feat { background:rgba(56,189,248,.16); color:#7dd3fc; border-color:rgba(56,189,248,.4); }
  .badge.b-spec-fix { background:rgba(251,191,36,.16); color:#fcd34d; border-color:rgba(251,191,36,.4); }
  .badge.b-spec-bug { background:rgba(251,113,133,.16); color:#fda4af; border-color:rgba(251,113,133,.4); }
  .gh-ref { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:11px; padding:1px 6px; border-radius:6px; border:1px solid rgba(142,155,184,.35); color:#c8d4ee; background:rgba(142,155,184,.1); white-space:nowrap; }
  a.gh-ref:hover { text-decoration:none; border-color:var(--accent); color:#fff; }
  .boards { display:flex; flex-direction:column; gap:14px; }
  .board-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
  .board-head h3 { margin:0; font-size:15px; }
  .board-filters { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .board-filter { appearance:none; border:1px solid var(--line); background:rgba(142,155,184,.08); color:var(--muted); border-radius:999px; padding:3px 10px; font:inherit; font-size:12px; cursor:pointer; }
  .board-filter:hover { color:var(--text); border-color:rgba(56,189,248,.5); }
  .board-filter.active { background:rgba(56,189,248,.18); color:#dce9ff; border-color:rgba(56,189,248,.55); font-weight:600; }
  .board-proj { font-size:11px; font-weight:600; padding:1px 7px; border-radius:999px; border:1px solid rgba(56,189,248,.38); background:rgba(56,189,248,.12); color:#7dd3fc; white-space:nowrap; }
  a.board-proj:hover { text-decoration:none; border-color:var(--accent); color:#fff; }
  .board-cols { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:10px; align-items:start; }
  .board-col { background:rgba(11,16,32,.48); border:1px solid var(--line); border-radius:12px; padding:10px; min-width:0; }
  .board-col-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding-bottom:8px; margin-bottom:8px; border-bottom:1px solid rgba(42,53,87,.75); }
  .board-col-title { font-size:12px; font-weight:600; color:#dce6fa; overflow-wrap:anywhere; }
  .board-col-dot { width:8px; height:8px; border-radius:50%; display:inline-block; flex:0 0 auto; }
  .board-cards { display:flex; flex-direction:column; gap:8px; max-height:420px; overflow:auto; }
  .board-card { background:rgba(20,27,49,.82); border:1px solid var(--line); border-radius:10px; padding:8px 10px; font-size:12.5px; }
  .board-card-title { line-height:1.35; overflow-wrap:anywhere; }
  .board-card-meta { margin-top:6px; display:flex; gap:5px; flex-wrap:wrap; align-items:center; }
  .fleet { display:grid; grid-template-columns:minmax(0,1.55fr) minmax(340px,1fr); gap:0; border:1px solid var(--line); border-radius:14px; overflow:hidden; background:#0B1220; }
  .fleet-left { display:flex; flex-direction:column; min-width:0; }
  .fleet-canvas { position:relative; height:560px; max-height:62vh; min-height:340px; background:#050811; }
  #orbital-canvas { display:block; width:100%; height:100%; }
  .fleet-legend { display:flex; gap:14px; flex-wrap:wrap; padding:8px 12px; border-top:1px solid var(--line); font-size:11.5px; color:var(--muted); background:#0A101D; }
  .fleet-legend b { color:var(--text); font-weight:600; }
  #inspector { border-left:1px solid var(--line); background:#0A101D; padding:12px; overflow:auto; max-height:calc(62vh + 41px); min-height:200px; }
  .insp-card { border-radius:10px; padding:12px; margin-bottom:12px; }
  .insp-spec { border:1px solid rgba(56,189,248,.4); background:rgba(56,189,248,.08); }
  .insp-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .insp-id { font-family:ui-monospace, Consolas, monospace; font-size:12px; font-weight:700; color:#7dd3fc; }
  .insp-title { margin-top:4px; font-size:14px; font-weight:700; color:#fff; overflow-wrap:anywhere; }
  .insp-meta { margin-top:6px; font-family:ui-monospace, Consolas, monospace; font-size:11px; color:var(--muted); display:flex; gap:6px; flex-wrap:wrap; }
  .insp-status { border-radius:6px; background:#1e293b; padding:2px 7px; font-family:ui-monospace, Consolas, monospace; font-size:10px; color:#e2e8f0; }
  .insp-label { font-size:11px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; margin:4px 0 6px; }
  .stage-grid { display:grid; grid-template-columns:1fr 1fr; gap:5px; }
  .stage-cell { border-radius:8px; padding:5px 9px; font-family:ui-monospace, Consolas, monospace; font-size:11.5px; display:flex; align-items:center; justify-content:space-between; gap:6px; border:1px solid var(--line); color:var(--muted); background:rgba(11,18,32,.5); }
  .stage-cell.stage-done { border-color:rgba(67,209,158,.45); background:rgba(6,78,59,.25); color:#6ee7b7; }
  .stage-cell.stage-current { border-color:#38BDF8; background:rgba(12,74,110,.4); color:#bae6fd; }
  .stage-cell.stage-blocked { border-color:#FB7185; background:rgba(80,7,36,.4); color:#fecdd3; }
  .stage-ic { font-size:11px; line-height:1; }
  .insp-kv { display:grid; grid-template-columns:auto 1fr; gap:4px 12px; font-size:12.5px; margin:6px 0; }
  .insp-kv dt { color:var(--muted); }
  .insp-kv dd { margin:0; overflow-wrap:anywhere; }
  .insp-pre { border-radius:8px; border:1px solid var(--line); background:#050811; padding:8px; font-family:ui-monospace, Consolas, monospace; font-size:11px; color:#cbd5e1; white-space:pre-wrap; overflow-wrap:anywhere; max-height:180px; overflow:auto; }
  .insp-tasks { display:flex; flex-direction:column; gap:5px; }
  .insp-task { border:1px solid var(--line); border-radius:8px; padding:6px 9px; font-size:12px; background:rgba(11,18,32,.5); cursor:pointer; }
  .insp-task:hover { border-color:var(--accent); }
  .insp-task.sel { border-color:#fff; }
  .insp-hint { font-size:12px; color:var(--muted); border:1px dashed var(--line); border-radius:10px; padding:12px; text-align:center; }
  .insp-senior { border:1px solid rgba(251,191,36,.4); background:rgba(69,26,3,.25); }
  .insp-senior .insp-id { color:#fcd34d; }
  .insp-agent { border:1px solid var(--line); background:rgba(11,18,32,.6); }
  .insp-candidate { display:flex; gap:6px; align-items:center; flex-wrap:wrap; border:1px solid var(--line); background:rgba(11,18,32,.6); border-radius:8px; padding:6px 9px; margin-top:6px; font-size:12px; cursor:pointer; }
  .insp-candidate:hover { border-color:var(--accent); }
  @media (max-width:1000px) { .fleet { grid-template-columns:1fr; } #inspector { border-left:0; border-top:1px solid var(--line); max-height:none; } .fleet-canvas { height:480px; } }
  @media (max-width:640px) { .grid { grid-template-columns:1fr; } main { padding:12px; } header { padding:12px 12px; } }
</style>
</head>
<body>
<header>
  <h1>Software Factory <span class="muted">Live</span></h1>
  <nav class="tabs"><a class="active" href="/">Live</a><a href="/docs">Docs</a></nav>
  <span class="row"><span id="conn-dot" class="dot"></span><span id="conn-text" class="small muted">connecting...</span></span>
  <span class="spacer"></span>
  <span id="updated" class="small muted"></span>
  <span id="op-user" class="small muted"></span>
  <a id="op-link" class="small" href="#" target="_blank" rel="noreferrer">OpenProject</a>
</header>
<main>
  <div id="live-content">
    <div class="summary" id="summary"></div>
    <div id="warnings"></div>
    <div class="fleet" id="fleet">
      <div class="fleet-left">
        <div class="fleet-canvas"><canvas id="orbital-canvas" data-testid="orbital-factory-canvas"></canvas></div>
        <div class="fleet-legend"><span><b>SENIOR</b> · black hole per Senior tab (any Herdr space)</span><span><b>Universe</b> · one black hole and its specs</span><span><b>Sun</b> · per-spec Orchestrator</span><span><b>Planet</b> · spec (click to inspect)</span><span><b>Moons</b> · tickets (click to inspect)</span><span><b>Mini-planet</b> · loop-spec</span><span><b>Scroll</b> · zoom · double-click to fit all</span></div>
      </div>
      <aside id="inspector"><div class="insp-hint">Loading...</div></aside>
    </div>
    <h2>OpenProject boards</h2>
    <div class="boards" id="boards"><div class="empty">Loading...</div></div>
    <h2>OpenProject projects</h2>
    <div class="grid" id="projects"><div class="empty">Loading...</div></div>
  </div>
</main>
<script>
  var stateLabels = {
    running: "running", working: "running", idle: "idle", queued: "queued", waiting_agent: "waiting for agent",
    waiting_dependency: "waiting for dependency", waiting_human: "waiting for human",
    retrying: "retrying", done: "done", failed: "failed", stopped: "stopped", blocked: "blocked", unknown: "unknown"
  };
  var stageLabels = {
    preflight: "preflight", classify: "classify", explore: "explore", grilling: "grilling",
    spec: "spec", "spec-ready": "spec-ready", "to-tickets": "to-tickets", decompose: "to-tickets", plan: "spec + tickets",
    awaiting_approval: "approval gate", resume: "resume", implement: "implement", execute: "execute",
    verify: "verify", quality: "quality", review: "review", architecture: "improve-codebase-architecture",
    "improve-codebase-architecture": "improve-codebase-architecture", "loop-spec": "loop-spec",
    security: "security", docs: "docs", finalize: "finalize + graphify . update", done: "done", failed: "failed", unknown: "-"
  };
  var PIPELINE_ORDER = ["explore","grilling","spec","to-tickets","implement","verify","review","docs","finalize","done"];
  var PIPELINE_SHORT = { explore:"explore", grilling:"grilling", spec:"spec-ready", "to-tickets":"to-tickets", implement:"implement", verify:"verify", review:"review", docs:"docs", finalize:"finalize", done:"done" };
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function stateClass(state) {
    if (state === "running" || state === "working") return "b-running";
    if (state === "waiting_human" || state === "waiting_agent" || state === "waiting_dependency" || state === "queued" || state === "blocked" || state === "retrying") return "b-wait";
    if (state === "done") return "b-done";
    if (state === "failed") return "b-bad";
    return "b-neutral";
  }
  function stateBadge(state) {
    return '<span class="badge ' + stateClass(state) + '">' + esc(stateLabels[state] || state || "-") + '</span>';
  }
  function agentStateBadge(agent) {
    return stateBadge(agent.providerPause ? "retrying" : agent.status);
  }
  function pauseNotice(agent) {
    return agent && agent.providerPause
      ? '<div class="small warn" style="margin-top:5px">' + esc(agent.providerPause.detail) + '</div>'
      : "";
  }
  function stageBadge(stage) {
    return '<span class="badge b-neutral">' + esc(stageLabels[stage] || stage || "-") + '</span>';
  }
  function agentPaneHtml(agent) {
    if (!agent) return "-";
    if (agent.tabLabel && agent.paneId && agent.tabLabel !== agent.paneId) {
      return esc(agent.tabLabel) + ' <span class="muted">(' + esc(agent.paneId) + ')</span>';
    }
    return esc(agent.tabLabel || agent.paneId || "-");
  }
  function agentText(agent) {
    if (!agent) return '<span class="muted">-</span>';
    var parts = [];
    if (agent.tabLabel || agent.paneId) parts.push(agentPaneHtml(agent));
    if (agent.harness) parts.push(esc(agent.harness));
    if (agent.model) parts.push(esc(agent.model + (agent.modelSource === "buffer" ? " (buffer)" : "")));
    return '<span class="agent">' + (parts.join(" | ") || "-") + '</span>';
  }
  function timeText(ts) {
    if (!ts) return "-";
    var d = new Date(ts);
    if (isNaN(d.getTime())) return esc(ts);
    return d.toLocaleTimeString("en-US");
  }
  function isHistoricalRun(run) {
    if (!run) return true;
    if (run.state === "done") return true;
    return String((run.spec && run.spec.ghState) || "").toLowerCase() === "closed";
  }
  function visibleRuns(runs) {
    var all = runs || [];
    var latest = {};
    var order = [];
    all.forEach(function (run) {
      if (!run.spec && !run.opKey && all.some(function (other) {
        return other.runId !== run.runId &&
          other.project === run.project &&
          (other.spec || other.opKey) &&
          String(other.updatedAt || "") > String(run.updatedAt || "");
      })) return;
      var key = run.opKey || (run.spec && run.spec.number != null ? "spec:" + run.spec.number : run.runId);
      if (!latest[key]) { latest[key] = run; order.push(key); }
      else if (String(run.updatedAt || "") > String(latest[key].updatedAt || "")) latest[key] = run;
    });
    return order.map(function (key) { return latest[key]; }).filter(function (run) { return !isHistoricalRun(run); });
  }
  function isOrchestratorAgent(agent) {
    if (!agent) return false;
    if (agent.orchestratingRunId) return true;
    if (agent.role === "orchestrator" && Boolean(agent.assignment && !agent.assignment.task)) return true;
    if (/^orchestrator-spec-\d+/i.test(String(agent.tabLabel || ""))) return true;
    return Boolean(agent.assignment && agent.assignment.task);
  }
  function isSeniorAgent(agent) {
    return Boolean(agent && agent.factorySkillUsed && !isOrchestratorAgent(agent));
  }
  function seniorAgents(state) {
    return (state.agents || []).filter(isSeniorAgent);
  }
  function candidateSeniorAgents(state) {
    return (state.agents || []).filter(function (agent) {
      return Boolean(agent) && !isOrchestratorAgent(agent);
    });
  }
  function relevantAgents(state) {
    return (state.agents || []).filter(function (agent) {
      if (agent.factorySkillUsed || agent.orchestratingRunId) return true;
      return Boolean(agent.assignment && agent.assignment.active);
    });
  }
  function renderSummary(state) {
    var runs = visibleRuns(state.runs);
    var agents = relevantAgents(state);
    var waitingHuman = runs.filter(function (r) { return r.state === "waiting_human"; }).length;
    var working = agents.filter(function (a) { return a.status === "working"; }).length;
    var waitingAgents = runs.reduce(function (n, r) {
      return n + (r.tasks || []).filter(function (t) { return t.state === "waiting_agent"; }).length;
    }, 0);
    var el = document.getElementById("summary");
    if (!el) return;
    el.innerHTML =
      '<div class="stat"><span class="muted small">Specs</span><b>' + runs.length + '</b></div>' +
      '<div class="stat"><span class="muted small">Waiting for human</span><b>' + waitingHuman + '</b></div>' +
      '<div class="stat"><span class="muted small">Agents working</span><b>' + working + '</b></div>' +
      '<div class="stat"><span class="muted small">Tasks waiting for agent</span><b>' + waitingAgents + '</b></div>';
  }
  function agentRole(agent) {
    return agent && agent.role === "orchestrator" ? "orchestrator" : "worker";
  }
  function roleBadge(role) {
    var cls = role === "orchestrator" ? "b-spec-feat" : "b-neutral";
    return '<span class="badge ' + cls + '">' + esc(role) + '</span>';
  }
  function collectOpSubjects(projects) {
    var map = {};
    function walk(nodes) {
      (nodes || []).forEach(function (wp) {
        if (wp.key) map[wp.key] = wp.subject || "";
        walk(wp.children);
      });
    }
    (projects || []).forEach(function (project) { walk(project.workPackages); });
    return map;
  }
  function issueLink(number, title, url) {
    var cleanTitle = String(title || "").replace(/^\\s*\\[#\\d+\\]\\s*/, "");
    var label = (number != null ? "#" + number + (cleanTitle ? " " : "") : "") + cleanTitle;
    return url ? '<a class="wp-link" href="' + esc(url) + '" target="_blank" rel="noreferrer">' + esc(label) + '</a>' : esc(label);
  }
  function opBadge(opKey, opUrl) {
    if (!opKey) return "";
    return opUrl
      ? '<a class="gh-ref" href="' + esc(opUrl) + '" target="_blank" rel="noreferrer">' + esc(opKey) + '</a>'
      : '<span class="gh-ref">' + esc(opKey) + '</span>';
  }
  function typeBadge(kind) {
    if (!kind) return "";
    var k = String(kind).toLowerCase();
    var cls = k === "feat" ? "b-spec-feat" : (k === "fix" ? "b-spec-fix" : (k === "bug" || k === "security" ? "b-spec-bug" : "b-neutral"));
    return '<span class="badge ' + cls + '">' + esc(k) + '</span>';
  }
  function ghStateBadge(state, readyForHuman) {
    if (!state) return "";
    var s = String(state).toLowerCase();
    var cls = s === "in-progress" ? "b-running" : (s === "in-review" || s === "blocked" ? "b-wait" : (s === "closed" || s === "archived" ? "b-done" : "b-neutral"));
    return '<span class="badge ' + cls + '">' + esc(s) + '</span>' +
      (readyForHuman ? ' <span class="badge b-bad">ready-for-human</span>' : '');
  }
  function isActiveState(state) {
    return state === "running" || state === "waiting_agent" || state === "waiting_dependency" || state === "queued" || state === "retrying" || state === "waiting_human";
  }
  var collapsed = {};
  var selectedBoardProject = "all";
  var lastState = null;
  var selection = { kind: "senior" };
  function isWpCollapsed(projectId, key) {
    return collapsed[projectId + "|" + key] === true;
  }
  function toggleWp(button) {
    var id = button.getAttribute("data-project") + "|" + button.getAttribute("data-key");
    if (collapsed[id]) delete collapsed[id];
    else collapsed[id] = true;
    if (lastState) renderProjects(lastState);
  }
  function renderWpRows(nodes, projectId, depth, out) {
    (nodes || []).forEach(function (item) {
      var children = item.children || [];
      var hasChildren = children.length > 0;
      var gh = item.ghIssue;
      var collapseKey = (gh && gh.number != null ? "gh:" + gh.number : "") || item.key || item.subject || String(depth);
      var isCollapsed = hasChildren && isWpCollapsed(projectId, collapseKey);
      var kind = String(item.type || item.ghType || (depth > 0 ? "task" : "feat")).toLowerCase();
      var isSpec = depth === 0 && (hasChildren || kind === "feat" || kind === "fix" || kind === "bug");
      var rowClass = depth > 0 ? "wp-child" : (isSpec ? "wp-spec spec-" + (kind === "fix" || kind === "bug" ? kind : "feat") : "wp-root");
      var live = item.live;
      var toggle = hasChildren
        ? '<button type="button" class="tree-toggle" data-project="' + esc(projectId) + '" data-key="' + esc(collapseKey) + '" onclick="toggleWp(this)" title="' + (isCollapsed ? "Expand" : "Collapse") + '">' + (isCollapsed ? "&#9656;" : "&#9662;") + '</button>'
        : (depth > 0 ? '<span class="tree-toggle leaf"></span>' : '');
      var primaryTitle = gh && gh.number != null
        ? issueLink(gh.number, item.title || item.subject, gh.url)
        : (item.url
          ? '<a class="wp-link" href="' + esc(item.url) + '" target="_blank" rel="noreferrer">' + esc(item.title || item.subject) + '</a>'
          : esc(item.title || item.subject));
      var secondaryRefs = (item.key ? " " + opBadge(item.key, item.url) : "") +
        (item.unlinkedOp ? ' <span class="badge b-wait">no GitHub link</span>' : "");
      out.push('<tr class="' + rowClass + '"><td><div class="tree-cell" style="padding-left:' + (depth * 16) + 'px">' + toggle +
        '<span>' + primaryTitle + secondaryRefs + '</span></div></td>' +
        '<td>' + typeBadge(kind) + '</td>' +
        '<td>' + ghStateBadge(item.state || item.ghState || "open", item.readyForHuman) + '</td>' +
        '<td>' + (live ? stageBadge(live.stage) + " " + stateBadge(live.state) : '<span class="muted">-</span>') + '</td>' +
        '<td>' + (live ? agentText(live.agent) : '<span class="muted">-</span>') + '</td></tr>');
      if (hasChildren && !isCollapsed) renderWpRows(children, projectId, depth + 1, out);
    });
    return out;
  }
  var BOARD_COLUMN_ORDER = {
    open: 0,
    "new": 0,
    "to do (new)": 0,
    "in-progress": 1,
    "in progress": 1,
    blocked: 2,
    "on hold": 2,
    "blocked (on hold)": 2,
    "in-review": 3,
    "in review": 3,
    "in testing": 3,
    "in review (in testing)": 3,
    closed: 4,
    done: 4,
    "done (closed)": 4
  };
  function canonicalColumnKey(col) {
    var rawName = String((col && col.name) || "").trim().toLowerCase();
    var normalized = rawName.replace(/\\s+/g, " ");
    if (normalized === "new" || normalized === "to do (new)") return "open";
    if (normalized === "in progress") return "in-progress";
    if (normalized === "on hold" || normalized === "blocked (on hold)") return "blocked";
    if (normalized === "in review" || normalized === "in testing" || normalized === "in review (in testing)") return "in-review";
    if (normalized === "done" || normalized === "done (closed)") return "closed";
    if (normalized) return normalized;
    if (col && col.statusId) return "status:" + String(col.statusId);
    return "col:" + String((col && col.column) || "");
  }
  function columnOrderRank(col) {
    var key = canonicalColumnKey(col);
    if (Object.prototype.hasOwnProperty.call(BOARD_COLUMN_ORDER, key)) return BOARD_COLUMN_ORDER[key];
    return 100 + (Number(col && col.column) || 0);
  }
  function itemSortValue(item) {
    if (item && item.updatedAt) {
      var ts = Date.parse(item.updatedAt);
      if (!isNaN(ts)) return ts;
    }
    var keyMatch = String((item && item.key) || "").match(/(\\d+)/);
    return keyMatch ? Number(keyMatch[1]) : 0;
  }
  function projectColorStyle(projectKey) {
    var str = String(projectKey || "");
    var hash = 0;
    for (var i = 0; i < str.length; i += 1) {
      hash = ((hash * 31) + str.charCodeAt(i)) % 360;
    }
    var hue = (hash * 47 + 205) % 360;
    return "border-color:hsla(" + hue + ",75%,65%,.42);background:hsla(" + hue + ",75%,55%,.14);color:hsl(" + hue + ",88%,82%)";
  }
  function projectGithubMetaHtml(info) {
    var gh = info && info.github;
    if (!gh) return "";
    return '<a class="gh-ref" href="' + esc(gh.url) + '" target="_blank" rel="noreferrer">' + esc(gh.repo) + '</a>' +
      '<span class="badge b-running">' + esc(gh.openIssues) + ' open issues</span>' +
      '<span class="badge b-neutral">' + esc(gh.closedIssues) + ' closed issues</span>' +
      '<span class="badge ' + (gh.openPrs > 0 ? 'b-wait' : 'b-neutral') + '">' + esc(gh.openPrs) + ' open PRs</span>' +
      '<span class="badge b-done">' + esc(gh.mergedPrs) + ' merged PRs</span>';
  }
  function selectBoardProject(target) {
    var projectKey = typeof target === "string"
      ? target
      : (target && target.getAttribute ? target.getAttribute("data-project") : "all");
    selectedBoardProject = projectKey || "all";
    if (lastState) renderBoards(lastState);
  }
  function renderBoards(state) {
    var el = document.getElementById("boards");
    if (!el) return;
    var projects = state.projects || [];
    var hasAnyBoard = false;
    var boardLinks = [];
    var seenBoardUrl = {};
    var colMap = {};
    var colOrder = [];
    var activeProjectsMap = {};
    var activeProjectsOrder = [];
    var totalVisibleItems = 0;

    projects.forEach(function (project) {
      var pKey = String(project.identifier || project.id || project.name || "");
      var pName = project.name || project.identifier || pKey;
      var pUrl = project.url || null;
      (project.boards || []).forEach(function (board) {
        hasAnyBoard = true;
        if (board.url && !seenBoardUrl[board.url]) {
          seenBoardUrl[board.url] = true;
          boardLinks.push({ name: board.name || pName, url: board.url, projectName: pName });
        }
        (board.columns || []).forEach(function (col) {
          var cKey = col.statusId ? "status:" + String(col.statusId) : "name:" + canonicalColumnKey(col);
          var canonicalName = canonicalColumnKey(col);
          var merged = colMap[cKey];
          if (!merged) {
            merged = {
              key: cKey,
              name: BOARD_COLUMN_ORDER[canonicalName] != null ? canonicalName : (col.name || canonicalName),
              column: col.column,
              statusId: col.statusId || null,
              statusColor: col.statusColor || null,
              isClosed: Boolean(col.isClosed),
              errors: [],
              items: [],
              seenItemKeys: {}
            };
            colMap[cKey] = merged;
            colOrder.push(merged);
          } else {
            if (!merged.statusColor && col.statusColor) merged.statusColor = col.statusColor;
            if (col.isClosed) merged.isClosed = true;
          }
          if (col.error) merged.errors.push(pName + ": " + col.error);
          (col.items || []).forEach(function (item) {
            var itemProject = item.project || { id: project.id, identifier: pKey, name: pName, url: pUrl };
            var itemPKey = String(itemProject.identifier || itemProject.id || pKey);
            var itemPName = itemProject.name || itemProject.identifier || pName;
            var itemKey = item.key || (itemPKey + ":" + (item.id || item.subject));
            if (merged.seenItemKeys[itemKey]) return;
            merged.seenItemKeys[itemKey] = true;
            var cardItem = {
              id: item.id,
              key: item.key,
              subject: item.subject,
              status: item.status,
              type: item.type,
              url: item.url,
              updatedAt: item.updatedAt || null,
              parentKey: item.parentKey,
              parentUrl: item.parentUrl,
              ghIssue: item.ghIssue,
              ghType: item.ghType,
              ghState: item.ghState,
              readyForHuman: item.readyForHuman,
              parentGhIssue: item.parentGhIssue,
              live: item.live,
              project: {
                id: itemProject.id,
                identifier: itemPKey,
                name: itemPName,
                url: itemProject.url || pUrl
              }
            };
            merged.items.push(cardItem);
            totalVisibleItems += 1;
            if (!activeProjectsMap[itemPKey]) {
              activeProjectsMap[itemPKey] = { key: itemPKey, name: itemPName, count: 0 };
              activeProjectsOrder.push(activeProjectsMap[itemPKey]);
            }
            activeProjectsMap[itemPKey].count += 1;
          });
        });
      });
    });

    if (!hasAnyBoard) {
      var error = state.openproject && state.openproject.error ? state.openproject.error : "No OpenProject boards.";
      el.innerHTML = '<div class="empty">' + esc(error) + '</div>';
      return;
    }

    if (selectedBoardProject !== "all" && !activeProjectsMap[selectedBoardProject]) {
      selectedBoardProject = "all";
    }

    colOrder.sort(function (a, b) {
      var ra = columnOrderRank(a);
      var rb = columnOrderRank(b);
      if (ra !== rb) return ra - rb;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });

    var filterHtml = "";
    if (activeProjectsOrder.length > 0) {
      var buttons = ['<button type="button" class="board-filter' + (selectedBoardProject === "all" ? ' active' : '') + '" data-project="all" onclick="selectBoardProject(this)">All (' + esc(totalVisibleItems) + ')</button>'];
      activeProjectsOrder.forEach(function (entry) {
        buttons.push(
          '<button type="button" class="board-filter' + (selectedBoardProject === entry.key ? ' active' : '') + '" data-project="' + esc(entry.key) + '" onclick="selectBoardProject(this)">' +
          esc(entry.name) + ' (' + esc(entry.count) + ')</button>'
        );
      });
      filterHtml = '<div class="board-filters">' + buttons.join("") + '</div>';
    }

    var colsHtml = colOrder.map(function (col) {
      var filteredItems = selectedBoardProject === "all"
        ? col.items.slice()
        : col.items.filter(function (item) { return item.project && item.project.identifier === selectedBoardProject; });
      filteredItems.sort(function (a, b) {
        var diff = itemSortValue(b) - itemSortValue(a);
        if (diff !== 0) return diff;
        return String(b.key || "").localeCompare(String(a.key || ""));
      });
      var cardsHtml = filteredItems.map(function (item) {
        var gh = item.ghIssue;
        var parentGh = item.parentGhIssue;
        var live = item.live;
        var proj = item.project;
        var titleHtml = gh && gh.number != null
          ? issueLink(gh.number, item.subject, gh.url)
          : '<a href="' + esc(item.url) + '" target="_blank" rel="noreferrer">' + esc(item.subject) + '</a>';
        var projBadge = proj && proj.name
          ? (proj.url
            ? '<a class="board-proj" style="' + projectColorStyle(proj.identifier) + '" href="' + esc(proj.url) + '" target="_blank" rel="noreferrer">' + esc(proj.name) + '</a>'
            : '<span class="board-proj" style="' + projectColorStyle(proj.identifier) + '">' + esc(proj.name) + '</span>')
          : '';
        var parentHtml = "";
        if (parentGh && parentGh.number != null) {
          var parentPrimary = parentGh.url
            ? '<a href="' + esc(parentGh.url) + '" target="_blank" rel="noreferrer">#' + esc(parentGh.number) + '</a>'
            : '#' + esc(parentGh.number);
          parentHtml = '<span class="small muted">parent ' + parentPrimary + (item.parentKey ? ' ' + opBadge(item.parentKey, item.parentUrl) : '') + '</span>';
        } else if (item.parentKey) {
          parentHtml = '<span class="small muted">parent ' + opBadge(item.parentKey, item.parentUrl) + '</span>';
        }
        return '<div class="board-card">' +
          '<div class="board-card-title">' + titleHtml + '</div>' +
          '<div class="board-card-meta">' +
          projBadge +
          opBadge(item.key, item.url) +
          typeBadge(item.ghType || item.type) +
          ghStateBadge(item.ghState, item.readyForHuman) +
          (live && live.state !== "done" ? stateBadge(live.state) : '') +
          parentHtml +
          '</div></div>';
      }).join("");
      var dot = col.statusColor
        ? '<span class="board-col-dot" style="background:' + esc(col.statusColor) + '"></span>'
        : '';
      return '<div class="board-col">' +
        '<div class="board-col-head"><span class="row">' + dot + '<span class="board-col-title">' + esc(col.name) + '</span></span>' +
        '<span class="badge b-neutral">' + esc(filteredItems.length) + '</span></div>' +
        (col.errors.length ? '<div class="small warn">' + col.errors.map(esc).join('<br>') + '</div>' : '') +
        '<div class="board-cards">' + (cardsHtml || '<div class="empty small" style="padding:10px">Empty</div>') + '</div>' +
        '</div>';
    }).join("");

    var sourceLinksHtml = boardLinks.map(function (b) {
      return '<a class="gh-ref" href="' + esc(b.url) + '" target="_blank" rel="noreferrer">' + esc(b.name) + '</a>';
    }).join(" ");

    el.innerHTML = '<div class="card">' +
      '<div class="board-head"><h3>All OpenProject Boards</h3>' +
      filterHtml +
      (sourceLinksHtml ? '<span class="spacer"></span><span class="row">' + sourceLinksHtml + '</span>' : '') +
      '</div>' +
      (colsHtml ? '<div class="board-cols">' + colsHtml + '</div>' : '<div class="empty small">No board columns</div>') +
      '</div>';
  }
  function renderProjects(state) {
    var projects = state.projects || [];
    var el = document.getElementById("projects");
    if (!el) return;
    if (!projects.length) {
      var error = state.openproject && state.openproject.error ? state.openproject.error : "No OpenProject projects.";
      el.innerHTML = '<div class="empty">' + esc(error) + '</div>';
      return;
    }
    el.innerHTML = projects.map(function (project) {
      var tasks = Array.isArray(project.openTasks) ? project.openTasks : (project.workPackages || []);
      var rows = renderWpRows(tasks, project.identifier, 0, []).join("");
      var runs = (project.runs || []).length;
      return '<div class="card">' +
        '<div class="row"><h3><a href="' + esc(project.url) + '" target="_blank" rel="noreferrer">' + esc(project.name) + '</a></h3>' +
        projectGithubMetaHtml(project) +
        '<span class="muted small">' + runs + ' run(s)</span></div>' +
        (project.error ? '<div class="small warn">' + esc(project.error) + '</div>' : '') +
        (rows ? '<table><thead><tr><th>Issue</th><th>Type</th><th>GitHub</th><th>Live stage</th><th>Agent</th></tr></thead><tbody>' + rows + '</tbody></table>' : '<div class="empty small">No open tasks</div>') +
        '</div>';
    }).join("");
  }
  function specKeyOf(entry) {
    if (!entry) return "";
    var s = entry.spec || {};
    if (s.number != null) return "gh:" + s.number;
    return entry.opKey || s.opKey || "";
  }
  function pipelineForRun(state, run) {
    if (!run) return null;
    var list = state.specPipelines || [];
    var key = specKeyOf(run);
    if (key) {
      for (var i = 0; i < list.length; i += 1) {
        if (specKeyOf(list[i]) === key) return list[i];
      }
    }
    if (run.spec && run.spec.number != null) {
      for (var j = 0; j < list.length; j += 1) {
        if (list[j].spec && list[j].spec.number === run.spec.number) return list[j];
      }
    }
    return null;
  }
  function specNumberOf(run) {
    if (run && run.spec && run.spec.number != null) return run.spec.number;
    return null;
  }
  function specTitleOf(state, run) {
    var p = pipelineForRun(state, run);
    if (p && p.spec && p.spec.title) return p.spec.title;
    return (run.spec && run.spec.title) || "";
  }
  function specUrlOf(entry) {
    if (!entry) return null;
    var p = entry.pipeline;
    var run = entry.run;
    return (p && p.spec && p.spec.url) || (run && run.spec && run.spec.url) || entry.url || null;
  }
  function specStageOf(state, run) {
    var p = pipelineForRun(state, run);
    if (p && p.currentStage) return p.currentStage === "spec" ? "spec-ready" : p.currentStage;
    var st = run.stage || "";
    if (st === "plan") return "spec-ready";
    if (st === "decompose") return "to-tickets";
    if (st === "execute") return "implement";
    if (st === "quality") return "review";
    return st;
  }
  function specStatusOf(run) {
    var st = String(run.state || "");
    if (st === "failed" || st === "stopped") return "failed";
    if (st === "waiting_human" || st === "waiting_agent" || st === "waiting_dependency" || st === "blocked") return "waiting_human";
    if (st === "done") return "done";
    return "running";
  }
  function stageProgressOf(state, run) {
    var p = pipelineForRun(state, run);
    var stages = p && p.stages ? p.stages : null;
    var cur = p ? p.currentStage : null;
    var idx = cur ? PIPELINE_ORDER.indexOf(cur === "spec" ? "spec" : cur) : -1;
    if (idx < 0) {
      var cs = specStageOf(state, run);
      idx = PIPELINE_ORDER.indexOf(cs === "spec-ready" ? "spec" : cs);
    }
    if (idx < 0) return 0;
    if (p && stages && stages.length) {
      var doneCount = stages.filter(function (s) { return s.status === "done"; }).length;
      return Math.min(1, Math.max(0, doneCount / stages.length));
    }
    return Math.min(1, Math.max(0.05, idx / Math.max(1, PIPELINE_ORDER.length - 1)));
  }
  function isLoopPipeline(p) {
    return !!(p && p.spec && p.spec.isLoopSpec);
  }
  function loopParentOf(p) {
    return p && p.spec ? (p.spec.loopParentNumber != null ? p.spec.loopParentNumber : null) : null;
  }
  function loopDepthOf(p, run) {
    if (p && p.spec && Number.isInteger(p.spec.loopDepth)) return p.spec.loopDepth;
    if (run && run.spec && Number.isInteger(run.spec.loopDepth)) return run.spec.loopDepth;
    return isLoopPipeline(p) ? 1 : 0;
  }
  function hasOrchestratorAnchor(entry) {
    return Boolean(entry && entry.orchestrator && (entry.orchestrator.paneId || entry.orchestrator.tabId));
  }
  function orchestratorAnchorForRun(state, run, pipeline) {
    if (pipeline && pipeline.orchestrator) return pipeline.orchestrator;
    var agents = (state && state.agents) || [];
    var paneId = run && run.orchestrator && run.orchestrator.paneId;
    if (paneId) {
      for (var i = 0; i < agents.length; i += 1) {
        if (agents[i].paneId === paneId) return agents[i];
      }
      return null;
    }
    if (run && run.runId) {
      for (var j = 0; j < agents.length; j += 1) {
        if (agents[j].orchestratingRunId === run.runId) return agents[j];
      }
    }
    return null;
  }
  function allSpecEntries(state) {
    var runs = visibleRuns(state.runs);
    var loops = {};
    (state.specPipelines || []).forEach(function (p) {
      if (isLoopPipeline(p)) {
        var parent = loopParentOf(p);
        var key = p.spec && p.spec.number != null ? "gh:" + p.spec.number : specKeyOf(p);
        if (key) loops[key] = parent;
      }
    });
    var fromRuns = runs.map(function (run) {
      var p = pipelineForRun(state, run);
      var depth = loopDepthOf(p, run);
      var num = specNumberOf(run);
      return {
        run: run,
        pipeline: p,
        orchestrator: orchestratorAnchorForRun(state, run, p),
        number: num,
        title: specTitleOf(state, run),
        stage: specStageOf(state, run),
        status: specStatusOf(run),
        progress: stageProgressOf(state, run),
        isLoop: depth > 0,
        loopDepth: depth,
        loopParentNumber: loopParentOf(p),
        key: specKeyOf(run) || (num != null ? "gh:" + num : run.runId),
        color: "#60A5FA",
      };
    }).filter(function (e) { return !e.isLoop; });
    var seen = {};
    fromRuns.forEach(function (e) {
      if (e.key) seen[e.key] = true;
      if (e.number != null) seen["gh:" + e.number] = true;
    });
    var fromPipelines = (state.specPipelines || []).filter(function (p) {
      if (isLoopPipeline(p)) return false;
      if (!p.spec || p.spec.number == null) return false;
      return !seen["gh:" + p.spec.number];
    }).map(function (p) {
      return specEntryFromPipeline(p, null);
    });
    return fromRuns.concat(fromPipelines);
  }
  function rootRuns(state) {
    return allSpecEntries(state).filter(function (e) {
      return e.number != null && hasOrchestratorAnchor(e);
    });
  }
  function specEntryFromPipeline(p, run) {
    var num = p.spec && p.spec.number != null ? p.spec.number : null;
    var stages = p.stages || [];
    var doneCount = stages.filter(function (s) { return s.status === "done"; }).length;
    var stage = p.currentStage === "spec" ? "spec-ready" : (p.currentStage || "");
    var closedSpec = Boolean(p.spec && (p.spec.closed || String(p.spec.ghState || "").toLowerCase() === "closed")) || p.currentStage === "done";
    var isDone = closedSpec && !p.blocked;
    var status = (!isDone && (p.blocked || (p.spec && p.spec.readyForHuman)))
      ? "waiting_human"
      : (isDone ? "done" : "running");
    return {
      run: run,
      pipeline: p,
      orchestrator: (p && p.orchestrator) || (run && run.orchestrator) || null,
      number: num,
      title: (p.spec && p.spec.title) || "",
      stage: stage,
      status: status,
      progress: isDone ? 1 : (stages.length ? doneCount / stages.length : 0),
      isLoop: isLoopPipeline(p),
      loopDepth: loopDepthOf(p, run),
      loopParentNumber: loopParentOf(p),
      key: specKeyOf(p) || (num != null ? "gh:" + num : ""),
      color: isLoopPipeline(p) ? (status === "done" ? "#34D399" : "#FB923C") : "#60A5FA",
    };
  }
  function loopRuns(state) {
    var runs = visibleRuns(state.runs);
    var fromRuns = runs.map(function (run) {
      var p = pipelineForRun(state, run);
      var depth = loopDepthOf(p, run);
      if (!(depth > 0)) return null;
      return {
        run: run,
        pipeline: p,
        number: specNumberOf(run),
        title: specTitleOf(state, run),
        stage: specStageOf(state, run),
        status: specStatusOf(run),
        progress: stageProgressOf(state, run),
        isLoop: true,
        loopDepth: depth,
        loopParentNumber: loopParentOf(p),
        key: specKeyOf(run) || run.runId,
        color: "#FB923C",
      };
    }).filter(Boolean);
    var seen = {};
    fromRuns.forEach(function (e) {
      if (e.key) seen[e.key] = true;
      if (e.number != null) seen["gh:" + e.number] = true;
    });
    var fromPipelines = (state.specPipelines || []).filter(function (p) {
      if (!isLoopPipeline(p)) return false;
      if (!p.spec || p.spec.number == null) return false;
      return !seen["gh:" + p.spec.number];
    }).map(function (p) {
      return specEntryFromPipeline(p, null);
    });
    return fromRuns.concat(fromPipelines);
  }
  function taskListForRun(state, run, pipeline) {
    var map = {};
    function add(t) {
      var key = t.opKey || (t.issueNumber != null ? "gh:" + t.issueNumber : null) || t.key || t.title || "task";
      var prev = map[key];
      if (!prev) { map[key] = t; return; }
      if (String(t.updatedAt || "") >= String(prev.updatedAt || "")) map[key] = t;
    }
    ((run && run.tasks) || []).forEach(add);
    var p = pipeline || pipelineForRun(state, run);
    if (p && p.project) {
      var proj = null;
      (state.projects || []).forEach(function (candidate) {
        if (candidate.identifier === p.project.identifier || candidate.id === p.project.id || candidate.name === p.project.name) proj = candidate;
      });
      if (proj) {
        var specOpKey = (p.spec && p.spec.opKey) || (run && run.opKey);
        (proj.workPackages || []).forEach(function (wp) {
          if (specOpKey && wp.key === specOpKey) {
            (function walk(nodes) {
              (nodes || []).forEach(function (child) {
                add({
                  issueNumber: child.ghIssue && child.ghIssue.number,
                  title: child.subject,
                  url: child.ghIssue && child.ghIssue.url,
                  opKey: child.key,
                  opUrl: child.url,
                  ghType: child.ghType,
                  ghState: child.ghState,
                  readyForHuman: child.readyForHuman,
                  state: (child.live && child.live.state) || null,
                  stage: child.live && child.live.stage,
                  agent: child.live && child.live.agent,
                  blockedBy: [],
                  updatedAt: null,
                });
                walk(child.children);
              });
            })(wp.children || []);
          }
        });
      }
    }
    if (p && Array.isArray(p.children)) {
      p.children.forEach(function (child) {
        if (!child || child.kind === "loop-spec") return;
        var key = child.opKey || (child.number != null ? "gh:" + child.number : null);
        if (!key || map[key]) return;
        var duplicate = false;
        Object.keys(map).forEach(function (k) {
          var existing = map[k];
          if (existing.opKey && child.opKey && existing.opKey === child.opKey) duplicate = true;
          if (existing.issueNumber != null && child.number != null && Number(existing.issueNumber) === Number(child.number)) duplicate = true;
        });
        if (duplicate) return;
        add({
          issueNumber: child.number != null ? child.number : null,
          title: child.title || "",
          url: child.url || null,
          opKey: child.opKey || null,
          opUrl: child.opUrl || null,
          ghType: child.ghType || (child.kind === "task" ? "task" : child.kind || null),
          ghState: !child.isOpen ? "closed" : (child.readyForHuman ? "blocked" : (child.inProgress ? "in-progress" : "open")),
          readyForHuman: Boolean(child.readyForHuman),
          state: !child.isOpen ? "done" : (child.inProgress ? "running" : (child.readyForHuman ? "waiting_human" : null)),
          stage: null,
          agent: null,
          blockedBy: [],
          updatedAt: null,
        });
      });
    }
    var p2 = pipelineForRun(state, run);
    if (p2 && p2.counts) {
      var total = Number(p2.counts.implTotal) || 0;
      if (total > 0 && Object.keys(map).length === 0) {
        return [];
      }
    }
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
      var an = a.issueNumber != null ? Number(a.issueNumber) : 999999;
      var bn = b.issueNumber != null ? Number(b.issueNumber) : 999999;
      if (an !== bn) return an - bn;
      return String(a.opKey || "").localeCompare(String(b.opKey || ""));
    });
  }
  function findAgentForRun(state, run) {
    if (!run) return null;
    var agents = state.agents || [];
    var i;
    for (i = 0; i < agents.length; i += 1) {
      if (run.orchestrator && run.orchestrator.paneId && agents[i].paneId === run.orchestrator.paneId) return agents[i];
    }
    for (i = 0; i < agents.length; i += 1) {
      if (agents[i].orchestratingRunId === run.runId) return agents[i];
    }
    for (i = 0; i < agents.length; i += 1) {
      var a = agents[i].assignment;
      if (a && a.runId === run.runId && !a.task) return agents[i];
    }
    if (run.orchestrator) return run.orchestrator;
    return null;
  }
  function findAgentByPane(state, paneId) {
    if (!paneId) return null;
    var agents = state.agents || [];
    for (var i = 0; i < agents.length; i += 1) {
      if (agents[i].paneId === paneId) return agents[i];
    }
    return null;
  }
  function seniorAgent(state, paneId) {
    var candidates = seniorAgents(state);
    if (paneId) {
      for (var i = 0; i < candidates.length; i += 1) {
        if (candidates[i].paneId === paneId) return candidates[i];
      }
      return null;
    }
    for (var j = 0; j < candidates.length; j += 1) {
      if (candidates[j].status === "working") return candidates[j];
    }
    return candidates[0] || null;
  }
  function seniorStatus(state, sAgent) {
    var runs = visibleRuns(state.runs);
    var gate = runs.some(function (r) { return r.state === "waiting_human"; });
    if (gate) return "waiting_human";
    if (!sAgent) sAgent = seniorAgent(state);
    if (sAgent) {
      if (sAgent.status === "working") return "running";
      if (runs.some(function (r) { return r.state === "running" || r.state === "waiting_agent" || r.state === "retrying"; })) return "running";
      return sAgent.status || "idle";
    }
    var running = runs.some(function (r) { return r.state === "running" || r.state === "waiting_agent" || r.state === "retrying"; });
    if (running) return "running";
    if (runs.length && runs.every(function (r) { return r.state === "done"; })) return "done";
    return runs.length ? "running" : "idle";
  }
  function normalizeCwd(value) {
    return String(value || "").replace(/\\\\/g, "/").replace(/\\/+$/, "").toLowerCase();
  }
  function seniorUniverses(state) {
    var seniors = seniorAgents(state);
    var entries = rootRuns(state);
    var universes = seniors.map(function (senior) {
      return { senior: senior, entries: [] };
    });
    if (!universes.length) universes.push({ senior: null, entries: [] });
    function entrySenior(entry) {
      if (!seniors.length) return null;
      var orch = entry.orchestrator || (entry.run && entry.run.orchestrator) || null;
      var wsId = orch && orch.workspaceId;
      var cwd = normalizeCwd(orch && orch.cwd);
      function longest(list) {
        var sorted = list.slice().sort(function (a, b) {
          return normalizeCwd(b.cwd).length - normalizeCwd(a.cwd).length;
        });
        return sorted[0];
      }
      function cwdMatches(list) {
        return list.filter(function (senior) {
          var sc = normalizeCwd(senior.cwd);
          return Boolean(sc && cwd && (cwd === sc || cwd.indexOf(sc + "/") === 0));
        });
      }
      if (wsId) {
        var sameWs = seniors.filter(function (senior) { return senior.workspaceId === wsId; });
        if (sameWs.length === 1) return sameWs[0];
        if (sameWs.length > 1) {
          var wsMatches = cwdMatches(sameWs);
          return wsMatches.length ? longest(wsMatches) : sameWs[0];
        }
      }
      var allMatches = cwdMatches(seniors);
      if (allMatches.length) return longest(allMatches);
      return seniors[0];
    }
    entries.forEach(function (entry) {
      var target = entrySenior(entry);
      for (var i = 0; i < universes.length; i += 1) {
        if (universes[i].senior === target) {
          universes[i].entries.push(entry);
          return;
        }
      }
      universes[0].entries.push(entry);
    });
    return universes;
  }
  function selectionKey(sel) {
    if (!sel) return "";
    if (sel.kind === "senior") return "senior:" + (sel.paneId || "");
    if (sel.kind === "spec") return "spec:" + sel.key;
    if (sel.kind === "issue") return "issue:" + sel.issueNumber;
    if (sel.kind === "pane") return "pane:" + sel.paneId;
    return "";
  }
  function select(sel) {
    selection = sel;
    renderInspector(lastState);
    drawOrbital(lastState);
  }
  function selectSenior(paneId) { select({ kind: "senior", paneId: paneId || null }); }
  function selectSpec(key) { select({ kind: "spec", key: key }); }
  function selectIssue(number, specKey) { select({ kind: "issue", issueNumber: number, specKey: specKey }); }
  function selectPane(paneId) { select({ kind: "pane", paneId: paneId }); }
  function findSpecEntry(state, key) {
    if (!state) return null;
    var roots = allSpecEntries(state);
    for (var i = 0; i < roots.length; i += 1) {
      if (roots[i].key === key) return roots[i];
    }
    var loops = loopRuns(state);
    for (var j = 0; j < loops.length; j += 1) {
      if (loops[j].key === key) return loops[j];
    }
    if (key && key.indexOf("gh:") === 0) {
      var num = Number(key.slice(3));
      for (var k = 0; k < roots.length; k += 1) if (roots[k].number === num) return roots[k];
      for (var m = 0; m < loops.length; m += 1) if (loops[m].number === num) return loops[m];
    }
    return null;
  }
  function findTaskInState(state, issueNumber) {
    if (!state || issueNumber == null) return null;
    var work = allSpecEntries(state).concat(loopRuns(state));
    for (var i = 0; i < work.length; i += 1) {
      var tasks = taskListForRun(state, work[i].run, work[i].pipeline);
      for (var j = 0; j < tasks.length; j += 1) {
        if (tasks[j].issueNumber != null && Number(tasks[j].issueNumber) === Number(issueNumber)) {
          return { spec: work[i], task: tasks[j] };
        }
      }
    }
    return null;
  }
  function agentLineHtml(agent) {
    if (!agent) return "";
    var parts = [];
    if (agent.harness) parts.push(esc(agent.harness));
    if (agent.model) parts.push(esc(agent.model + (agent.modelSource === "buffer" ? " (buffer)" : "")));
    return '<span class="row">' + roleBadge(agentRole(agent)) + '<span class="agent">' + agentPaneHtml(agent) + '</span>' +
      (parts.length ? '<span class="agent muted">' + parts.join(" | ") + '</span>' : '') +
      agentStateBadge(agent) + '</span>' + pauseNotice(agent);
  }
  function renderInspector(state) {
    var el = document.getElementById("inspector");
    if (!el) return;
    if (!state) { el.innerHTML = '<div class="insp-hint">Loading...</div>'; return; }
    var sel = selection || { kind: "senior" };
    var html = "";
    if (sel.kind === "spec") {
      var entry = findSpecEntry(state, sel.key);
      if (!entry) {
        html = '<div class="insp-hint">Spec no longer available. Select a planet again.</div>';
      } else {
        html = renderSpecInspector(state, entry, sel);
      }
    } else if (sel.kind === "issue") {
      var hit = findTaskInState(state, sel.issueNumber);
      if (!hit) {
        html = '<div class="insp-hint">Ticket #' + esc(sel.issueNumber) + ' is not in the current live state.</div>';
      } else {
        html = renderTaskInspector(state, hit.spec, hit.task);
      }
    } else if (sel.kind === "pane") {
      var agent = findAgentByPane(state, sel.paneId);
      if (!agent) {
        html = '<div class="insp-hint">Agent ' + esc(sel.paneId) + ' is not in the current live state.</div>';
      } else {
        html = renderPaneInspector(state, agent);
      }
    } else {
      html = renderSeniorInspector(state, sel);
    }
    el.innerHTML = html;
  }
  function seniorCandidateHtml(agent) {
    if (!agent) return "";
    var active = isSeniorAgent(agent);
    var modelHtml = agent.model
      ? esc(agent.model + (agent.modelSource === "buffer" ? " (buffer)" : ""))
      : '<span class="muted">model unknown</span>';
    return '<div class="insp-candidate" data-pane="' + esc(agent.paneId || "") + '">' +
      '<span class="badge ' + (active ? 'b-spec-feat' : 'b-neutral') + '">' + (active ? 'active Senior' : 'potential Senior') + '</span>' +
      '<span class="agent">' + agentPaneHtml(agent) + '</span>' +
      (agent.workspaceLabel ? '<span class="agent muted">' + esc(agent.workspaceLabel) + '</span>' : '') +
      (agent.harness ? '<span class="agent muted">' + esc(agent.harness) + '</span>' : '') +
      '<span class="agent">' + modelHtml + '</span>' +
      agentStateBadge(agent) +
      '</div>' + pauseNotice(agent);
  }
  function seniorCardHtml(state, senior, universe, gate) {
    var status = seniorStatus(state, senior);
    var roots = universe ? universe.entries : [];
    var workspace = senior.workspaceLabel || senior.workspaceId || "Herdr";
    var runningNote = senior.status === "working"
      ? "Senior is running in " + workspace + "."
      : "Senior is present in " + workspace + " but is not running.";
    return '<div class="insp-card insp-senior" data-senior-pane="' + esc(senior.paneId || "") + '">' +
      '<div class="insp-head"><span class="insp-id">SENIOR · ' + esc(senior.paneId || "pane") + '</span>' +
      '<span class="insp-status">' + esc(status) + '</span></div>' +
      '<div class="insp-title">Black hole - /factory Senior mode</div>' +
      '<div class="small muted" style="margin-top:8px">' + esc(runningNote) + '</div>' +
      '<div class="insp-label">Senior agent</div>' + agentLineHtml(senior) +
      '<dl class="insp-kv">' +
      '<dt>Role</dt><dd>Senior · <span class="mono">' + esc(workspace) + '</span> space</dd>' +
      '<dt>Status</dt><dd>' + esc(status) + '</dd>' +
      '<dt>Model</dt><dd>' + (senior.model ? esc(senior.model) : '<span class="muted">-</span>') + '</dd>' +
      '<dt>Specs</dt><dd>' + roots.length + ' in its universe</dd>' +
      '<dt>Gates</dt><dd>' + gate + ' waiting for human</dd>' +
      '</dl>' +
      '</div>';
  }
  function renderSeniorInspector(state, sel) {
    var seniors = seniorAgents(state);
    var universes = seniorUniverses(state);
    var selectedPane = sel && sel.kind === "senior" ? sel.paneId : null;
    var shown = selectedPane ? seniors.filter(function (s) { return s.paneId === selectedPane; }) : seniors;
    if (selectedPane && !shown.length) shown = [];
    var gate = visibleRuns(state.runs).filter(function (r) { return r.state === "waiting_human"; }).length;
    var candidates = candidateSeniorAgents(state);
    var cards = "";
    if (shown.length) {
      cards = shown.map(function (senior) {
        var universe = null;
        for (var i = 0; i < universes.length; i += 1) {
          if (universes[i].senior && universes[i].senior.paneId === senior.paneId) { universe = universes[i]; break; }
        }
        return seniorCardHtml(state, senior, universe, gate);
      }).join("");
    } else if (!seniors.length) {
      var roots = rootRuns(state).length;
      cards = '<div class="insp-card insp-senior"><div class="insp-head"><span class="insp-id">SENIOR</span>' +
        '<span class="insp-status">idle</span></div>' +
        '<div class="insp-title">Black hole - /factory Senior mode</div>' +
        '<div class="small muted" style="margin-top:8px">No Senior is running. Write /factory in any pane of any Herdr space to turn that pane into a Senior.</div>' +
        '<dl class="insp-kv"><dt>Role</dt><dd>Senior · any Herdr pane</dd><dt>Specs</dt><dd>' + roots + ' in its universe</dd></dl></div>';
    }
    var candidateHtml = candidates.length
      ? candidates.map(seniorCandidateHtml).join("")
      : '<div class="insp-hint">No agents in any Herdr space.</div>';
    var header = seniors.length
      ? '<div class="small muted" style="margin-bottom:8px">' + seniors.length + ' active Senior(s) across Herdr spaces — one black hole per Senior tab.</div>'
      : '';
    return cards + header +
      '<div class="insp-label" style="margin-top:10px">Agents in any Herdr space</div>' +
      '<div class="small muted">Agents that can potentially act as Senior:</div>' +
      '<div class="insp-candidates">' + candidateHtml + '</div>' +
      '<p class="small muted" style="margin:6px 0 0">Senior analyzes the project, agrees the spec graph and the harness/model pool with you, then opens a Herdr space per spec and hands each spec to its own Orchestrator. Each concurrent Senior owns its own universe and isolated worktree.</p>' +
      '<div class="small muted">Select a planet (spec), a moon (ticket), a sun (Orchestrator) or a black hole to inspect it here.</div>';
  }
  function renderSpecInspector(state, entry, sel) {
    var run = entry.run;
    var p = entry.pipeline;
    var specNum = entry.number;
    var runSpec = (run && run.spec) || {};
    var title = entry.title || runSpec.title || "";
    var branch = runSpec.branch || (p && p.spec && p.spec.branch) || "";
    var granularity = runSpec.granularity || (p && p.spec && p.spec.granularity) || "";
    var rework = runSpec.rework || (p && p.spec && p.spec.rework) || "";
    var reworkText = "";
    if (rework && typeof rework === "object") {
      var used = rework.total != null ? rework.total : ((rework.codeReview || 0) + (rework.security || 0));
      var cap = rework.cap != null ? rework.cap : 3;
      reworkText = used + "/" + cap;
    } else if (rework != null && rework !== "") {
      reworkText = String(rework);
    }
    var meta = "";
    if (branch) meta += '<span>branch:&nbsp;' + esc(branch) + '</span>';
    if (granularity) meta += '<span>· granularity:&nbsp;' + esc(granularity) + '</span>';
    if (reworkText) meta += '<span>· rework:&nbsp;' + esc(reworkText) + '</span>';
    if (!meta) meta = '<span class="muted">branch / granularity / rework — emitted once the Orchestrator reports them in the journal spec payload</span>';
    var stagesHtml = "";
    if (p && Array.isArray(p.stages) && p.stages.length) {
      stagesHtml = p.stages.map(function (st) {
        var cls = st.status === "done" ? "stage-done" : (st.status === "blocked" ? "stage-blocked" : (st.status === "current" ? "stage-current" : ""));
        var ic = st.status === "done" ? "&#10003;" : (st.status === "blocked" ? "!" : (st.status === "current" ? "&#9679;" : "&#9675;"));
        return '<div class="stage-cell ' + cls + '" data-stage="' + esc(st.id) + '" data-status="' + esc(st.status) + '"><span>' + esc(PIPELINE_SHORT[st.id] || st.label || st.id) + '</span><span class="stage-ic">' + ic + '</span></div>';
      }).join("");
    } else {
      var curIdx = PIPELINE_ORDER.indexOf(entry.stage === "spec-ready" ? "spec" : entry.stage);
      stagesHtml = PIPELINE_ORDER.map(function (id, idx) {
        var stStatus = idx < curIdx || entry.status === "done" ? "done" : (idx === curIdx ? (entry.status === "waiting_human" || entry.status === "failed" ? "blocked" : "current") : "pending");
        var cls = stStatus === "done" ? "stage-done" : (stStatus === "blocked" ? "stage-blocked" : (stStatus === "current" ? "stage-current" : ""));
        var ic = stStatus === "done" ? "&#10003;" : (stStatus === "blocked" ? "!" : (stStatus === "current" ? "&#9679;" : "&#9675;"));
        return '<div class="stage-cell ' + cls + '" data-stage="' + esc(id) + '" data-status="' + esc(stStatus) + '"><span>' + esc(PIPELINE_SHORT[id] || id) + '</span><span class="stage-ic">' + ic + '</span></div>';
      }).join("");
    }
    var orch = findAgentForRun(state, run) || (entry.orchestrator ? (findAgentByPane(state, entry.orchestrator.paneId) || entry.orchestrator) : null);
    var tasks = taskListForRun(state, run, p);
    var tasksHtml = tasks.length
      ? tasks.map(function (t) {
          var num = t.issueNumber != null ? "#" + t.issueNumber : (t.opKey || "task");
          var tTitle = String(t.title || "").replace(/^\\s*\\[#\\d+\\]\\s*/, "");
          var st = t.state || (t.ghState ? String(t.ghState) : "");
          return '<div class="insp-task" data-issue="' + (t.issueNumber != null ? Number(t.issueNumber) : "") + '" data-spec="' + esc(entry.key) + '">' +
            '<span class="mono">' + esc(num) + '</span> ' + esc(tTitle) +
            (st ? ' ' + stateBadge(st === "in-progress" ? "running" : st) : '') +
            (t.agent ? '<div style="margin-top:4px">' + agentLineHtml(t.agent) + '</div>' : '') +
            '</div>';
        }).join("")
      : '<div class="small muted">No tickets in live state yet.</div>';
    var statusText = entry.status;
    if (entry.status === "waiting_human" && p && p.blocked) statusText = "blocked / waiting_human";
    var headId = specNum != null ? "Spec #" + specNum : ((run && run.opKey) || "Spec");
    if (entry.isLoop) headId += " · loop-spec";
    var specOpKey = (p && p.spec && p.spec.opKey) || (run && run.opKey) || "";
    var specOpUrl = (p && p.spec && p.spec.opUrl) || null;
    return '<div class="insp-card insp-spec">' +
      '<div class="insp-head"><span class="insp-id">' + esc(headId) + '</span><span class="row">' +
      (specOpKey ? opBadge(specOpKey, specOpUrl) : '') +
      '<span class="insp-status">' + esc(statusText) + '</span></span></div>' +
      '<div class="insp-title">' + issueLink(specNum, title, specUrlOf(entry)) + '</div>' +
      '<div class="insp-meta">' + meta + '</div>' +
      ((run && run.detail) ? '<div class="small" style="margin-top:6px">' + esc(run.detail) + '</div>' : '') +
      '<div class="insp-label" style="margin-top:10px">Conveyor stages</div>' +
      '<div class="stage-grid">' + stagesHtml + '</div>' +
      '</div>' +
      (orch ? '<div class="insp-card insp-agent"><div class="insp-label">Orchestrator (sun)</div>' + agentLineHtml(orch) + '<div class="small muted" style="margin-top:6px">Owns each spec in its Herdr space; distributes tickets to sub-agents in separate tabs.</div></div>' : '') +
      '<div class="insp-label">Tickets (moons)</div><div class="insp-tasks">' + tasksHtml + '</div>';
  }
  function renderTaskInspector(state, specEntry, task) {
    var num = task.issueNumber != null ? "#" + task.issueNumber : (task.opKey || "task");
    var title = String(task.title || "").replace(/^\\s*\\[#\\d+\\]\\s*/, "");
    var agent = task.agent ? (findAgentByPane(state, task.agent.paneId) || task.agent) : null;
    var st = task.state || "";
    var stage = task.stage || "";
    var blockedBy = Array.isArray(task.blockedBy) ? task.blockedBy.join(", ") : (task.blockedBy ? String(task.blockedBy) : "");
    var kv =
      '<dl class="insp-kv">' +
      '<dt>Spec</dt><dd>' + (specEntry.number != null ? issueLink(specEntry.number, specEntry.title || "", specUrlOf(specEntry)) : esc(specEntry.title || "")) + '</dd>' +
      '<dt>State</dt><dd>' + (st ? stateBadge(st) : '<span class="muted">-</span>') + (task.readyForHuman ? ' ' + ghStateBadge(task.ghState, true) : (task.ghState ? ' ' + ghStateBadge(task.ghState, false) : '')) + '</dd>' +
      '<dt>Stage</dt><dd>' + (stage ? stageBadge(stage) : '<span class="muted">-</span>') + '</dd>' +
      (task.opKey ? '<dt>OpenProject</dt><dd>' + opBadge(task.opKey, task.opUrl) + '</dd>' : '') +
      (blockedBy ? '<dt>Blocked by</dt><dd class="mono">' + esc(blockedBy) + '</dd>' : '') +
      (task.detail ? '<dt>Detail</dt><dd>' + esc(task.detail) + '</dd>' : '') +
      '<dt>Updated</dt><dd>' + esc(timeText(task.updatedAt)) + '</dd>' +
      '</dl>';
    return '<div class="insp-card insp-spec"><div class="insp-head"><span class="insp-id">Ticket ' + esc(num) + '</span>' +
      (st ? stateBadge(st) : '') + '</div>' +
      '<div class="insp-title">' + issueLink(task.issueNumber, title, task.url) + '</div>' +
      '<div style="margin-top:8px">' + kv + '</div></div>' +
      (agent ? '<div class="insp-card insp-agent"><div class="insp-label">Assigned agent (own tab)</div>' + agentLineHtml(agent) + pauseNotice(agent) + '</div>' : '<div class="insp-hint">No agent attached in live state.</div>') +
      '<button type="button" class="board-filter" data-spec="' + esc(specEntry.key) + '">Back to spec #' + esc(specEntry.number != null ? specEntry.number : "") + '</button>';
  }
  function renderPaneInspector(state, agent) {
    var a = agent.assignment;
    var t = a && a.task;
    var kv =
      '<dl class="insp-kv">' +
      '<dt>Pane</dt><dd class="mono">' + esc(agent.paneId || "-") + '</dd>' +
      '<dt>Tab</dt><dd>' + esc(agent.tabLabel || agent.tabId || "-") + '</dd>' +
      '<dt>Workspace</dt><dd>' + esc(agent.workspaceLabel || agent.workspaceId || "-") + '</dd>' +
      '<dt>Harness / model</dt><dd>' + esc(agent.harness || "-") + (agent.model ? " · " + esc(agent.model) : "") + '</dd>' +
      '<dt>Status</dt><dd>' + agentStateBadge(agent) + '</dd>' +
      (a ? '<dt>Assignment</dt><dd>' + (a.stage ? stageBadge(a.stage) : "") + " " + (a.state ? stateBadge(a.state) : "") + (a.detail ? '<div class="small muted" style="margin-top:4px">' + esc(a.detail) + '</div>' : "") + '</dd>' : '') +
      (t ? '<dt>Task</dt><dd>' + issueLink(t.issueNumber, t.title, t.url) + ' ' + opBadge(t.opKey, t.opUrl) + '</dd>' : '') +
      '</dl>';
    return '<div class="insp-card insp-agent"><div class="insp-head"><span class="insp-id">Agent ' + esc(agent.tabLabel || agent.paneId || "") + '</span>' + roleBadge(agentRole(agent)) + '</div>' +
      '<div style="margin-top:8px">' + kv + pauseNotice(agent) + '</div></div>';
  }
  function outlinedText(ctx, text, x, y, color, font, align) {
    ctx.font = font;
    ctx.textAlign = align || "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(4,7,14,0.94)";
    ctx.lineJoin = "round";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
  var orbitalHits = [];
  var orbitalHoverKey = "";
  var orbitalVisualTime = 0;
  var orbitalLastTs = 0;
  var orbitalState = null;
  var orbitalZoom = 1;
  var orbitalFocusX = 0;
  var orbitalFocusY = 0;
  var orbitalCam = { scale: 1, tx: 0, ty: 0, fit: 1, sceneCenterX: 0, sceneCenterY: 0 };
  function orbitalRun() {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(orbitalRun);
  }
  function drawOrbital(state) {
    orbitalState = state || orbitalState;
    var canvas = (typeof document !== "undefined" && document.getElementById) ? document.getElementById("orbital-canvas") : null;
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext("2d");
    if (!ctx) return;
    var wrap = canvas.parentElement;
    var W = canvas.clientWidth || (wrap && wrap.clientWidth) || 900;
    var H = canvas.clientHeight || (wrap && wrap.clientHeight) || 520;
    if (W < 10 || H < 10) return;
    var dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var now = orbitalLastTs;
    ctx.clearRect(0, 0, W, H);
    var bgX = W * 0.5;
    var bgY = H * 0.5;
    var bg = ctx.createRadialGradient(bgX, bgY, Math.min(W, H) * 0.05, bgX, bgY, Math.max(W, H) * 0.8);
    bg.addColorStop(0, "#0F182D");
    bg.addColorStop(0.55, "#070C18");
    bg.addColorStop(1, "#03060D");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    for (var si = 0; si < 110; si += 1) {
      var sx = ((Math.sin(si * 12.9898) * 43758.5453) % 1 + 1) % 1;
      var sy = ((Math.sin(si * 78.233 + 1.4) * 24634.6345) % 1 + 1) % 1;
      var tw = 0.72 + Math.sin(now * 0.001 + si) * 0.28;
      ctx.fillStyle = "rgba(226,232,240," + (0.2 * tw).toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(sx * W, sy * H, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    var st = orbitalState;
    var loops = st ? loopRuns(st) : [];
    var sel = selection || { kind: "senior" };
    var selKey = selectionKey(sel);
    var padX = 14;
    var padY = 16;
    var WORLD_BOX_W = 340;
    var WORLD_PLANET_R = 25;
    var WORLD_STAR_R = 11.5;
    var CENTER_HALF_GAP = 132;
    var BOX_GAP = 18;
    var positions = {};
    var targets = [];
    var boxes = [];
    function accentColor(status) {
      if (status === "done") return { border: "rgba(52,211,153,0.72)", bg: "rgba(6,28,30,0.76)", dot: "#34D399", ring: "#34D399" };
      if (status === "waiting_human" || status === "failed") return { border: "rgba(244,63,94,0.8)", bg: "rgba(32,10,22,0.76)", dot: "#FB7185", ring: "#FB7185" };
      if (status === "paused_for_loop") return { border: "rgba(251,146,60,0.78)", bg: "rgba(30,18,12,0.76)", dot: "#FB923C", ring: "#FB923C" };
      return { border: "rgba(56,189,248,0.68)", bg: "rgba(10,22,42,0.76)", dot: "#38BDF8", ring: "#38BDF8" };
    }
    var loopsByParent = {};
    loops.forEach(function (loop) {
      if (loop.loopParentNumber == null) return;
      var parentNum = Number(loop.loopParentNumber);
      if (!loopsByParent[parentNum]) loopsByParent[parentNum] = [];
      loopsByParent[parentNum].push(loop);
    });
    var universes = st ? seniorUniverses(st) : [{ senior: null, entries: [] }];
    var layouts = [];
    function buildRootItems(entries) {
      return entries.map(function (entry, idx) {
        var side = idx % 2 === 0 ? "left" : "right";
        var taskList = st ? taskListForRun(st, entry.run, entry.pipeline) : [];
        var parentLoops = entry.number != null ? (loopsByParent[Number(entry.number)] || []) : [];
        var maxLoopTasks = 0;
        parentLoops.forEach(function (loop) {
          var loopTasks = st
            ? taskListForRun(st, loop.run, loop.pipeline).filter(function (task) { return task && task.ghType !== "loop-spec"; })
            : [];
          maxLoopTasks = Math.max(maxLoopTasks, loopTasks.length);
        });
        var mainMoonNeed = taskList.length > 0 ? 40 + (taskList.length - 1) * 20 : 0;
        var loopNeed = parentLoops.length > 0 ? 60 + (parentLoops.length - 1) * 56 : 0;
        var loopMoonNeed = maxLoopTasks > 0 ? 34 + (maxLoopTasks - 1) * 12 : 0;
        var contentH = Math.max(150, mainMoonNeed, loopNeed, loopMoonNeed);
        return { entry: entry, idx: idx, side: side, tasks: taskList, loops: parentLoops, contentH: contentH, boxH: 30 + contentH + 50 };
      });
    }
    function layoutUniverse(uni, uIdx) {
      var rootItems = buildRootItems(uni.entries || []);
      var uBoxes = [];
      function layoutColumn(items, side) {
        var totalH = 0;
        items.forEach(function (item, i) { totalH += item.boxH + (i ? BOX_GAP : 0); });
        var y = -totalH * 0.5;
        items.forEach(function (item) {
          var x = side === "left" ? -CENTER_HALF_GAP - WORLD_BOX_W : CENTER_HALF_GAP;
          var planetY = y + 30 + item.contentH * 0.5;
          var box = {
            x: x,
            y: y,
            w: WORLD_BOX_W,
            h: item.boxH,
            side: side,
            entry: item.entry,
            universe: uni,
            universeX: 0,
            universeY: 0,
            planetX: side === "left" ? x + 162 : x + WORLD_BOX_W - 162,
            planetY: planetY,
            planetR: WORLD_PLANET_R,
            starX: side === "left" ? x + 292 : x + WORLD_BOX_W - 292,
            starY: planetY + Math.min(44, item.contentH * 0.16),
            starR: WORLD_STAR_R,
            contentTop: y + 30,
            contentBottom: y + 30 + item.contentH,
            tasks: item.tasks,
            loops: item.loops,
            index: item.idx + 1,
          };
          uBoxes.push(box);
          y += item.boxH + BOX_GAP;
        });
      }
      layoutColumn(rootItems.filter(function (item) { return item.side === "left"; }), "left");
      layoutColumn(rootItems.filter(function (item) { return item.side === "right"; }), "right");
      uBoxes.forEach(function (box) {
        var parentLoops = box.loops || [];
        var siblingCount = parentLoops.length;
        if (!siblingCount) return;
        var topY = box.contentTop;
        var bottomY = box.contentBottom;
        var centerY = (topY + bottomY) * 0.5;
        var gapY = siblingCount > 1 ? Math.min(64, (box.contentBottom - box.contentTop - 44) / (siblingCount - 1)) : 0;
        var startY = centerY - (gapY * (siblingCount - 1)) * 0.5;
        var awayDir = box.starX > box.planetX ? -1 : 1;
        var lx = box.planetX + awayDir * 104;
        parentLoops.forEach(function (loop, lIdx) {
          positions[loop.key] = { x: lx, y: startY + gapY * lIdx, r: 12, gapY: gapY || 56, moonDir: awayDir };
        });
      });
      var localBounds = { minX: -92, maxX: 92, minY: -92, maxY: 76 };
      uBoxes.forEach(function (box) {
        localBounds.minX = Math.min(localBounds.minX, box.x);
        localBounds.maxX = Math.max(localBounds.maxX, box.x + box.w);
        localBounds.minY = Math.min(localBounds.minY, box.y);
        localBounds.maxY = Math.max(localBounds.maxY, box.y + box.h);
      });
      return { universe: uni, index: uIdx, boxes: uBoxes, bounds: localBounds, dx: 0, dy: 0, cx: 0, cy: 0 };
    }
    universes.forEach(function (uni, uIdx) { layouts.push(layoutUniverse(uni, uIdx)); });
    if (layouts.length > 1) {
      var gridCols = Math.ceil(Math.sqrt(layouts.length));
      var gridRows = Math.ceil(layouts.length / gridCols);
      var maxW = 0;
      var maxH = 0;
      layouts.forEach(function (layout) {
        maxW = Math.max(maxW, layout.bounds.maxX - layout.bounds.minX);
        maxH = Math.max(maxH, layout.bounds.maxY - layout.bounds.minY);
      });
      var cellW = maxW + 120;
      var cellH = maxH + 120;
      layouts.forEach(function (layout, i) {
        var col = i % gridCols;
        var row = Math.floor(i / gridCols);
        var cellX = (col - (gridCols - 1) * 0.5) * cellW;
        var cellY = (row - (gridRows - 1) * 0.5) * cellH;
        var localCx = (layout.bounds.minX + layout.bounds.maxX) * 0.5;
        var localCy = (layout.bounds.minY + layout.bounds.maxY) * 0.5;
        layout.dx = cellX - localCx;
        layout.dy = cellY - localCy;
        layout.cx = layout.dx;
        layout.cy = layout.dy;
      });
    }
    layouts.forEach(function (layout) {
      layout.boxes.forEach(function (box) {
        box.x += layout.dx;
        box.y += layout.dy;
        box.planetX += layout.dx;
        box.planetY += layout.dy;
        box.starX += layout.dx;
        box.starY += layout.dy;
        box.contentTop += layout.dy;
        box.contentBottom += layout.dy;
        box.universeX = layout.cx;
        box.universeY = layout.cy;
        boxes.push(box);
        positions[box.entry.key] = { x: box.planetX, y: box.planetY, r: box.planetR };
        (box.loops || []).forEach(function (loop) {
          var lp = positions[loop.key];
          if (lp) {
            lp.x += layout.dx;
            lp.y += layout.dy;
          }
        });
      });
    });
    var bounds = { minX: -92, maxX: 92, minY: -92, maxY: 76 };
    boxes.forEach(function (box) {
      bounds.minX = Math.min(bounds.minX, box.x);
      bounds.maxX = Math.max(bounds.maxX, box.x + box.w);
      bounds.minY = Math.min(bounds.minY, box.y);
      bounds.maxY = Math.max(bounds.maxY, box.y + box.h);
    });
    layouts.forEach(function (layout) {
      if (!layout.universe.senior) return;
      bounds.minX = Math.min(bounds.minX, layout.cx - 92);
      bounds.maxX = Math.max(bounds.maxX, layout.cx + 92);
      bounds.minY = Math.min(bounds.minY, layout.cy - 92);
      bounds.maxY = Math.max(bounds.maxY, layout.cy + 76);
    });
    var sceneW = Math.max(1, bounds.maxX - bounds.minX);
    var sceneH = Math.max(1, bounds.maxY - bounds.minY);
    var sceneCenterX = (bounds.minX + bounds.maxX) * 0.5;
    var sceneCenterY = (bounds.minY + bounds.maxY) * 0.5;
    var fitScale = Math.min(1, (W - padX * 2) / sceneW, (H - padY * 2) / sceneH);
    if (!isFinite(fitScale) || fitScale <= 0) fitScale = 1;
    if (!isFinite(orbitalZoom) || orbitalZoom < 1) orbitalZoom = 1;
    if (orbitalZoom <= 1.0001) {
      orbitalZoom = 1;
      orbitalFocusX = sceneCenterX;
      orbitalFocusY = sceneCenterY;
    } else if (!isFinite(orbitalFocusX) || !isFinite(orbitalFocusY)) {
      orbitalFocusX = sceneCenterX;
      orbitalFocusY = sceneCenterY;
    }
    var camScale = fitScale * orbitalZoom;
    var camTx = W * 0.5 - orbitalFocusX * camScale;
    var camTy = H * 0.5 - orbitalFocusY * camScale;
    orbitalCam = {
      scale: camScale,
      tx: camTx,
      ty: camTy,
      fit: fitScale,
      sceneCenterX: sceneCenterX,
      sceneCenterY: sceneCenterY,
    };
    ctx.save();
    ctx.translate(camTx, camTy);
    ctx.scale(camScale, camScale);
    boxes.forEach(function (box) {
      var ux = box.universeX || 0;
      var uy = box.universeY || 0;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ux, uy);
      ctx.lineTo(box.starX, box.starY);
      ctx.strokeStyle = box.entry.status === "done" ? "rgba(52,211,153,0.35)" : (box.entry.status === "waiting_human" || box.entry.status === "failed" ? "rgba(244,63,94,0.55)" : "rgba(251,191,36,0.38)");
      ctx.lineWidth = 1.4;
      ctx.stroke();
      if (box.entry.status === "running") {
        var t = ((now * 0.0005 + box.index * 0.27) % 1);
        ctx.beginPath();
        ctx.arc(ux + (box.starX - ux) * t, uy + (box.starY - uy) * t, 2.6, 0, Math.PI * 2);
        ctx.fillStyle = "#FDE68A";
        ctx.fill();
      }
      ctx.restore();
    });
    boxes.forEach(function (box) {
      var entry = box.entry;
      var acc = accentColor(entry.status);
      var isSel = selKey === selectionKey({ kind: "spec", key: entry.key }) || orbitalHoverKey === selectionKey({ kind: "spec", key: entry.key });
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(box.x, box.y, box.w, box.h, 12); else ctx.rect(box.x, box.y, box.w, box.h);
      ctx.fillStyle = acc.bg;
      ctx.fill();
      ctx.strokeStyle = isSel ? "#FFFFFF" : acc.border;
      ctx.lineWidth = isSel ? 2 : 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(box.x + 14, box.y + 16, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = acc.dot;
      ctx.fill();
      outlinedText(ctx, "herdr \\u00B7 space-" + box.index, box.x + 24, box.y + 16, "#BAE6FD", "700 11px monospace", "left");
      var rightMeta = entry.number != null ? "#" + entry.number : ((entry.run && entry.run.opKey) || "");
      if (rightMeta) outlinedText(ctx, rightMeta, box.x + box.w - 12, box.y + 16, "#94A3B8", "500 10px monospace", "right");
      if (st) {
        var tasks = taskListForRun(st, entry.run, entry.pipeline);
        var moonDir = box.starX > box.planetX ? -1 : 1;
        var outerX = box.planetX + moonDir * 52;
        var mTop = box.contentTop + 14;
        var mBot = box.contentBottom - 14;
        tasks.forEach(function (task, mIdx) {
          var frac = tasks.length === 1 ? 0.5 : mIdx / Math.max(1, tasks.length - 1);
          var mx = outerX;
          var my = mTop + frac * (mBot - mTop);
          var closed = task.state === "done" || task.ghState === "closed";
          var finding = /review|security/.test(String(task.ghType || "") + " " + String(task.title || ""));
          ctx.beginPath();
          ctx.moveTo(box.planetX, box.planetY);
          ctx.lineTo(mx, my);
          ctx.strokeStyle = closed ? "rgba(52,211,153,0.35)" : (finding ? "rgba(244,63,94,0.5)" : (task.state === "running" ? "rgba(56,189,248,0.65)" : "rgba(148,163,184,0.28)"));
          ctx.lineWidth = 1.1;
          ctx.stroke();
          var mr = finding ? 6.2 : 5.4;
          var mKey = task.issueNumber != null ? "issue:" + task.issueNumber : "";
          if (task.issueNumber != null && (selKey === mKey || orbitalHoverKey === mKey)) {
            ctx.beginPath();
            ctx.arc(mx, my, mr + 4, 0, Math.PI * 2);
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = 1.3;
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(mx, my, mr, 0, Math.PI * 2);
          ctx.fillStyle = closed ? "#34D399" : (finding ? "#FB7185" : (task.state === "running" ? "#38BDF8" : "#64748B"));
          ctx.fill();
          if (task.issueNumber != null) {
            targets.push({ selection: { kind: "issue", issueNumber: task.issueNumber, specKey: entry.key }, x: mx, y: my, r: 11, priority: 6 });
          }
        });
      }
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(box.starX, box.starY);
      ctx.lineTo(box.planetX, box.planetY);
      ctx.strokeStyle = entry.status === "done" ? "rgba(52,211,153,0.65)" : (entry.status === "waiting_human" ? "rgba(244,63,94,0.8)" : "rgba(251,191,36,0.72)");
      ctx.lineWidth = 1.7;
      ctx.stroke();
      if (entry.status === "running") {
        var bt = (now * 0.001 + box.index * 0.13) % 1;
        ctx.beginPath();
        ctx.arc(box.starX + (box.planetX - box.starX) * bt, box.starY + (box.planetY - box.starY) * bt, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
      }
      ctx.restore();
      loops.forEach(function (loop) {
        if (!(loop.loopParentNumber != null && (Number(loop.loopParentNumber) === Number(entry.number) || loop.key === entry.key))) return;
        var lp = positions[loop.key];
        if (!lp) return;
        var ctrlX = (box.planetX + lp.x) * 0.5;
        var ctrlY = Math.min(box.planetY, lp.y) - 20;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(box.planetX, box.planetY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, lp.x, lp.y);
        ctx.strokeStyle = loop.status === "done" ? "rgba(52,211,153,0.65)" : "#FB923C";
        ctx.lineWidth = 1.7;
        if (loop.status === "done" && ctx.setLineDash) ctx.setLineDash([3, 3]);
        ctx.stroke();
        if (ctx.setLineDash) ctx.setLineDash([]);
        ctx.restore();
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, lp.r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = loop.status === "done" ? "#34D399" : "#FB923C";
        ctx.lineWidth = 2;
        ctx.stroke();
        var lGrad = ctx.createRadialGradient(lp.x - 3, lp.y - 3, 1, lp.x, lp.y, lp.r);
        lGrad.addColorStop(0, loop.status === "done" ? "#A7F3D0" : "#FED7AA");
        lGrad.addColorStop(0.7, loop.status === "done" ? "#059669" : "#EA580C");
        lGrad.addColorStop(1, "#090F1C");
        ctx.beginPath();
        ctx.arc(lp.x, lp.y, lp.r, 0, Math.PI * 2);
        ctx.fillStyle = lGrad;
        ctx.fill();
        outlinedText(ctx, loop.status === "done" ? "ok" : "loop", lp.x, lp.y, "#FFFFFF", "700 8.5px monospace");
        targets.push({ selection: { kind: "spec", key: loop.key }, x: lp.x, y: lp.y, r: lp.r + 6, priority: 6 });
        if (st) {
          var loopTasks = taskListForRun(st, loop.run, loop.pipeline).filter(function (task) {
            return task && task.ghType !== "loop-spec";
          });
          if (loopTasks.length) {
            var moonDir = lp.moonDir || (box.side === "left" ? -1 : 1);
            var moonX = lp.x + moonDir * 25;
            var maxHalfSpan = Math.min(18, Math.max(6, ((lp.gapY || 32) - 10) / 2));
            var moonSpan = loopTasks.length > 1 ? Math.min(maxHalfSpan * 2, (loopTasks.length - 1) * 9) : 0;
            var moonTop = lp.y - moonSpan * 0.5;
            loopTasks.forEach(function (task, mi) {
              var frac = loopTasks.length === 1 ? 0.5 : mi / Math.max(1, loopTasks.length - 1);
              var my = moonTop + frac * moonSpan;
              var mClosed = task.state === "done" || task.state === "closed" || task.ghState === "closed";
              var mFinding = /review|security/.test(String(task.ghType || "") + " " + String(task.title || ""));
              ctx.beginPath();
              ctx.moveTo(lp.x, lp.y);
              ctx.lineTo(moonX, my);
              ctx.strokeStyle = mClosed ? "rgba(52,211,153,0.42)" : (mFinding ? "rgba(244,63,94,0.5)" : (task.state === "running" ? "rgba(56,189,248,0.6)" : "rgba(148,163,184,0.26)"));
              ctx.lineWidth = 0.9;
              ctx.stroke();
              var mr = mFinding ? 3.9 : 3.3;
              var mKey = task.issueNumber != null ? "issue:" + task.issueNumber : "";
              if (task.issueNumber != null && (selKey === mKey || orbitalHoverKey === mKey)) {
                ctx.beginPath();
                ctx.arc(moonX, my, mr + 3, 0, Math.PI * 2);
                ctx.strokeStyle = "#FFFFFF";
                ctx.lineWidth = 1.1;
                ctx.stroke();
              }
              ctx.beginPath();
              ctx.arc(moonX, my, mr, 0, Math.PI * 2);
              ctx.fillStyle = mClosed ? "#34D399" : (mFinding ? "#FB7185" : (task.state === "running" ? "#38BDF8" : "#64748B"));
              ctx.fill();
              if (task.issueNumber != null) {
                targets.push({ selection: { kind: "issue", issueNumber: task.issueNumber, specKey: loop.key }, x: moonX, y: my, r: 9, priority: 7 });
              }
            });
          }
        }
      });
      var totalProg = entry.status === "done" ? 1 : Math.max(0, Math.min(1, entry.progress || 0));
      var outerR = box.planetR + 7.5;
      var innerR = box.planetR + 12.5;
      ctx.beginPath();
      ctx.arc(box.planetX, box.planetY, outerR, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(30,41,59,0.9)";
      ctx.lineWidth = 4.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(box.planetX, box.planetY, outerR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * totalProg);
      ctx.strokeStyle = acc.ring;
      ctx.lineWidth = 4.8;
      ctx.lineCap = "round";
      ctx.stroke();
      if (entry.status !== "done") {
        ctx.beginPath();
        ctx.arc(box.planetX, box.planetY, innerR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.05, totalProg));
        ctx.strokeStyle = "#E0F2FE";
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      var pGrad = ctx.createRadialGradient(box.planetX - box.planetR * 0.3, box.planetY - box.planetR * 0.3, 2, box.planetX, box.planetY, box.planetR);
      pGrad.addColorStop(0, entry.color || "#60A5FA");
      pGrad.addColorStop(0.62, entry.color || "#60A5FA");
      pGrad.addColorStop(1, "#090F1C");
      ctx.beginPath();
      ctx.arc(box.planetX, box.planetY, box.planetR, 0, Math.PI * 2);
      ctx.fillStyle = pGrad;
      ctx.fill();
      outlinedText(ctx, entry.number != null ? "#" + entry.number : ((entry.run && entry.run.opKey) || "#"), box.planetX, box.planetY, "#FFFFFF", "700 11.5px monospace");
      var orchAgent = st
        ? (findAgentForRun(st, entry.run) || (entry.orchestrator ? (findAgentByPane(st, entry.orchestrator.paneId) || entry.orchestrator) : null))
        : null;
      var sunSel = orchAgent && orchAgent.paneId ? selectionKey({ kind: "pane", paneId: orchAgent.paneId }) : "";
      var pulse = entry.status === "done" ? 1 : 1 + Math.sin(now * 0.003) * 0.08;
      var halo = ctx.createRadialGradient(box.starX, box.starY, box.starR * 0.2, box.starX, box.starY, box.starR * 2.8 * pulse);
      halo.addColorStop(0, entry.status === "done" ? "rgba(52,211,153,0.45)" : (entry.status === "waiting_human" || entry.status === "failed" ? "rgba(244,63,94,0.45)" : "rgba(251,191,36,0.4)"));
      halo.addColorStop(0.55, "rgba(15,23,42,0.08)");
      halo.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(box.starX, box.starY, box.starR * 2.8 * pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(box.starX, box.starY);
      ctx.rotate(entry.status === "done" ? 0.2 : now * 0.0005);
      for (var ri = 0; ri < 8; ri += 1) {
        var ang = (ri * Math.PI * 2) / 8;
        var isLong = ri % 2 === 0;
        var len = box.starR * (isLong ? 1.7 : 1.34) * pulse;
        var spread = isLong ? 0.22 : 0.14;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang - spread) * box.starR * 0.65, Math.sin(ang - spread) * box.starR * 0.65);
        ctx.lineTo(Math.cos(ang) * len, Math.sin(ang) * len);
        ctx.lineTo(Math.cos(ang + spread) * box.starR * 0.65, Math.sin(ang + spread) * box.starR * 0.65);
        ctx.closePath();
        ctx.fillStyle = entry.status === "done" ? "#6EE7B7" : "#FBBF24";
        ctx.globalAlpha = isLong ? 0.9 : 0.58;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      ctx.beginPath();
      ctx.arc(box.starX, box.starY, box.starR, 0, Math.PI * 2);
      ctx.fillStyle = entry.status === "done" ? "#A7F3D0" : "#FDE68A";
      ctx.fill();
      if (sunSel && (selKey === sunSel || orbitalHoverKey === sunSel)) {
        ctx.beginPath();
        ctx.arc(box.starX, box.starY, box.starR + 8, 0, Math.PI * 2);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      outlinedText(ctx, "Orch.", box.starX, box.starY + box.starR + 14, "#FDE68A", "600 9.5px monospace");
      if (orchAgent && orchAgent.paneId) {
        targets.push({ selection: { kind: "pane", paneId: orchAgent.paneId }, x: box.starX, y: box.starY, r: box.starR + 10, priority: 5 });
      }
      var shortTitle = String(entry.title || "").length > 26 ? String(entry.title).slice(0, 26) + "\\u2026" : String(entry.title || "");
      var stageText = entry.status === "waiting_human" ? "GATE / BLOCKED" : entry.stage;
      outlinedText(ctx, shortTitle, box.x + box.w * 0.5, box.y + box.h - 28, "#F8FAFC", "600 10.5px sans-serif");
      outlinedText(ctx, (entry.status === "done" ? "Closed" : Math.round(totalProg * 100) + "%") + " \\u00B7 " + stageText, box.x + box.w * 0.5, box.y + box.h - 13, acc.ring, "600 9.5px monospace");
      targets.push({ selection: { kind: "spec", key: entry.key }, x: box.planetX, y: box.planetY, r: outerR + 8, priority: 4 });
    });
    function drawBlackHole(senior, bx, by) {
      var horizonR = 30;
      var sStatus = st ? seniorStatus(st, senior) : "idle";
      var sKey = selectionKey({ kind: "senior", paneId: senior ? senior.paneId : "" });
      var lens = ctx.createRadialGradient(bx, by, horizonR * 0.85, bx, by, horizonR * 3.0);
      lens.addColorStop(0, sStatus === "waiting_human" ? "rgba(244,63,94,0.44)" : (sStatus === "running" ? "rgba(251,191,36,0.38)" : "rgba(56,189,248,0.24)"));
      lens.addColorStop(0.5, "rgba(234,88,12,0.12)");
      lens.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = lens;
      ctx.beginPath();
      ctx.arc(bx, by, horizonR * 3.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(-0.22);
      ctx.beginPath();
      ctx.ellipse(0, 0, horizonR * 2.15, horizonR * 0.62, 0, Math.PI, Math.PI * 2);
      var backGrad = ctx.createLinearGradient(-horizonR * 2.1, 0, horizonR * 2.1, 0);
      backGrad.addColorStop(0, "rgba(234,88,12,0.2)");
      backGrad.addColorStop(0.35, "#F59E0B");
      backGrad.addColorStop(0.5, "#FEF3C7");
      backGrad.addColorStop(0.68, "#F97316");
      backGrad.addColorStop(1, "rgba(234,88,12,0.2)");
      ctx.strokeStyle = backGrad;
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(bx, by, horizonR, 0, Math.PI * 2);
      ctx.fillStyle = "#020408";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(bx, by, horizonR + 1.5, 0, Math.PI * 2);
      ctx.strokeStyle = sStatus === "waiting_human" ? "#FDA4AF" : (sStatus === "running" ? "#FDE68A" : "#7DD3FC");
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(-0.22);
      ctx.beginPath();
      ctx.ellipse(0, 0, horizonR * 2.2, horizonR * 0.62, 0, 0.05, Math.PI - 0.05);
      var frontGrad = ctx.createLinearGradient(-horizonR * 2.2, 0, horizonR * 2.2, 0);
      frontGrad.addColorStop(0, "rgba(234,88,12,0.15)");
      frontGrad.addColorStop(0.3, "#FB923C");
      frontGrad.addColorStop(0.5, "#FEF9C3");
      frontGrad.addColorStop(0.72, "#F59E0B");
      frontGrad.addColorStop(1, "rgba(234,88,12,0.15)");
      ctx.strokeStyle = frontGrad;
      ctx.lineWidth = 6.5;
      ctx.stroke();
      ctx.restore();
      if (selKey === sKey || orbitalHoverKey === sKey) {
        ctx.beginPath();
        ctx.arc(bx, by, horizonR + 17, 0, Math.PI * 2);
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      outlinedText(ctx, "SENIOR", bx, by, "#FDE68A", "700 10.5px monospace");
      var label = !senior
        ? "No Senior"
        : (sStatus === "waiting_human" ? "Black hole \\u00B7 gate!" : "Black hole");
      outlinedText(ctx, label, bx, by + horizonR + 25, sStatus === "waiting_human" ? "#FDA4AF" : "#FDE68A", "600 10.5px sans-serif");
      targets.push({ selection: { kind: "senior", paneId: senior ? senior.paneId || null : null }, x: bx, y: by, r: horizonR + 18, priority: 2 });
    }
    layouts.forEach(function (layout) {
      drawBlackHole(layout.universe.senior, layout.cx, layout.cy);
    });
    orbitalHits = targets;
    ctx.restore();
    if (!boxes.length) {
      outlinedText(ctx, "No active specs yet \\u2014 run /factory in any Herdr pane and each spec opens its own Herdr space", W * 0.5, H - 26, "#94A3B8", "500 11px sans-serif");
    }
    if (orbitalZoom > 1.0001) {
      outlinedText(ctx, "scroll: zoom \\u00B7 double-click: fit", W - 14, H - 14, "#94A3B8", "500 9.5px monospace", "right");
    }
  }
  function findOrbitalHit(clientX, clientY) {
    var canvas = document.getElementById("orbital-canvas");
    if (!canvas) return null;
    var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: canvas.clientWidth || 1, height: canvas.clientHeight || 1 };
    var cssW = canvas.clientWidth || rect.width || 1;
    var cssH = canvas.clientHeight || rect.height || 1;
    var sx = (clientX - rect.left) * (rect.width ? cssW / rect.width : 1);
    var sy = (clientY - rect.top) * (rect.height ? cssH / rect.height : 1);
    var camScale = orbitalCam && orbitalCam.scale ? orbitalCam.scale : 1;
    var x = (sx - (orbitalCam ? orbitalCam.tx : 0)) / camScale;
    var y = (sy - (orbitalCam ? orbitalCam.ty : 0)) / camScale;
    var best = null;
    for (var i = 0; i < orbitalHits.length; i += 1) {
      var t = orbitalHits[i];
      var dx = x - t.x;
      var dy = y - t.y;
      if (dx * dx + dy * dy <= t.r * t.r) {
        if (!best || t.priority > best.priority) best = t;
      }
    }
    return best;
  }
  function onCanvasWheel(ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var canvas = document.getElementById("orbital-canvas");
    if (!canvas || !orbitalCam || !orbitalCam.scale) return;
    var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: canvas.clientWidth || 1, height: canvas.clientHeight || 1 };
    var cssW = canvas.clientWidth || rect.width || 1;
    var cssH = canvas.clientHeight || rect.height || 1;
    var sx = (ev.clientX - rect.left) * (rect.width ? cssW / rect.width : 1);
    var sy = (ev.clientY - rect.top) * (rect.height ? cssH / rect.height : 1);
    var delta = Number(ev.deltaY || 0);
    if (!delta) return;
    var nextZoom = orbitalZoom * Math.exp(-delta * 0.0015);
    nextZoom = Math.max(1, Math.min(8, nextZoom));
    if (Math.abs(nextZoom - orbitalZoom) < 0.0001) return;
    var oldScale = orbitalCam.scale;
    var worldX = (sx - orbitalCam.tx) / oldScale;
    var worldY = (sy - orbitalCam.ty) / oldScale;
    orbitalZoom = nextZoom;
    if (orbitalZoom <= 1.0001) {
      orbitalZoom = 1;
      orbitalFocusX = orbitalCam.sceneCenterX;
      orbitalFocusY = orbitalCam.sceneCenterY;
    } else {
      var newScale = orbitalCam.fit * orbitalZoom;
      orbitalFocusX = worldX - (sx - cssW * 0.5) / newScale;
      orbitalFocusY = worldY - (sy - cssH * 0.5) / newScale;
    }
    drawOrbital(lastState);
  }
  function resetOrbitalZoom() {
    orbitalZoom = 1;
    if (orbitalCam) {
      orbitalFocusX = orbitalCam.sceneCenterX || 0;
      orbitalFocusY = orbitalCam.sceneCenterY || 0;
    }
    drawOrbital(lastState);
  }
  function onCanvasClick(ev) {
    var hit = findOrbitalHit(ev.clientX, ev.clientY);
    if (hit) select(hit.selection);
  }
  function onCanvasMove(ev) {
    var hit = findOrbitalHit(ev.clientX, ev.clientY);
    var canvas = document.getElementById("orbital-canvas");
    if (!hit) {
      orbitalHoverKey = "";
      if (canvas && canvas.style) canvas.style.cursor = "default";
      return;
    }
    orbitalHoverKey = selectionKey(hit.selection);
    if (canvas && canvas.style) canvas.style.cursor = "pointer";
    drawOrbital(lastState);
  }
  function onInspectorClick(ev) {
    var el = ev.target;
    while (el && el !== document.body) {
      if (el.getAttribute && el.getAttribute("data-issue") != null && el.getAttribute("data-issue") !== "") {
        selectIssue(Number(el.getAttribute("data-issue")), el.getAttribute("data-spec") || "");
        return;
      }
      if (el.getAttribute && el.getAttribute("data-spec")) {
        selectSpec(el.getAttribute("data-spec"));
        return;
      }
      if (el.getAttribute && el.getAttribute("data-pane")) {
        selectPane(el.getAttribute("data-pane"));
        return;
      }
      el = el.parentElement;
    }
  }
  function startOrbitalLoop() {
    var canvas = (typeof document !== "undefined" && document.getElementById) ? document.getElementById("orbital-canvas") : null;
    if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("click", onInspectorClick);
    if (!canvas || !canvas.addEventListener) return;
    canvas.addEventListener("click", onCanvasClick);
    canvas.addEventListener("mousemove", onCanvasMove);
    canvas.addEventListener("wheel", onCanvasWheel, { passive: false });
    canvas.addEventListener("dblclick", function (ev) { if (ev && ev.preventDefault) ev.preventDefault(); resetOrbitalZoom(); });
    canvas.addEventListener("mouseleave", function () { orbitalHoverKey = ""; if (canvas.style) canvas.style.cursor = "default"; drawOrbital(lastState); });
    if (typeof requestAnimationFrame !== "function") return;
    function tick(ts) {
      orbitalVisualTime += 0.016;
      orbitalLastTs = ts || 0;
      if (lastState) drawOrbital(lastState);
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  function render(state) {
    state = state || {};
    lastState = state;
    orbitalState = state;
    var updatedEl = document.getElementById("updated");
    if (updatedEl) updatedEl.textContent = "updated " + timeText(state.generatedAt);
    var opLink = document.getElementById("op-link");
    if (opLink && state.openproject && state.openproject.baseUrl) opLink.href = state.openproject.baseUrl;
    var opUserEl = document.getElementById("op-user");
    if (opUserEl) {
      var opUser = state.openproject && state.openproject.user;
      var opUserLabel = opUser && (opUser.login || opUser.name);
      opUserEl.textContent = opUserLabel ? "OpenProject user:" + opUserLabel : "";
    }
    var warnings = state.warnings || [];
    var warningsEl = document.getElementById("warnings");
    if (warningsEl) warningsEl.innerHTML = warnings.length
      ? '<div class="card small warn">' + warnings.map(esc).join("<br>") + '</div>'
      : "";
    renderSummary(state);
    drawOrbital(state);
    renderInspector(state);
    renderBoards(state);
    renderProjects(state);
  }
  function setConn(live, text) {
    var dot = document.getElementById("conn-dot");
    if (dot) dot.className = "dot" + (live ? " live" : "");
    var connText = document.getElementById("conn-text");
    if (connText) connText.textContent = text;
  }
  function start() {
    startOrbitalLoop();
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
  port = Number(process.env.FACTORY_LIVE_PORT || 18322),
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
  const githubCache = new Map();
  let latest = {
    ok: false,
    active: false,
    generatedAt: now().toISOString(),
    liveUrl: null,
    pipelineStages: PIPELINE_STAGES,
    specPipelines: [],
    projects: [],
    runs: [],
    agents: [],
    warnings: [],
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
        githubCache,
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

    if (url.pathname === "/docs" || url.pathname === "/docs/") {
      const html = renderDocsHtml();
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

function parseIntOpt(value) {
  return value ? Number.parseInt(value, 10) : undefined;
}

export async function runLiveCli(argv = process.argv.slice(2), deps = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      port: { type: "string" },
      host: { type: "string" },
      "state-dir": { type: "string" },
      interval: { type: "string" },
      "no-model-detect": { type: "boolean" },
    },
    strict: true,
  });

  const server = await startLiveServer({
    port: parseIntOpt(values.port) ?? Number(process.env.FACTORY_LIVE_PORT || 18322),
    ...(values.host ? { host: values.host } : {}),
    ...(values["state-dir"] ? { stateDir: values["state-dir"] } : {}),
    ...(values.interval ? { pollIntervalMs: parseIntOpt(values.interval) } : {}),
    ...(values["no-model-detect"] ? { detectModels: false } : {}),
    ...deps,
  });

  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        url: server.url,
        message: "Software Factory live panel is running. Press Ctrl+C to stop.",
      },
      null,
      2
    )}\n`
  );

  return new Promise((resolve) => {
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await server.close().catch(() => {});
      resolve({ ok: true, stopped: true });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    const resolvedArg = realpathSync(path.resolve(process.argv[1]));
    const resolvedMeta = realpathSync(fileURLToPath(import.meta.url));
    return resolvedArg === resolvedMeta;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
})();

if (isEntrypoint) {
  runLiveCli().catch((err) => {
    process.stderr.write(`${err?.message ?? String(err)}\n`);
    process.exitCode = 1;
  });
}
