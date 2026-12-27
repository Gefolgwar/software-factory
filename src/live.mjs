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
  if (!repo || !repo.includes("/")) return { stats: null, openIssues: [], issuesByNumber: new Map() };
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
  const issueFields =
    "number title state url body labels(first: 20) { nodes { name } } parent { number title state url } blockedBy(first: 20) { nodes { number state } }";
  const extraAliases = uniqueExtras
    .slice(0, 60)
    .map((num) => `i${num}: issue(number: ${num}) { ${issueFields} }`)
    .join(" ");
  const query = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { nameWithOwner url openIssues: issues(states: OPEN, first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount nodes { ${issueFields} } } closedIssues: issues(states: CLOSED) { totalCount } openPrs: pullRequests(states: OPEN) { totalCount } mergedPrs: pullRequests(states: MERGED) { totalCount } ${extraAliases} } }`;

  const normalizeIssueNode = (node) => {
    if (!node || node.number == null) return null;
    const labels = (node.labels?.nodes || []).map((l) => l?.name).filter(Boolean);
    const openBlockers = (node.blockedBy?.nodes || [])
      .filter((b) => String(b?.state || "").toUpperCase() !== "CLOSED")
      .map((b) => Number(b.number));
    const parent = node.parent && node.parent.number != null
      ? {
          number: Number(node.parent.number),
          title: node.parent.title || "",
          state: String(node.parent.state || "OPEN").toLowerCase(),
          url: node.parent.url || null,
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

  let value = { stats: null, openIssues: [], hasOpenIssueNodes: false, issuesByNumber: new Map() };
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
        const hasOpenIssueNodes = Array.isArray(repoData.openIssues?.nodes);
        for (const node of repoData.openIssues?.nodes ?? []) {
          const item = normalizeIssueNode(node);
          if (!item) continue;
          issuesByNumber.set(item.number, item);
          openIssues.push(item);
        }
        for (const num of uniqueExtras) {
          const item = normalizeIssueNode(repoData[`i${num}`]);
          if (item) {
            issuesByNumber.set(item.number, item);
          }
        }
        value = { stats, openIssues, hasOpenIssueNodes, issuesByNumber };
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
          loopParentNumber: issue.parent ?? null,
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

  const specPipelines = [];
  const seenPipelineSpecs = new Set();
  const pipelineKey = (projectId, specNumber, opKey) =>
    `${projectId || ""}|${specNumber != null ? `gh:${specNumber}` : opKey ? `op:${opKey}` : ""}`;
  for (const project of projects) {
    for (const entry of project.specPipelines || []) {
      const key = pipelineKey(project.identifier, entry.spec?.number, entry.spec?.opKey);
      if (seenPipelineSpecs.has(key)) continue;
      seenPipelineSpecs.add(key);
      specPipelines.push(entry);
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
    );
  }
  specPipelines.sort((a, b) => {
    const pCmp = String(a.project?.name || "").localeCompare(String(b.project?.name || ""));
    if (pCmp !== 0) return pCmp;
    return (Number(b.spec?.number) || 0) - (Number(a.spec?.number) || 0);
  });

  return {
    ok: true,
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
  :root { color-scheme: dark; --bg:#0b1020; --panel:#141b31; --panel2:#1b2440; --text:#e8edf9; --muted:#8e9bb8; --line:#2a3557; --accent:#6ea8fe; --ok:#43d19e; --warn:#f7b955; --bad:#ff6b81; }
  * { box-sizing: border-box; }
  body { margin:0; background:radial-gradient(1200px 600px at 20% -10%, #1b2a55 0%, var(--bg) 60%); color:var(--text); font:14px/1.45 "Segoe UI", system-ui, -apple-system, sans-serif; }
  a { color:var(--accent); text-decoration:none; }
  a:hover { text-decoration:underline; }
  header { position:sticky; top:0; z-index:10; backdrop-filter:blur(10px); background:rgba(11,16,32,.82); border-bottom:1px solid var(--line); padding:14px 22px; display:flex; gap:18px; align-items:center; flex-wrap:wrap; }
  h1 { font-size:18px; margin:0; letter-spacing:.2px; }
  h2 { font-size:15px; margin:22px 0 10px; color:#c8d4ee; text-transform:uppercase; letter-spacing:.12em; }
  .tabs { display:flex; gap:4px; background:rgba(142,155,184,.1); border:1px solid var(--line); border-radius:10px; padding:3px; }
  .tabs a { padding:5px 12px; border-radius:8px; color:var(--muted); font-size:13px; }
  .tabs a:hover { text-decoration:none; color:var(--text); }
  .tabs a.active { background:var(--panel2); color:var(--text); }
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
  .card-head h3 { overflow-wrap:anywhere; }
  .run-layout { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:14px; align-items:stretch; }
  .run-panel { display:flex; flex-direction:column; min-width:0; max-height:calc(100vh - 170px); }
  .run-tree { margin-top:4px; overflow:auto; flex:1; }
  .tree-node { margin:6px 0; }
  .tree-children { margin-left:9px; padding-left:13px; border-left:1px solid rgba(42,53,87,.9); }
  .tree-row { padding:7px 9px; border:1px solid var(--line); border-radius:10px; background:rgba(20,27,49,.55); }
  .tree-row.project-row { border-color:rgba(142,155,184,.4); }
  .tree-row.spec-row { border-color:rgba(110,168,254,.4); background:rgba(110,168,254,.07); }
  .tree-row.orchestrator { border-color:rgba(110,168,254,.55); background:rgba(110,168,254,.1); box-shadow:inset 3px 0 0 var(--accent); }
  .tree-title { font-size:13px; line-height:1.4; overflow-wrap:anywhere; }
  .tree-meta { margin-top:5px; display:flex; gap:7px; align-items:center; flex-wrap:wrap; }
  .tree-meta .small { min-width:0; overflow-wrap:anywhere; }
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
  .boards { display:flex; flex-direction:column; gap:14px; }
  .board-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
  .board-head h3 { margin:0; font-size:15px; }
  .board-filters { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .board-filter { appearance:none; border:1px solid var(--line); background:rgba(142,155,184,.08); color:var(--muted); border-radius:999px; padding:3px 10px; font:inherit; font-size:12px; cursor:pointer; }
  .board-filter:hover { color:var(--text); border-color:rgba(110,168,254,.5); }
  .board-filter.active { background:rgba(110,168,254,.18); color:#dce9ff; border-color:rgba(110,168,254,.55); font-weight:600; }
  .board-proj { font-size:11px; font-weight:600; padding:1px 7px; border-radius:999px; border:1px solid rgba(110,168,254,.38); background:rgba(110,168,254,.12); color:#bcd7ff; white-space:nowrap; }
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
  .spec-pipeline { display:flex; flex-direction:column; gap:10px; }
  .pipeline-list { display:grid; grid-template-columns:repeat(auto-fit, minmax(430px, 1fr)); gap:12px; align-items:start; }
  .pipeline-item { background:rgba(11,16,32,.48); border:1px solid var(--line); border-radius:12px; padding:12px 14px; }
  .pipeline-head { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin-bottom:10px; }
  .pipeline-title { font-size:13.5px; font-weight:600; overflow-wrap:anywhere; }
  .pipeline-flow { display:grid; grid-template-columns:minmax(235px, 310px) minmax(150px, 1fr); align-items:stretch; column-gap:0; }
  .pipeline-row { grid-column:1; display:flex; flex-direction:column; align-items:stretch; }
  .stage-step { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 10px; border-radius:9px; font-size:12px; border:1px solid var(--line); line-height:1.25; white-space:nowrap; }
  .stage-step-main { display:inline-flex; align-items:center; gap:6px; min-width:0; }
  .stage-done { background:rgba(67,209,158,.12); border-color:rgba(67,209,158,.38); color:#8ff0c9; }
  .stage-current { background:rgba(110,168,254,.2); border-color:rgba(110,168,254,.65); color:#dce9ff; font-weight:600; box-shadow:0 0 0 1px rgba(110,168,254,.22); }
  .stage-blocked { background:rgba(255,107,129,.16); border-color:rgba(255,107,129,.55); color:#ff9aa9; font-weight:600; }
  .stage-pending { background:rgba(142,155,184,.06); border-color:rgba(42,53,87,.8); color:var(--muted); }
  .stage-group { border-radius:10px; padding:8px 10px; border:1px solid var(--line); display:flex; flex-direction:column; }
  .stage-group-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:11.5px; font-weight:600; letter-spacing:.02em; text-transform:uppercase; margin-bottom:6px; }
  .stage-sublist { display:flex; flex-direction:column; align-items:stretch; }
  .stage-substep { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:4px 9px; border-radius:7px; font-size:11.5px; border:1px solid var(--line); line-height:1.25; white-space:nowrap; }
  .stage-v-arrow { display:flex; align-items:center; justify-content:center; gap:6px; height:14px; color:var(--muted); font-size:11px; line-height:1; user-select:none; }
  .stage-v-arrow.stage-sub-arrow { height:11px; font-size:10px; }
  .stage-v-arrow.stage-branch-arrow { height:20px; }
  .stage-arrow-taken { color:#43d19e; font-weight:700; }
  .stage-arrow-paused { opacity:.42; }
  .stage-edge-tag { font-size:10px; padding:0 6px; border-radius:999px; border:1px solid currentColor; opacity:.9; }
  .stage-meta { font-size:11px; padding:0 6px; border-radius:999px; background:rgba(11,16,32,.48); opacity:.92; flex:0 0 auto; }
  .pipeline-loop-col { grid-column:2; grid-row:1 / 8; position:relative; min-height:0; }
  .pipeline-loop-track { position:absolute; left:0; top:14px; bottom:74px; width:30px; border-top:2px dashed rgba(142,155,184,.45); border-right:2px dashed rgba(142,155,184,.45); border-bottom:2px dashed rgba(142,155,184,.45); border-radius:0 12px 12px 0; color:var(--muted); }
  .pipeline-loop-track::before { content:"◀"; position:absolute; left:-5px; top:-8px; font-size:10px; line-height:1; color:inherit; }
  .pipeline-loop-track.loop-active { border-style:solid; border-color:#f7b955; color:#f7b955; }
  .pipeline-loop-track.loop-done { border-style:solid; border-color:rgba(67,209,158,.65); color:#8ff0c9; }
  .pipeline-loop-track.loop-skipped { opacity:.42; }
  .pipeline-loop-label { position:absolute; left:36px; top:50%; transform:translateY(-50%); padding:3px 9px; border-radius:999px; font-size:11px; background:#121931; border:1px solid currentColor; white-space:nowrap; display:inline-flex; align-items:center; gap:5px; }
  .pipeline-detail { margin-top:10px; padding-top:8px; border-top:1px solid rgba(42,53,87,.55); display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; color:var(--muted); }
  @media (max-width:900px) { .run-layout { grid-template-columns:1fr; } }
  @media (max-width:640px) { .grid { grid-template-columns:1fr; } main { padding:12px; } header { padding:12px; } }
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
  <div class="summary" id="summary"></div>
  <div id="warnings"></div>
  <h2>Runs</h2>
  <div class="run-layout">
    <section class="card run-panel">
      <div class="card-head"><h3>Projects &amp; issues</h3></div>
      <div class="run-tree" id="run-projects"><div class="empty">Loading...</div></div>
    </section>
    <section class="card run-panel">
      <div class="card-head"><h3>Orchestrators &amp; subagents</h3></div>
      <div class="run-tree" id="run-agents"><div class="empty">Loading...</div></div>
    </section>
  </div>
  <h2>Herdr agents</h2>
  <div class="card scroll" id="agents"><div class="empty">Loading...</div></div>
  <h2>Spec pipeline</h2>
  <div class="spec-pipeline" id="spec-pipeline"><div class="empty">Loading...</div></div>
  <h2>OpenProject boards</h2>
  <div class="boards" id="boards"><div class="empty">Loading...</div></div>
  <h2>OpenProject projects</h2>
  <div class="grid" id="projects"><div class="empty">Loading...</div></div>
</main>
<script>
  var stateLabels = {
    running: "running", queued: "queued", waiting_agent: "waiting for agent",
    waiting_dependency: "waiting for dependency", waiting_human: "waiting for human",
    retrying: "retrying", done: "done", failed: "failed", stopped: "stopped", blocked: "blocked", unknown: "unknown"
  };
  var stageLabels = {
    preflight: "preflight", classify: "classify", explore: "explore", grilling: "grilling",
    spec: "spec", "to-tickets": "to-tickets", decompose: "to-tickets", plan: "spec + tickets",
    awaiting_approval: "approval gate", resume: "resume", implement: "implement", execute: "execute",
    verify: "verify", quality: "quality", review: "review", architecture: "improve-codebase-architecture",
    "improve-codebase-architecture": "improve-codebase-architecture", "loop-spec": "loop-spec",
    security: "security", docs: "docs", finalize: "finalize + graphify . update", done: "done", failed: "failed", unknown: "-"
  };
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  }
  function stateClass(state) {
    if (state === "running") return "b-running";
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
    return order.map(function (key) { return latest[key]; });
  }
  function renderSummary(state) {
    var runs = visibleRuns(state.runs);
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
  function opSubjectText(opKey, subjects, compareTitle) {
    var subject = String((subjects && subjects[opKey]) || "").replace(/^\\s*\\[#\\d+\\]\\s*/, "");
    var cmp = String(compareTitle || "").replace(/^\\s*\\[#\\d+\\]\\s*/, "");
    if (subject && cmp && subject === cmp) return "";
    return subject;
  }
  function findRunForAgent(agent, runs) {
    var i;
    if (agent.orchestratingRunId) {
      for (i = 0; i < runs.length; i += 1) {
        if (runs[i].runId === agent.orchestratingRunId) return runs[i];
      }
    }
    var assignment = agent.assignment;
    if (assignment && assignment.runId) {
      for (i = 0; i < runs.length; i += 1) {
        if (runs[i].runId === assignment.runId) return runs[i];
      }
    }
    for (i = 0; i < runs.length; i += 1) {
      if (isActiveState(runs[i].state) && runs[i].orchestrator && runs[i].orchestrator.paneId === agent.paneId) return runs[i];
    }
    var match = String(agent.title || "").match(/(?:run|spec)\\s*#(\\d+)/i);
    if (match) {
      var number = Number(match[1]);
      for (i = 0; i < runs.length; i += 1) {
        if (runs[i].spec && runs[i].spec.number === number) return runs[i];
      }
    }
    return null;
  }
  function collectSpecIssues(specNumber, specOpKey, allRuns, project) {
    var map = {};
    function add(issue) {
      var key = issue.opKey || (issue.issueNumber != null ? "#" + issue.issueNumber : issue.title || "issue");
      var existing = map[key];
      if (!existing) { map[key] = issue; return; }
      var newer = issue.updatedAt && (!existing.updatedAt || String(issue.updatedAt) >= String(existing.updatedAt));
      if (!newer) return;
      map[key] = {
        issueNumber: issue.issueNumber != null ? issue.issueNumber : existing.issueNumber,
        title: issue.title || existing.title,
        url: issue.url || existing.url,
        opKey: issue.opKey || existing.opKey,
        opUrl: issue.opUrl || existing.opUrl,
        ghType: issue.ghType || existing.ghType,
        ghState: issue.ghState || existing.ghState,
        readyForHuman: Boolean(issue.readyForHuman || existing.readyForHuman),
        state: issue.state || existing.state,
        stage: issue.stage || existing.stage,
        agent: issue.agent || existing.agent,
        detail: issue.detail || existing.detail,
        updatedAt: issue.updatedAt || existing.updatedAt,
      };
    }
    (allRuns || []).forEach(function (run) {
      if (!run.spec || run.spec.number !== specNumber) return;
      (run.tasks || []).forEach(function (task) {
        add({
          issueNumber: task.issueNumber,
          title: task.title,
          url: task.url,
          opKey: task.opKey,
          opUrl: task.opUrl,
          ghType: task.ghType,
          ghState: task.ghState,
          readyForHuman: task.readyForHuman,
          state: task.state,
          stage: task.stage,
          agent: task.agent,
          detail: task.detail,
          updatedAt: task.updatedAt,
        });
      });
    });
    if (project && specOpKey) {
      (project.workPackages || []).forEach(function (wp) {
        if (wp.key !== specOpKey) return;
        (function walk(nodes) {
          (nodes || []).forEach(function (child) {
            if (!map[child.key]) {
              var opClosed = /^(closed|rejected|done|archived)$/i.test(String(child.status || "").trim());
              add({
                issueNumber: child.ghIssue && child.ghIssue.number,
                title: child.subject,
                url: child.ghIssue && child.ghIssue.url,
                opKey: child.key,
                opUrl: child.url,
                ghType: child.ghType,
                ghState: child.ghState,
                readyForHuman: child.readyForHuman,
                state: (child.live && child.live.state) || (opClosed ? "done" : null),
                stage: child.live && child.live.stage,
                agent: child.live && child.live.agent,
                updatedAt: null,
              });
            }
            walk(child.children);
          });
        })(wp.children || []);
      });
    }
    return Object.keys(map).map(function (key) { return map[key]; }).sort(function (a, b) {
      var an = a.issueNumber != null ? Number(a.issueNumber) : 999999;
      var bn = b.issueNumber != null ? Number(b.issueNumber) : 999999;
      if (an !== bn) return an - bn;
      return String(a.opKey || "").localeCompare(String(b.opKey || ""));
    });
  }
  function isRunningAgent(agent) {
    return Boolean(agent) && (agent.status === "working" || Boolean(agent.providerPause));
  }
  function executorHtml(agent) {
    if (!agent) return "";
    var role = agent.role || agentRole(agent);
    var parts = [];
    if (agent.harness) parts.push(esc(agent.harness));
    if (agent.model) parts.push(esc(agent.model + (agent.modelSource === "buffer" ? " (buffer)" : "")));
    return roleBadge(role) +
      (agent.tabLabel ? '<span class="badge b-neutral">tab ' + esc(agent.tabLabel) + '</span>' : '') +
      (agent.paneId ? '<span class="badge b-neutral">pane ' + esc(agent.paneId) + '</span>' : '') +
      (parts.length ? '<span class="agent">' + parts.join(" | ") + '</span>' : '');
  }
  function activeAssignmentForIssue(issue, agents) {
    var i;
    var issueKey = issue.opKey || (issue.issueNumber != null ? "#" + issue.issueNumber : null);
    if (!issueKey) return null;
    for (i = 0; i < (agents || []).length; i += 1) {
      var agent = agents[i];
      if (!isRunningAgent(agent)) continue;
      var a = agent.assignment;
      if (!a || !a.task) continue;
      var aKey = a.task.opKey || (a.task.issueNumber != null ? "#" + a.task.issueNumber : null);
      if (aKey !== issueKey) continue;
      if (a.active || a.state === "retrying") {
        return {
          paneId: agent.paneId,
          tabId: agent.tabId,
          tabLabel: agent.tabLabel,
          harness: agent.harness,
          model: agent.model,
          modelSource: agent.modelSource,
          providerPause: agent.providerPause,
          role: agentRole(agent),
          state: a.state,
          stage: a.stage,
        };
      }
    }
    return null;
  }
  function activeExecutorsForRun(run, agents) {
    var result = [];
    var seen = {};
    var runActive = isActiveState(run.state);
    (agents || []).forEach(function (agent) {
      if (!isRunningAgent(agent) || seen[agent.paneId]) return;
      var isOrch = runActive &&
        agentRole(agent) === "orchestrator" &&
        (agent.orchestratingRunId === run.runId ||
          (!agent.orchestratingRunId && run.orchestrator && run.orchestrator.paneId === agent.paneId));
      var isRunWorker = agent.assignment &&
        agent.assignment.runId === run.runId &&
        !agent.assignment.task &&
        (agent.assignment.active || agent.assignment.state === "retrying");
      if (!isOrch && !isRunWorker) return;
      seen[agent.paneId] = true;
      result.push({
        paneId: agent.paneId,
        tabId: agent.tabId,
        tabLabel: agent.tabLabel,
        harness: agent.harness,
        model: agent.model,
        modelSource: agent.modelSource,
        providerPause: agent.providerPause,
        role: isOrch ? "orchestrator" : agentRole(agent),
      });
    });
    return result;
  }
  function isActiveState(state) {
    return state === "running" || state === "waiting_agent" || state === "waiting_dependency" || state === "queued" || state === "retrying" || state === "waiting_human";
  }
  function isActiveAgent(agent) {
    return agent.status === "working" || Boolean(agent.assignment && agent.assignment.active) || Boolean(agent.providerPause);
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
  function renderRunProjects(state) {
    var el = document.getElementById("run-projects");
    var allRuns = state.runs || [];
    var runs = visibleRuns(allRuns);
    var agents = state.agents || [];
    var subjects = collectOpSubjects(state.projects);
    var projectInfo = {};
    (state.projects || []).forEach(function (project) { projectInfo[project.identifier] = project; });
    var groups = [];
    var byProject = {};
    runs.forEach(function (run) {
      var info = projectInfo[run.project];
      var runExecutors = activeExecutorsForRun(run, agents);
      var runExecHtml = runExecutors.map(executorHtml).join("");
      var runHtml = "";
      if (!run.spec) {
        var activeTasks = (run.tasks || []).map(function (task) {
          var liveAgent = activeAssignmentForIssue(task, agents);
          return liveAgent ? { task: task, liveAgent: liveAgent } : null;
        }).filter(Boolean);
        if (!runExecutors.length && !activeTasks.length) return;
        var taskNodes = activeTasks.map(function (entry) {
          var task = entry.task;
          var liveAgent = entry.liveAgent;
          var opSubject = opSubjectText(task.opKey, subjects, task.title);
          var liveState = liveAgent.state || task.state;
          var liveStage = liveAgent.stage || task.stage;
          return '<div class="tree-node"><div class="tree-row">' +
            '<div class="tree-title">' + issueLink(task.issueNumber, task.title, task.url) + '</div>' +
            '<div class="tree-meta">' +
            opBadge(task.opKey, task.opUrl) +
            typeBadge(task.ghType) +
            ghStateBadge(task.ghState, task.readyForHuman) +
            (opSubject ? '<span class="small muted">' + esc(opSubject) + '</span>' : '') +
            stateBadge(liveState || "unknown") + stageBadge(liveStage) + executorHtml(liveAgent) +
            '</div>' + pauseNotice(liveAgent) +
            '</div></div>';
        }).join("");
        runHtml = '<div class="tree-node"><div class="tree-row">' +
          '<div class="tree-title">' + esc(run.detail || run.stage || run.runId) + '</div>' +
          '<div class="tree-meta">' + stateBadge(run.state) + stageBadge(run.stage) +
          runExecHtml +
          '<span class="small muted">' + esc(run.runId) + '</span></div>' +
          '</div>' + (taskNodes ? '<div class="tree-children">' + taskNodes + '</div>' : '') + '</div>';
      } else {
        var issues = collectSpecIssues(run.spec.number, run.opKey, allRuns, info);
        var activeIssues = issues.map(function (issue) {
          var liveAgent = activeAssignmentForIssue(issue, agents);
          return liveAgent ? { issue: issue, liveAgent: liveAgent } : null;
        }).filter(Boolean);
        if (!runExecutors.length && !activeIssues.length) return;
        var issueNodes = activeIssues.map(function (entry) {
          var issue = entry.issue;
          var liveAgent = entry.liveAgent;
          var opSubject = opSubjectText(issue.opKey, subjects, issue.title);
          var liveState = liveAgent.state || issue.state;
          var liveStage = liveAgent.stage || issue.stage;
          return '<div class="tree-node"><div class="tree-row">' +
            '<div class="tree-title">' + issueLink(issue.issueNumber, issue.title, issue.url) + '</div>' +
            '<div class="tree-meta">' +
            opBadge(issue.opKey, issue.opUrl) +
            typeBadge(issue.ghType) +
            ghStateBadge(issue.ghState, issue.readyForHuman) +
            (opSubject ? '<span class="small muted">' + esc(opSubject) + '</span>' : '') +
            stateBadge(liveState || "unknown") + stageBadge(liveStage) + executorHtml(liveAgent) +
            '</div>' + pauseNotice(liveAgent) +
            '</div></div>';
        }).join("");
        var specSubject = opSubjectText(run.opKey, subjects, run.spec.title);
        runHtml = '<div class="tree-node">' +
          '<div class="tree-row spec-row">' +
          '<div class="tree-title">' + issueLink(run.spec.number, run.spec.title, run.spec.url) + '</div>' +
          '<div class="tree-meta">' +
          opBadge(run.opKey, run.opUrl) +
          typeBadge(run.spec.ghType) +
          ghStateBadge(run.spec.ghState, run.spec.readyForHuman) +
          (specSubject ? '<span class="small muted">' + esc(specSubject) + '</span>' : '') +
          stateBadge(run.state) + stageBadge(run.stage) +
          runExecHtml +
          (run.detail ? '<span class="small muted">' + esc(run.detail) + '</span>' : '') +
          '</div></div>' +
          (issueNodes ? '<div class="tree-children">' + issueNodes + '</div>' : '') +
          '</div>';
      }
      var key = run.project || "no project";
      if (!byProject[key]) { byProject[key] = []; groups.push(key); }
      byProject[key].push(runHtml);
    });
    if (!groups.length) { el.innerHTML = '<div class="empty">No tasks currently running.</div>'; return; }
    el.innerHTML = groups.map(function (projectKey) {
      var info = projectInfo[projectKey];
      var projectTitle = info && info.url
        ? '<a href="' + esc(info.url) + '" target="_blank" rel="noreferrer">' + esc(info.name || projectKey) + '</a>'
        : esc((info && info.name) || projectKey);
      var ghMeta = projectGithubMetaHtml(info);
      return '<div class="tree-node">' +
        '<div class="tree-row project-row">' +
        '<div class="tree-title">' + projectTitle + '</div>' +
        (ghMeta ? '<div class="tree-meta">' + ghMeta + '</div>' : '') +
        '</div>' +
        '<div class="tree-children">' + byProject[projectKey].join("") + '</div>' +
        '</div>';
    }).join("");
  }
  function agentWorkHtml(agent, assignment, run, subjects) {
    var html = [];
    var isOrchestratingRun = agent.role === "orchestrator" && run && run.spec && (!assignment || !assignment.active || assignment.runId !== run.runId);
    if (!isOrchestratingRun && assignment && assignment.task && (assignment.active || assignment.state === "waiting_human" || assignment.state === "retrying")) {
      var task = assignment.task;
      var opKey = task.opKey || (run && run.opKey);
      var opUrl = task.opUrl || (run && run.opUrl);
      var opSubject = opSubjectText(opKey, subjects, task.title);
      html.push('<div class="tree-title" style="margin-top:5px">' + issueLink(task.issueNumber, task.title, task.url) + '</div>');
      html.push('<div class="tree-meta">' +
        opBadge(opKey, opUrl) +
        typeBadge(task.ghType) +
        ghStateBadge(task.ghState, task.readyForHuman) +
        (opSubject ? '<span class="small muted">' + esc(opSubject) + '</span>' : '') +
        (assignment.stage ? stageBadge(assignment.stage) : '') +
        (assignment.state ? stateBadge(assignment.state) : '') +
        '</div>');
    } else if ((agent.role === "orchestrator" || (assignment && assignment.active)) && run && run.spec) {
      var specSubject = opSubjectText(run.opKey, subjects, run.spec.title);
      html.push('<div class="tree-title" style="margin-top:5px">' + issueLink(run.spec.number, run.spec.title, run.spec.url) + '</div>');
      html.push('<div class="tree-meta">' +
        opBadge(run.opKey, run.opUrl) +
        typeBadge(run.spec.ghType) +
        ghStateBadge(run.spec.ghState, run.spec.readyForHuman) +
        (specSubject ? '<span class="small muted">' + esc(specSubject) + '</span>' : '') +
        stateBadge(run.state) + stageBadge(run.stage) +
        '</div>');
    } else if (agent.status === "working" && agent.title) {
      html.push('<div class="tree-title" style="margin-top:5px">' + esc(agent.title) + '</div>');
    } else {
      html.push('<div class="tree-title muted" style="margin-top:5px">idle</div>');
    }
    return html.join("");
  }
  function renderRunAgents(state) {
    var el = document.getElementById("run-agents");
    var agents = state.agents || [];
    if (!agents.length) { el.innerHTML = '<div class="empty">Herdr returned no agents.</div>'; return; }
    var runs = visibleRuns(state.runs);
    var subjects = collectOpSubjects(state.projects);
    var roleOf = {};
    agents.forEach(function (agent) { roleOf[agent.paneId] = agentRole(agent); });
    var orchestrators = agents.filter(function (agent) { return roleOf[agent.paneId] === "orchestrator"; });
    var orchestratorRuns = {};
    orchestrators.forEach(function (agent) { orchestratorRuns[agent.paneId] = findRunForAgent(agent, runs); });
    var children = {};
    agents.forEach(function (agent) { children[agent.paneId] = []; });
    var parentOf = {};
    agents.forEach(function (agent) {
      if (roleOf[agent.paneId] === "orchestrator") return;
      if (!isActiveAgent(agent)) return;
      var parent = null;
      var runId = agent.assignment && agent.assignment.runId;
      var i;
      if (runId) {
        for (i = 0; i < orchestrators.length; i += 1) {
          var oRun = orchestratorRuns[orchestrators[i].paneId];
          if (oRun && oRun.runId === runId) { parent = orchestrators[i]; break; }
        }
      }
      if (!parent && agent.workspaceId) {
        for (i = 0; i < orchestrators.length; i += 1) {
          if (orchestrators[i].workspaceId === agent.workspaceId) { parent = orchestrators[i]; break; }
        }
      }
      if (parent) {
        children[parent.paneId].push(agent);
        parentOf[agent.paneId] = parent.paneId;
      }
    });
    var rank = { orchestrator: 0, worker: 1 };
    function nodeRank(agent) {
      var role = roleOf[agent.paneId];
      var active = isActiveAgent(agent);
      return (rank[role] == null ? 3 : rank[role]) * 10 + (active ? 0 : 1);
    }
    function sortAgents(list) {
      return list.slice().sort(function (a, b) {
        var ra = nodeRank(a);
        var rb = nodeRank(b);
        if (ra !== rb) return ra - rb;
        return String(a.paneId || "").localeCompare(String(b.paneId || ""));
      });
    }
    function renderNode(agent) {
      var role = roleOf[agent.paneId];
      var run = orchestratorRuns[agent.paneId] || findRunForAgent(agent, runs);
      var model = agent.model
        ? esc(agent.model) + (agent.modelSource === "buffer" ? ' <span class="muted">(buffer)</span>' : '')
        : '<span class="muted">unknown model</span>';
      var kids = sortAgents(children[agent.paneId] || []);
      var kidsHtml = kids.length ? '<div class="tree-children">' + kids.map(renderNode).join("") + '</div>' : "";
      return '<div class="tree-node">' +
        '<div class="tree-row' + (role === "orchestrator" ? " orchestrator" : "") + '">' +
        '<div class="tree-meta">' + roleBadge(role) + agentStateBadge(agent) +
        '<span class="agent">' + agentPaneHtml(agent) + '</span>' +
        '<span class="badge b-neutral">' + esc(agent.harness || "-") + '</span>' +
        '<span class="small">' + model + '</span>' +
        (agent.workspaceLabel || agent.workspaceId ? '<span class="small muted">' + esc(agent.workspaceLabel || agent.workspaceId) + '</span>' : '') +
        '</div>' +
        pauseNotice(agent) +
        agentWorkHtml(agent, agent.assignment, run, subjects) +
        '</div>' + kidsHtml + '</div>';
    }
    var roots = sortAgents(agents.filter(function (agent) {
      var role = roleOf[agent.paneId];
      if (role === "orchestrator") {
        var oRun = orchestratorRuns[agent.paneId];
        var runActive = oRun && isActiveState(oRun.state);
        return isActiveAgent(agent) || runActive || (children[agent.paneId] && children[agent.paneId].length > 0);
      }
      return !parentOf[agent.paneId] && isActiveAgent(agent);
    }));
    if (!roots.length) { el.innerHTML = '<div class="empty">No active orchestrators or subagents.</div>'; return; }
    el.innerHTML = roots.map(renderNode).join("");
  }
  function renderAgents(state) {
    var agents = state.agents || [];
    var el = document.getElementById("agents");
    if (!agents.length) { el.innerHTML = '<div class="empty">Herdr returned no agents.</div>'; return; }
    var rows = agents.map(function (agent) {
      var a = agent.assignment;
      var t = a && a.task;
      var taskHtml = t
        ? issueLink(t.issueNumber, t.title, t.url) +
          (t.opKey ? " " + opBadge(t.opKey, t.opUrl) : "") +
          (t.ghType ? " " + typeBadge(t.ghType) : "")
        : "";
      return '<tr><td class="mono">' + agentPaneHtml(agent) + '</td>' +
        '<td>' + esc(agent.workspaceLabel || agent.workspaceId || "-") + '</td>' +
        '<td>' + esc(agent.harness || "-") + '</td>' +
        '<td>' + esc(agent.model || "-") + (agent.modelSource === "buffer" ? ' <span class="muted small">(buffer)</span>' : '') + '</td>' +
        '<td>' + agentStateBadge(agent) + pauseNotice(agent) + '</td>' +
        '<td class="small">' + (a ? stageBadge(a.stage) + " " + stateBadge(a.state) + (taskHtml ? " " + taskHtml : "") : '<span class="muted">-</span>') + '</td></tr>';
    }).join("");
    el.innerHTML = '<table><thead><tr><th>Pane</th><th>Workspace</th><th>Harness</th><th>Model</th><th>Herdr</th><th>Current work</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  var collapsed = {};
  var selectedBoardProject = "all";
  var lastState = null;
  function selectBoardProject(target) {
    var projectKey = typeof target === "string"
      ? target
      : (target && target.getAttribute ? target.getAttribute("data-project") : "all");
    selectedBoardProject = projectKey || "all";
    if (lastState) renderBoards(lastState);
  }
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
    var idNum = Number(item && item.id);
    if (!isNaN(idNum) && idNum > 0) return idNum;
    var keyMatch = String((item && item.key) || "").match(/(\d+)/);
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
  function stageStatusIcon(status) {
    if (status === "done") return "&#10003;";
    if (status === "blocked") return "!";
    if (status === "current") return "&#9679;";
    return "&#9675;";
  }
  function renderStageChainHtml(stages, branch) {
    var b = branch || { direction: "pending", loopStatus: "pending", forwardStatus: "pending", activeLoopSpecs: [], closedLoopCount: 0 };
    var list = stages || [];
    var rowsHtml = list.map(function (stage, idx) {
      var status = stage.status || "pending";
      var icon = stageStatusIcon(status);
      var meta = stage.meta ? '<span class="stage-meta">' + esc(stage.meta) + '</span>' : "";
      var nodeHtml = "";
      if (stage.id === "review" && Array.isArray(stage.subStages) && stage.subStages.length) {
        var subsHtml = stage.subStages.map(function (sub, subIdx) {
          var subStatus = sub.status || "pending";
          var subMeta = sub.meta ? '<span class="stage-meta">' + esc(sub.meta) + '</span>' : "";
          var subArrow = subIdx > 0 ? '<div class="stage-v-arrow stage-sub-arrow">&#8595;</div>' : "";
          return subArrow +
            '<div class="stage-substep stage-' + esc(subStatus) + '" data-substage="' + esc(sub.id) + '" data-status="' + esc(subStatus) + '">' +
            '<span class="stage-step-main"><span>' + stageStatusIcon(subStatus) + '</span><span>' + esc(sub.label) + '</span></span>' +
            subMeta + '</div>';
        }).join("");
        nodeHtml =
          '<div class="stage-group stage-' + esc(status) + '" data-stage="' + esc(stage.id) + '" data-status="' + esc(status) + '">' +
          '<div class="stage-group-head"><span class="stage-step-main"><span>' + icon + '</span><span>' + esc(stage.label) + '</span></span>' + meta + '</div>' +
          '<div class="stage-sublist">' + subsHtml + '</div>' +
          '</div>';
      } else {
        nodeHtml =
          '<div class="stage-step stage-' + esc(status) + '" data-stage="' + esc(stage.id) + '" data-status="' + esc(status) + '">' +
          '<span class="stage-step-main"><span>' + icon + '</span><span>' + esc(stage.label) + '</span></span>' +
          meta + '</div>';
      }

      var downArrow = "";
      if (idx < list.length - 1) {
        if (stage.id === "review") {
          var fwdCls = "stage-v-arrow stage-branch-arrow" +
            (b.forwardStatus === "taken" ? " stage-arrow-taken" : (b.forwardStatus === "paused" ? " stage-arrow-paused" : ""));
          var fwdTag = b.forwardStatus === "taken"
            ? '<span class="stage-edge-tag">straight</span>'
            : (b.forwardStatus === "paused" ? '<span class="stage-edge-tag">paused (in loop)</span>' : "");
          downArrow = '<div class="' + fwdCls + '" data-edge="review-to-docs" data-status="' + esc(b.forwardStatus) + '" title="Straight path to docs">&#8595;' + fwdTag + '</div>';
        } else {
          var nextStatus = list[idx + 1] && list[idx + 1].status;
          var arrowCls = "stage-v-arrow" + (status === "done" && nextStatus !== "pending" ? " stage-arrow-taken" : "");
          downArrow = '<div class="' + arrowCls + '">&#8595;</div>';
        }
      }
      return '<div class="pipeline-row" style="grid-row:' + (idx + 1) + '">' + nodeHtml + downArrow + '</div>';
    }).join("");

    var loopStatus = b.loopStatus || "pending";
    var loopRefs = (b.activeLoopSpecs || []).map(function (ls) {
      return ls.number != null ? "#" + ls.number : (ls.title || "loop-spec");
    });
    var loopText = "&#8617; loop-spec (max depth 2)";
    if (loopStatus === "active") {
      loopText = "&#8617; in loop" + (loopRefs.length ? " (" + loopRefs.join(", ") + ")" : "") + " &#8594; explore";
    } else if (loopStatus === "done") {
      loopText = "&#8617; looped (" + (b.closedLoopCount || 1) + ") &#8594; straight";
    } else if (loopStatus === "skipped") {
      loopText = "&#8617; no loop &#8594; straight";
    }
    var loopColHtml =
      '<div class="pipeline-loop-col">' +
      '<div class="pipeline-loop-track loop-' + esc(loopStatus) + '" data-edge="review-to-explore-loop" data-loop-status="' + esc(loopStatus) + '" data-branch="' + esc(b.direction || "pending") + '">' +
      '<span class="pipeline-loop-label">' + loopText + '</span>' +
      '</div></div>';

    return '<div class="pipeline-flow">' + rowsHtml + loopColHtml + '</div>';
  }
  function renderSpecPipeline(state) {
    var el = document.getElementById("spec-pipeline");
    if (!el) return;
    var pipelines = state.specPipelines || [];
    var defaultStages = (state.pipelineStages || []).map(function (s) {
      var entry = { id: s.id, label: s.label, status: "pending", meta: null };
      if (Array.isArray(s.subStages)) {
        entry.subStages = s.subStages.map(function (sub) {
          return { id: sub.id, label: sub.label, status: "pending", meta: null };
        });
      }
      return entry;
    });
    if (!pipelines.length) {
      el.innerHTML = '<div class="card">' +
        (defaultStages.length ? '<div style="margin-bottom:8px">' + renderStageChainHtml(defaultStages) + '</div>' : '') +
        '<div class="empty small" style="padding:10px">No open specs in pipeline.</div></div>';
      return;
    }
    var rows = pipelines.map(function (item) {
      var spec = item.spec || {};
      var proj = item.project;
      var projBadge = proj && (proj.name || proj.identifier)
        ? (proj.url
          ? '<a class="board-proj" style="' + projectColorStyle(proj.identifier || proj.name) + '" href="' + esc(proj.url) + '" target="_blank" rel="noreferrer">' + esc(proj.name || proj.identifier) + '</a>'
          : '<span class="board-proj" style="' + projectColorStyle(proj.identifier || proj.name) + '">' + esc(proj.name || proj.identifier) + '</span>')
        : '';
      var titleHtml = spec.number != null
        ? issueLink(spec.number, spec.title, spec.url)
        : (spec.opUrl
          ? '<a class="wp-link" href="' + esc(spec.opUrl) + '" target="_blank" rel="noreferrer">' + esc(spec.title || spec.opKey || "Spec") + '</a>'
          : esc(spec.title || spec.opKey || "Spec"));
      var findingsHtml = (item.activeFindings || []).map(function (f) {
        var label = f.number != null ? "#" + f.number : (f.opKey || f.title || "finding");
        var link = f.url
          ? '<a class="gh-ref" href="' + esc(f.url) + '" target="_blank" rel="noreferrer" title="' + esc(f.title || "") + '">' + esc(label) + '</a>'
          : '<span class="gh-ref" title="' + esc(f.title || "") + '">' + esc(label) + '</span>';
        return link;
      }).join("");
      var remaining = (item.stages || [])
        .filter(function (s) { return s.status === "pending" && s.id !== "done"; })
        .map(function (s) { return s.label; });
      var nextHtml = remaining.length
        ? '<span class="small muted">next: ' + esc(remaining.join(" \u2192 ")) + '</span>'
        : '';
      var loopBadge = spec.isLoopSpec
        ? '<span class="badge b-wait">loop-spec' +
          (spec.loopParentNumber != null ? ' of #' + esc(spec.loopParentNumber) : '') +
          '</span>'
        : '';
      return '<div class="pipeline-item">' +
        '<div class="pipeline-head">' +
        projBadge +
        loopBadge +
        '<span class="pipeline-title">' + titleHtml + '</span>' +
        opBadge(spec.opKey, spec.opUrl) +
        typeBadge(spec.ghType) +
        ghStateBadge(spec.ghState, spec.readyForHuman) +
        '</div>' +
        renderStageChainHtml(item.stages, item.branch) +
        '<div class="pipeline-detail">' +
        (item.reason ? '<span>' + esc(item.reason) + '</span>' : '') +
        findingsHtml +
        nextHtml +
        '</div>' +
        '</div>';
    }).join("");
    el.innerHTML = '<div class="card"><div class="pipeline-list">' + rows + '</div></div>';
  }
  function renderBoards(state) {
    var el = document.getElementById("boards");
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
  function render(state) {
    lastState = state;
    document.getElementById("updated").textContent = "updated " + timeText(state.generatedAt);
    var opLink = document.getElementById("op-link");
    if (state.openproject && state.openproject.baseUrl) opLink.href = state.openproject.baseUrl;
    var opUserEl = document.getElementById("op-user");
    if (opUserEl) {
      var opUser = state.openproject && state.openproject.user;
      var opUserLabel = opUser && (opUser.login || opUser.name);
      opUserEl.textContent = opUserLabel ? "OpenProject user:" + opUserLabel : "";
    }
    var warnings = state.warnings || [];
    document.getElementById("warnings").innerHTML = warnings.length
      ? '<div class="card small warn">' + warnings.map(esc).join("<br>") + '</div>'
      : "";
    renderSummary(state);
    renderRunProjects(state);
    renderRunAgents(state);
    renderAgents(state);
    renderSpecPipeline(state);
    renderBoards(state);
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
    generatedAt: now().toISOString(),
    liveUrl: null,
    pipelineStages: PIPELINE_STAGES,
    specPipelines: [],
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
