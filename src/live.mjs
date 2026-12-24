import http from "node:http";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  defaultExec,
  readWindowsUserEnvVar,
  refreshOpenProjectEnvOn401,
  resolveGithubState,
  resolveGithubType,
  stripGithubPrefix,
} from "./shared.mjs";
import { renderDocsHtml } from "./commands.mjs";

export const PIPELINE_STAGES = Object.freeze([
  "explore",
  "grilling",
  "spec",
  "decompose",
  "implement",
  "verify",
  "review",
  "docs",
  "finalize",
  "done",
]);

const ACTIVE_STATES = new Set(["running", "retrying", "waiting_human", "waiting_agent", "queued"]);
const METADATA_FIELDS = {
  mode: "mode",
  openproject: "openProject",
  branch: "branch",
  "owner/pane": "ownerPane",
  ownerpane: "ownerPane",
  "owner pane": "ownerPane",
  "rework passes": "reworkPasses",
  reworkpasses: "reworkPasses",
};

function labelNames(labels = []) {
  return (Array.isArray(labels) ? labels : [])
    .map((label) => (typeof label === "string" ? label : label?.name ?? ""))
    .map((name) => String(name).trim())
    .filter(Boolean);
}

export function parseStageLabel(labels = []) {
  for (const name of labelNames(labels)) {
    const match = name.match(/^stage:([a-z][a-z-]*)$/i);
    if (!match) continue;
    const stage = match[1].toLowerCase();
    if (PIPELINE_STAGES.includes(stage)) return stage;
  }
  return null;
}

function cleanMetadataValue(value) {
  let text = String(value ?? "").trim();
  text = text.replace(/^\|+|\|+$/g, "").trim();
  text = text.replace(/^[`'"]+|[`'"]+$/g, "").trim();
  return text;
}

export function parseIssueMetadata(body = "") {
  const result = {
    mode: null,
    openProject: null,
    branch: null,
    ownerPane: null,
    reworkPasses: null,
  };
  const text = String(body ?? "");
  const blockMatch = text.match(
    /<!--\s*factory:meta\s*-->([\s\S]*?)<!--\s*\/factory:meta\s*-->/i
  );
  const lines = (blockMatch ? blockMatch[1] : text).split(/\r?\n/);
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("|")) {
      const cells = line
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim());
      if (cells.length < 2) continue;
      const key = cells[0].replace(/\*/g, "").trim().toLowerCase();
      const field = METADATA_FIELDS[key];
      if (!field) continue;
      result[field] = cleanMetadataValue(cells[1]);
      continue;
    }
    line = line.replace(/^[-*+]\s+/, "").replace(/\*\*/g, "").trim();
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1].replace(/`/g, "").trim().toLowerCase();
    const field = METADATA_FIELDS[key];
    if (!field) continue;
    result[field] = cleanMetadataValue(match[2]);
  }

  if (result.mode) {
    const mode = result.mode.toLowerCase();
    result.mode = /^(feat|feature)$/.test(mode)
      ? "feat"
      : /^(fix|hotfix)$/.test(mode)
        ? "fix"
        : /^bug$/.test(mode)
          ? "bug"
          : null;
  }
  if (result.openProject) {
    const match = result.openProject.match(/(?:OP#)?(\d+)/i);
    result.openProject = match ? `OP#${match[1]}` : null;
  }
  if (result.branch) result.branch = result.branch || null;
  if (result.ownerPane) {
    const match = result.ownerPane.match(/([^\s,;()]+:[^\s,;()]+)/);
    const pane = match ? match[1] : result.ownerPane.split(/\s+/)[0];
    result.ownerPane = pane && !/^(-|none|null|n\/a)$/i.test(pane) ? pane : null;
  }
  if (result.reworkPasses) {
    const match = result.reworkPasses.match(/(\d+)\s*\/\s*(\d+)/);
    result.reworkPasses = match ? `${match[1]}/${match[2]}` : result.reworkPasses;
  }
  return result;
}

function parseReworkPasses(raw) {
  const match = String(raw ?? "").match(/^(\d+)\/(\d+)$/);
  if (!match) return null;
  return { used: Number(match[1]), max: Number(match[2]), label: `${match[1]}/${match[2]}` };
}

function hasRunMetadata(metadata, issue) {
  if (!metadata) return false;
  if (metadata.mode || metadata.openProject || metadata.branch || metadata.reworkPasses) return true;
  return Boolean(metadata.ownerPane && !issue?.parent);
}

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

function isClosedOpStatus(status) {
  return /^(closed|rejected|done|archived)$/i.test(String(status ?? "").trim());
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
      /GitHub:[^\n]*?(https:\/\/github\.com\/[^/\s)\]]+\/[^/\s#?)\]]+\/issues\/(\d+))/i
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
          /GitHub:[^\n]*?(https:\/\/github\.com\/[^/\s)\]]+\/[^/\s#?)\]]+\/issues\/(\d+))/i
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
    target = matchingCwd.find((s) => s.name && s.name === title) || null;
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
        if (/<command-name>\s*\/factory\s*<\/command-name>/i.test(content)) {
          active = true;
        }
      } else if (entry?.type === "assistant" && Array.isArray(entry?.message?.content)) {
        for (const block of entry.message.content) {
          if (
            block?.type === "tool_use" &&
            block?.name === "Skill" &&
            /^\/?factory$/i.test(String(block?.input?.skill ?? "").trim())
          ) {
            active = true;
          }
        }
      } else if (
        entry?.type === "call-started" &&
        entry?.name === "Skill" &&
        /^\/?factory$/i.test(String(entry?.input?.skill ?? "").trim())
      ) {
        active = true;
      }
    } catch {
      // Ignore malformed JSONL lines.
    }
  }
  return active;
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

async function resolveClaudeSessionFactorySkill(agent, claudeSessions) {
  const target = findClaudeSessionForAgent(agent, claudeSessions);
  if (!target) return false;
  return readClaudeSessionFactorySkill(target);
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
  overrides = {},
  claudeSessions,
  cache,
  exec,
  env,
  detectModels,
  now,
}) {
  const override = overrides?.[agent.pane_id];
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
    "number title state url body updatedAt labels(first: 20) { nodes { name } } parent { number title state url } blockedBy(first: 20) { nodes { number state } }";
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
    const body = node.body || "";
    const metadata = parseIssueMetadata(body);
    const ghType = resolveGithubType({
      labels,
      body,
      title: node.title || "",
      isSubtask: Boolean(parent),
    });
    const stage = parseStageLabel(labels);
    return {
      number: Number(node.number),
      title: node.title || "",
      url: node.url || `https://github.com/${repo}/issues/${node.number}`,
      rawState,
      state: ghState,
      readyForHuman,
      type: ghType,
      labels,
      body,
      metadata,
      stage,
      stageIndex: stage ? PIPELINE_STAGES.indexOf(stage) : -1,
      ownerPane: metadata.ownerPane,
      openProject: metadata.openProject,
      branch: metadata.branch,
      reworkPasses: metadata.reworkPasses,
      updatedAt: node.updatedAt ?? null,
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

async function collectGithubRepos({ openProject, agents, env, exec }) {
  const repos = new Set();
  const add = (value) => {
    const slug = String(value ?? "").trim().replace(/\.git$/i, "");
    if (/^[^/\s]+\/[^/\s]+$/.test(slug)) {
      repos.add(slug);
      return true;
    }
    return false;
  };
  add(env?.GITHUB_REPOSITORY);
  add(env?.FACTORY_GITHUB_REPO);
  for (const project of openProject.projects ?? []) {
    for (const wp of project.workPackages ?? []) {
      add(extractGithubRepoFromUrl(wp.ghIssue?.url));
    }
  }
  const cwds = [...new Set(agents.map((agent) => agent.cwd).filter(Boolean))];
  for (const cwd of cwds) {
    try {
      const res = await exec("git", ["remote", "get-url", "origin"], { cwd, env });
      if (res.exitCode === 0) add(extractGithubRepoFromUrl(res.stdout.trim()));
    } catch {
      // Ignore agents whose working directory has no reachable git remote.
    }
  }
  return [...repos];
}

function normalizeOpKeyInput(value) {
  const match = String(value ?? "").match(/(\d+)/);
  return match ? `OP#${match[1]}` : null;
}

function findAncestorRunIssue(issue, issueByKey, runKeys) {
  let parent = issue.parent?.number ?? null;
  const seen = new Set();
  while (parent != null && !seen.has(parent)) {
    seen.add(parent);
    const key = `${issue.repo}#${parent}`;
    if (runKeys.has(key)) return issueByKey.get(key) ?? null;
    const parentIssue = issueByKey.get(key);
    parent = parentIssue?.parent?.number ?? null;
  }
  return null;
}

export async function buildLiveState({
  env = process.env,
  exec = defaultExec,
  fetch: fetchFn = globalThis.fetch,
  liveUrl = null,
  detectModels = true,
  now = () => new Date(),
  modelCache = new Map(),
  openProjectCache = { at: 0, value: null },
  githubCache = new Map(),
} = {}) {
  const warnings = [];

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
  const claudeSessions = await listClaudeSessions(env);
  const agents = await Promise.all(
    (herdr.agents ?? []).map(async (agent) => {
      const [signals, factorySkillUsed] = await Promise.all([
        resolveAgentSignals({
          agent,
          claudeSessions,
          cache: modelCache,
          exec,
          env,
          detectModels,
          now,
        }),
        resolveClaudeSessionFactorySkill(agent, claudeSessions),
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
        assignment: null,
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

  const wpEntries = [];
  for (const project of openProject.projects ?? []) {
    for (const wp of project.workPackages ?? []) {
      wpEntries.push({ project, wp });
    }
  }
  const wpByKey = new Map(wpEntries.map((entry) => [entry.wp.key, entry]));
  const wpByGhNumber = new Map();
  for (const entry of wpEntries) {
    const number = entry.wp.ghIssue?.number;
    if (number != null && !wpByGhNumber.has(Number(number))) {
      wpByGhNumber.set(Number(number), entry);
    }
  }

  const repos = await collectGithubRepos({ openProject, agents, env, exec });
  const repoSnapshots = new Map();
  const allIssues = [];
  const linkedIssueNumbers = [...new Set(
    wpEntries
      .map((entry) => Number(entry.wp.ghIssue?.number))
      .filter((number) => Number.isInteger(number) && number > 0)
  )];
  for (const repo of repos) {
    const snapshot = await readGithubRepoSnapshot({
      repo,
      issueNumbers: linkedIssueNumbers,
      exec,
      env,
      cache: githubCache,
    });
    repoSnapshots.set(repo, snapshot);
    const seen = new Set();
    for (const issue of snapshot.issuesByNumber.values()) {
      if (seen.has(issue.number)) continue;
      seen.add(issue.number);
      allIssues.push({ ...issue, repo });
    }
  }

  const issueByKey = new Map(allIssues.map((issue) => [`${issue.repo}#${issue.number}`, issue]));
  const issueByNumber = new Map();
  for (const issue of allIssues) {
    if (!issueByNumber.has(issue.number)) issueByNumber.set(issue.number, issue);
  }
  const runCandidates = allIssues.filter(
    (issue) => issue.stage != null || hasRunMetadata(issue.metadata, issue)
  );
  const runKeySet = new Set(runCandidates.map((issue) => `${issue.repo}#${issue.number}`));
  const runIssues = runCandidates.filter(
    (issue) => !(issue.parent?.number != null && runKeySet.has(`${issue.repo}#${issue.parent.number}`))
  );

  const opBaseUrl = openProject.baseUrl ?? String(env?.OPENPROJECT_BASE_URL ?? "").replace(/\/+$/, "");
  const opUrlForKey = (opKey) => {
    const match = String(opKey ?? "").match(/^(?:OP#)?(\d+)$/i);
    return match && opBaseUrl ? `${opBaseUrl}/work_packages/${match[1]}` : null;
  };

  const runs = [];
  const runByIssueKey = new Map();
  for (const issue of runIssues) {
    const metadata = issue.metadata ?? parseIssueMetadata(issue.body);
    const requestedOpKey = normalizeOpKeyInput(metadata.openProject);
    const opEntry =
      (requestedOpKey && wpByKey.get(requestedOpKey)) ||
      wpByGhNumber.get(issue.number) ||
      null;
    const opKey = requestedOpKey || opEntry?.wp.key || null;
    const mode =
      metadata.mode ||
      (issue.type === "feat" || issue.type === "fix" ? issue.type : null);
    const run = {
      runId: `gh:${issue.repo}#${issue.number}`,
      issueNumber: issue.number,
      project: opEntry?.project.identifier ?? null,
      repo: issue.repo,
      mode,
      spec: {
        number: issue.number,
        title: issue.title,
        url: issue.url,
        ghType: issue.type,
        ghState: issue.state,
        readyForHuman: issue.readyForHuman,
        labels: issue.labels,
      },
      opKey,
      opUrl: opUrlForKey(opKey),
      branch: metadata.branch || null,
      ownerPane: metadata.ownerPane || null,
      reworkPasses: metadata.reworkPasses || null,
      rework: parseReworkPasses(metadata.reworkPasses),
      metadata,
      stage: issue.stage || "unknown",
      stageIndex: issue.stage ? PIPELINE_STAGES.indexOf(issue.stage) : -1,
      pipeline: PIPELINE_STAGES,
      state: "queued",
      detail: "",
      agent: null,
      orchestrator: null,
      startedAt: null,
      updatedAt: issue.updatedAt ?? null,
      tasks: [],
    };
    runs.push(run);
    runByIssueKey.set(`${issue.repo}#${issue.number}`, run);
  }

  for (const issue of allIssues) {
    const key = `${issue.repo}#${issue.number}`;
    if (runByIssueKey.has(key)) continue;
    const parentRunIssue = findAncestorRunIssue(issue, issueByKey, runKeySet);
    if (!parentRunIssue) continue;
    const parentRun = runByIssueKey.get(`${parentRunIssue.repo}#${parentRunIssue.number}`);
    if (!parentRun) continue;
    const metadata = issue.metadata ?? parseIssueMetadata(issue.body);
    const requestedOpKey = normalizeOpKeyInput(metadata.openProject);
    const opEntry =
      (requestedOpKey && wpByKey.get(requestedOpKey)) ||
      wpByGhNumber.get(issue.number) ||
      null;
    const opKey = opEntry?.wp.key || requestedOpKey || null;
    parentRun.tasks.push({
      key: String(opKey || issue.number),
      issueNumber: issue.number,
      title: issue.title,
      url: issue.url,
      opKey,
      opUrl: opUrlForKey(opKey),
      ghType: issue.type,
      ghState: issue.state,
      readyForHuman: issue.readyForHuman,
      blockedBy: issue.openBlockers ?? [],
      stage: issue.stage || parentRun.stage,
      state: issue.state === "closed" ? "done" : issue.readyForHuman ? "waiting_human" : "queued",
      ownerPane: metadata.ownerPane || null,
      metadata,
      agent: null,
      detail: "",
      updatedAt: issue.updatedAt ?? null,
    });
  }

  for (const run of runs) {
    if (!run.opKey) continue;
    for (const entry of wpEntries) {
      const wp = entry.wp;
      if (wp.parentKey !== run.opKey) continue;
      const ghNumber = wp.ghIssue?.number != null ? Number(wp.ghIssue.number) : null;
      const duplicate = run.tasks.some(
        (task) => task.opKey === wp.key || (ghNumber != null && task.issueNumber === ghNumber)
      );
      if (duplicate) continue;
      const closed = isClosedOpStatus(wp.status);
      run.tasks.push({
        key: wp.key,
        issueNumber: ghNumber,
        title: stripGithubPrefix(wp.subject),
        url: wp.ghIssue?.url ?? wp.url ?? null,
        opKey: wp.key,
        opUrl: wp.url ?? opUrlForKey(wp.key),
        ghType: resolveGithubType({
          title: wp.subject,
          type: wp.type,
          isSubtask: true,
        }),
        ghState: normalizeOpStatusToCanonical(wp.status),
        readyForHuman: false,
        blockedBy: [],
        stage: run.stage,
        state: closed ? "done" : "queued",
        ownerPane: null,
        metadata: parseIssueMetadata(""),
        agent: null,
        detail: closed ? "Closed in OpenProject" : "",
        updatedAt: wp.updatedAt ?? null,
      });
    }
  }

  const projectRepoMap = new Map();
  for (const project of openProject.projects ?? []) {
    const repo = await resolveProjectGithubRepo({ project, runs, agents, exec, env });
    if (repo) projectRepoMap.set(project.identifier, repo);
  }
  for (const run of runs) {
    if (!run.project && run.repo) {
      const match = [...projectRepoMap.entries()].find(([, repo]) => repo === run.repo);
      if (match) run.project = match[0];
    }
    run.opUrl = opUrlForKey(run.opKey);
    for (const task of run.tasks) task.opUrl = task.opUrl || opUrlForKey(task.opKey);
  }

  const agentByPane = new Map(agents.map((agent) => [agent.paneId, agent]));
  const runOrchestrator = new Map();
  const claimedAgentRuns = new Map();
  for (const run of runs) {
    if (!run.ownerPane) continue;
    const agent = agentByPane.get(run.ownerPane);
    if (!agent) continue;
    runOrchestrator.set(run.runId, agent);
    claimedAgentRuns.set(agent.paneId, run.runId);
  }
  for (const run of runs) {
    if (runOrchestrator.has(run.runId)) continue;
    const issueNumber = run.spec.number;
    const titlePattern = new RegExp(
      `(?:#|\\bspec\\s*#?|\\bissue\\s*#?|\\brun\\s*#?)${issueNumber}\\b`,
      "i"
    );
    const repoName = run.repo ? run.repo.split("/")[1].toLowerCase() : "";
    const candidates = agents.filter((agent) => {
      if (claimedAgentRuns.has(agent.paneId)) return false;
      if (!titlePattern.test(String(agent.title || ""))) return false;
      if (!repoName) return true;
      const workspace = String(agent.workspaceLabel || agent.workspaceId || "").toLowerCase();
      const cwd = String(agent.cwd || "").toLowerCase();
      return workspace.includes(repoName) || cwd.includes(repoName);
    });
    const match = candidates[0] || null;
    if (match) {
      runOrchestrator.set(run.runId, match);
      claimedAgentRuns.set(match.paneId, run.runId);
    }
  }

  const taskAgent = new Map();
  for (const run of runs) {
    for (const task of run.tasks) {
      if (!task.ownerPane) continue;
      const agent = agentByPane.get(task.ownerPane);
      if (!agent) continue;
      if (claimedAgentRuns.has(agent.paneId) && claimedAgentRuns.get(agent.paneId) !== run.runId) {
        continue;
      }
      if (runOrchestrator.get(run.runId) === agent) continue;
      taskAgent.set(task, agent);
    }
  }

  for (const run of runs) {
    const orchestrator = runOrchestrator.get(run.runId) || null;
    let state;
    if (run.spec.ghState === "closed" || run.stage === "done") {
      state = "done";
    } else if (run.spec.readyForHuman) {
      state = "waiting_human";
    } else if (orchestrator) {
      if (orchestrator.providerPause) state = "retrying";
      else if (orchestrator.status === "working") state = "running";
      else state = "stopped";
    } else if (!herdrAvailable) {
      state = "waiting_agent";
    } else if (run.ownerPane) {
      state = "stopped";
    } else {
      state = "waiting_agent";
    }
    let detail = "";
    if (state === "done") detail = "Completed in stage:done";
    else if (state === "waiting_human") detail = run.spec.readyForHuman ? "Waiting for human" : "Waiting for human approval";
    else if (state === "retrying") detail = orchestrator.providerPause.detail;
    else if (state === "running") detail = `Orchestrator working in ${orchestrator.paneId}`;
    else if (state === "stopped") {
      detail = run.ownerPane
        ? `Owner pane ${run.ownerPane} is not active`
        : "No active Herdr pane";
    } else {
      detail = "Awaiting orchestrator claim";
    }
    run.state = state;
    run.detail = detail;
    run.orchestrator = orchestrator;
    run.agent = orchestrator;
    run.updatedAt = run.updatedAt ?? null;

    if (orchestrator) {
      orchestrator.role = "orchestrator";
      orchestrator.orchestratingRunId = run.runId;
      orchestrator.assignment = {
        runId: run.runId,
        project: run.project,
        stage: run.stage,
        state: run.state,
        task: null,
        detail: run.detail,
        updatedAt: run.updatedAt,
        active: ACTIVE_STATES.has(run.state),
      };
    }

    for (const task of run.tasks) {
      const agent = taskAgent.get(task) || null;
      const opEntry = task.opKey ? wpByKey.get(task.opKey) : null;
      const closedOp = Boolean(opEntry && isClosedOpStatus(opEntry.wp.status));
      let taskState;
      let taskDetail = "";
      if (task.ghState === "closed" || closedOp) {
        taskState = "done";
        if (closedOp && task.ghState !== "closed") taskDetail = "Closed in OpenProject";
      } else if (task.readyForHuman) {
        taskState = "waiting_human";
        taskDetail = "Waiting for human";
      } else if (agent) {
        if (agent.providerPause) {
          taskState = "retrying";
          taskDetail = agent.providerPause.detail;
        } else if (agent.status === "working") {
          taskState = "running";
          taskDetail = `Agent ${agent.paneId} is working`;
        } else {
          taskState = "stopped";
          taskDetail = `Pane ${agent.paneId} is not active`;
        }
      } else if (task.ownerPane) {
        taskState = "stopped";
        taskDetail = `Owner pane ${task.ownerPane} is not active`;
      } else {
        taskState = "queued";
        taskDetail = "Waiting for a worker pane";
      }
      task.state = taskState;
      task.detail = taskDetail;
      task.agent = agent;
      if (agent) {
        agent.role = agent.role === "orchestrator" ? "orchestrator" : "worker";
        agent.assignment = {
          runId: run.runId,
          project: run.project,
          stage: task.stage || run.stage,
          state: task.state,
          task: {
            key: task.key,
            issueNumber: task.issueNumber,
            title: task.title,
            url: task.url,
            opKey: task.opKey,
            opUrl: task.opUrl,
            ghType: task.ghType,
            ghState: task.ghState,
            readyForHuman: task.readyForHuman,
            blockedBy: task.blockedBy,
          },
          detail: task.detail,
          updatedAt: task.updatedAt,
          active: ACTIVE_STATES.has(task.state),
        };
      }
    }
  }

  for (const agent of agents) {
    if (agent.assignment) continue;
    agent.role = agent.factorySkillUsed ? "orchestrator" : "worker";
  }

  const liveByOpKey = new Map();
  const liveByGhNumber = new Map();
  const modeByOpKey = new Map();
  const modeByGhNumber = new Map();
  for (const run of runs) {
    const runLive = {
      runId: run.runId,
      project: run.project,
      stage: run.stage,
      state: run.state,
      agent: run.orchestrator,
      detail: run.detail,
      updatedAt: run.updatedAt,
    };
    if (run.opKey) {
      liveByOpKey.set(run.opKey, runLive);
      if (run.mode) modeByOpKey.set(run.opKey, run.mode);
    }
    if (run.spec.number != null) {
      liveByGhNumber.set(Number(run.spec.number), runLive);
      if (run.mode) modeByGhNumber.set(Number(run.spec.number), run.mode);
    }
    for (const task of run.tasks) {
      const taskLive = {
        runId: run.runId,
        project: run.project,
        stage: task.stage,
        state: task.state,
        agent: task.agent,
        detail: task.detail,
        updatedAt: task.updatedAt,
      };
      if (task.opKey) {
        liveByOpKey.set(task.opKey, taskLive);
        if (run.mode) modeByOpKey.set(task.opKey, run.mode);
      }
      if (task.issueNumber != null) {
        liveByGhNumber.set(Number(task.issueNumber), taskLive);
        if (run.mode) modeByGhNumber.set(Number(task.issueNumber), run.mode);
      }
    }
  }

  const allGithubIssuesByNumber = new Map();
  for (const issue of allIssues) {
    if (!allGithubIssuesByNumber.has(issue.number)) {
      allGithubIssuesByNumber.set(issue.number, issue);
    }
  }

  const projects = await Promise.all(
    (openProject.projects ?? []).map(async (project) => {
      const flatWorkPackages = (project.workPackages ?? []).map((wp) => {
        const ghNumber = wp.ghIssue?.number != null ? Number(wp.ghIssue.number) : null;
        const ghIssue =
          ghNumber != null
            ? {
                number: ghNumber,
                url: wp.ghIssue?.url ?? allGithubIssuesByNumber.get(ghNumber)?.url ?? null,
              }
            : null;
        const mode =
          modeByOpKey.get(wp.key) ??
          (ghNumber != null ? modeByGhNumber.get(ghNumber) : null) ??
          null;
        const live =
          liveByOpKey.get(wp.key) ??
          (ghNumber != null ? liveByGhNumber.get(ghNumber) : null) ??
          null;
        return {
          ...wp,
          mode,
          ghIssue,
          live,
        };
      });

      const wpByKeyForProject = new Map(flatWorkPackages.map((wp) => [wp.key, wp]));
      const opByGhNumber = new Map();
      for (const wp of flatWorkPackages) {
        if (wp.ghIssue?.number != null) {
          opByGhNumber.set(Number(wp.ghIssue.number), wp);
        }
      }

      const workPackages = nestWorkPackages(flatWorkPackages);
      const projectRuns = runs.filter((run) => run.project === project.identifier);
      const githubRepo = projectRepoMap.get(project.identifier) || null;

      const referencedNumbers = [];
      for (const wp of flatWorkPackages) {
        if (wp.ghIssue?.number != null) referencedNumbers.push(wp.ghIssue.number);
      }
      for (const run of projectRuns) {
        if (run.spec?.number != null) referencedNumbers.push(run.spec.number);
        for (const task of run.tasks ?? []) {
          if (task.issueNumber != null) referencedNumbers.push(task.issueNumber);
        }
      }

      const ghSnapshot = githubRepo
        ? repoSnapshots.get(githubRepo) ||
          (await readGithubRepoSnapshot({
            repo: githubRepo,
            issueNumbers: referencedNumbers,
            exec,
            env,
            cache: githubCache,
          }))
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
                url:
                  ghNode?.url ??
                  wp.ghIssue?.url ??
                  (githubRepo ? `https://github.com/${githubRepo}/issues/${ghNum}` : null),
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

      const boards = (project.boards ?? []).map((board) => ({
        ...board,
        columns: (board.columns ?? []).map((col) => {
          const isClosedCol =
            Boolean(col.isClosed) || /^done\b|^closed\b/i.test(String(col.name ?? "").trim());
          const enrichedItems = (col.items ?? []).map((item) => {
            const wp = enrichedWpByKey.get(item.key);
            const subjGhMatch = String(item.subject ?? "").match(/^\s*\[#(\d+)\]/);
            const ghNum =
              wp?.ghIssue?.number ?? (subjGhMatch ? Number(subjGhMatch[1]) : null);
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
                      (githubRepo
                        ? `https://github.com/${githubRepo}/issues/${ghNum}`
                        : null),
                  }
                : null;
            const parentGhIssue =
              parentGhNum != null
                ? {
                    number: parentGhNum,
                    url:
                      parentGhNode?.url ??
                      parentWp?.ghIssue?.url ??
                      (githubRepo
                        ? `https://github.com/${githubRepo}/issues/${parentGhNum}`
                        : null),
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
              type:
                wp.ghType ||
                resolveGithubType({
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

      return {
        ...project,
        boards,
        github: ghSnapshot.stats,
        runs: projectRuns,
        workPackages: nestWorkPackages(enrichedFlatWps),
        openTasks,
      };
    })
  );

  for (const run of runs) {
    run.opUrl = opUrlForKey(run.opKey);
    const specGh =
      run.spec?.number != null ? allGithubIssuesByNumber.get(Number(run.spec.number)) : null;
    if (run.spec) {
      run.spec = {
        ...run.spec,
        ghType:
          specGh?.type ??
          resolveGithubType({ title: run.spec.title, mode: run.mode, isSubtask: false }),
        ghState: specGh?.state ?? (run.state === "done" ? "closed" : "open"),
        readyForHuman: Boolean(specGh?.readyForHuman ?? run.spec.readyForHuman),
      };
    }
    run.tasks = run.tasks.map((task) => {
      const taskGh =
        task.issueNumber != null
          ? allGithubIssuesByNumber.get(Number(task.issueNumber))
          : null;
      return {
        ...task,
        opUrl: opUrlForKey(task.opKey),
        ghType:
          taskGh?.type ??
          resolveGithubType({ title: task.title, mode: run.mode, isSubtask: true }),
        ghState:
          taskGh?.state ??
          (task.state === "done"
            ? "closed"
            : task.state === "running"
              ? "in-progress"
              : "open"),
        readyForHuman: Boolean(taskGh?.readyForHuman ?? task.readyForHuman),
      };
    });
  }
  for (const agent of agents) {
    if (agent.assignment?.task) {
      const t = agent.assignment.task;
      const taskGh =
        t.issueNumber != null ? allGithubIssuesByNumber.get(Number(t.issueNumber)) : null;
      agent.assignment.task = {
        ...t,
        opUrl: opUrlForKey(t.opKey),
        ghType: taskGh?.type ?? resolveGithubType({ title: t.title, isSubtask: true }),
        ghState: taskGh?.state ?? null,
        readyForHuman: Boolean(taskGh?.readyForHuman),
      };
    }
  }

  return {
    ok: true,
    generatedAt: now().toISOString(),
    liveUrl,
    pipeline: PIPELINE_STAGES,
    openproject: {
      ok: openProject.ok,
      baseUrl: opBaseUrl,
      user: openProject.user ?? null,
      error: openProject.error ?? null,
    },
    projects,
    runs,
    agents,
    warnings,
  };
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
  .stage-chain { display:flex; gap:4px; flex-wrap:wrap; margin-top:5px; }
  .stage-step { font-size:10px; padding:1px 6px; border-radius:999px; border:1px solid var(--line); color:var(--muted); background:rgba(142,155,184,.08); }
  .stage-step.done { color:#8ff0c9; border-color:rgba(67,209,158,.35); background:rgba(67,209,158,.12); }
  .stage-step.current { color:#9dc4ff; border-color:rgba(110,168,254,.5); background:rgba(110,168,254,.16); font-weight:600; }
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
  var pipelineStages = ["explore","grilling","spec","decompose","implement","verify","review","docs","finalize","done"];
  var stageLabels = {
    explore: "explore", grilling: "grilling", spec: "spec", decompose: "decompose",
    implement: "implement", verify: "verify", review: "review", docs: "docs",
    finalize: "finalize", done: "done", unknown: "-"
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
  function runStageIndex(run) {
    if (run && typeof run.stageIndex === "number" && run.stageIndex >= 0) return run.stageIndex;
    return pipelineStages.indexOf(run && run.stage);
  }
  function pipelineHtml(run) {
    var current = runStageIndex(run);
    return '<div class="stage-chain">' + pipelineStages.map(function (stage, index) {
      var cls = index === current ? " current" : (index < current ? " done" : "");
      return '<span class="stage-step' + cls + '" data-stage="' + esc(stage) + '">' + esc(stageLabels[stage] || stage) + '</span>';
    }).join("") + '</div>';
  }
  function runMetaHtml(run) {
    var parts = [];
    if (run.mode) parts.push(typeBadge(run.mode));
    if (run.branch) parts.push('<span class="badge b-neutral">branch ' + esc(run.branch) + '</span>');
    if (run.reworkPasses) parts.push('<span class="badge b-neutral">rework ' + esc(run.reworkPasses) + '</span>');
    if (run.ownerPane) parts.push('<span class="badge b-neutral">owner ' + esc(run.ownerPane) + '</span>');
    return parts.join("");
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
      if (runs[i].orchestrator && runs[i].orchestrator.paneId === agent.paneId) return runs[i];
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
    (agents || []).forEach(function (agent) {
      if (!isRunningAgent(agent) || seen[agent.paneId]) return;
      var isOrch = agent.orchestratingRunId === run.runId ||
        (run.orchestrator && run.orchestrator.paneId === agent.paneId);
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
          '</div>' +
          '<div class="tree-meta">' + runMetaHtml(run) + '</div>' +
          pipelineHtml(run) +
          '</div>' +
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
  pollIntervalMs = 1500,
  detectModels = true,
  now = () => new Date(),
} = {}) {
  const clients = new Set();
  const modelCache = new Map();
  const openProjectCache = { at: 0, value: null };
  const githubCache = new Map();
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
