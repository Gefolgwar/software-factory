import { exec as shellExec, execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";

export function defaultExec(cmd, args, options = {}) {
  return new Promise((resolve) => {
    const execOptions = {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    };
    const child = execFile(cmd, args, execOptions, (error, stdout, stderr) => {
      if (error) {
        const exitCode = typeof error.code === "number" ? error.code : 1;
        resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
        return;
      }
      resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
    if (options.input !== undefined && child.stdin) {
      child.stdin.end(options.input);
    }
  });
}

export const FACTORY_CONFIG_PATHS = Object.freeze([
  "factory.json",
  path.join(".claude", "factory.json"),
]);

export async function loadConfig(cwd) {
  let rawText = null;
  let resolvedRelPath = FACTORY_CONFIG_PATHS[0];
  let lastNotFoundErr = null;

  for (const relPath of FACTORY_CONFIG_PATHS) {
    try {
      rawText = await readFile(path.join(cwd, relPath), "utf8");
      resolvedRelPath = relPath;
      break;
    } catch (err) {
      if (err?.code === "ENOENT") {
        lastNotFoundErr = err;
        continue;
      }
      throw err;
    }
  }

  if (rawText === null) {
    throw lastNotFoundErr ?? new Error("Missing factory.json");
  }

  const raw = JSON.parse(rawText);
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const msg = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid ${resolvedRelPath.replaceAll("\\", "/")}: ${msg}`);
  }
  return validation.config;
}

export async function readOptionalText(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return "";
  }
}

export const CONSTITUTION_RELATIVE_PATH = path.join("docs", "constitution.md");
const LEGACY_CONSTITUTION_RELATIVE_PATH = path.join("docs", "contribution.md");

export async function resolveConstitutionPath(cwd) {
  const primary = path.join(cwd, CONSTITUTION_RELATIVE_PATH);
  try {
    await readFile(primary, "utf8");
    return primary;
  } catch {
    return path.join(cwd, LEGACY_CONSTITUTION_RELATIVE_PATH);
  }
}

export async function readConstitutionDoc(cwd) {
  const primary = await readOptionalText(path.join(cwd, CONSTITUTION_RELATIVE_PATH));
  if (primary.trim().length > 0) {
    return { path: "docs/constitution.md", content: primary };
  }
  const legacy = await readOptionalText(path.join(cwd, LEGACY_CONSTITUTION_RELATIVE_PATH));
  if (legacy.trim().length > 0) {
    return { path: "docs/contribution.md", content: legacy };
  }
  return { path: "docs/constitution.md", content: "" };
}

function runShellCommand(command, cwd, env) {
  return new Promise((resolve) => {
    shellExec(command, { cwd, env, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({
          ok: false,
          command,
          exitCode: typeof err.code === "number" ? err.code : 1,
          output: (stderr || stdout || err.message).trim(),
        });
        return;
      }
      resolve({ ok: true, command, exitCode: 0, output: (stdout || "").trim() });
    });
  });
}

export async function runConfiguredChecks(checks, cwd, env) {
  const commands = [checks?.test, checks?.lint, checks?.typecheck].filter(Boolean);
  const results = [];
  for (const command of commands) {
    const res = await runShellCommand(command, cwd, env);
    results.push(res);
    if (!res.ok) {
      return { ok: false, results };
    }
  }
  return { ok: true, results };
}

export async function readWindowsUserEnvVar(name, exec = defaultExec) {
  if (process.platform !== "win32" || !name) return null;
  try {
    const res = await exec("reg", ["query", "HKCU\\Environment", "/v", name], {});
    if (res.exitCode !== 0) return null;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = String(res.stdout ?? "").match(
      new RegExp(`^\\s*${escaped}\\s+REG_(?:SZ|EXPAND_SZ)\\s+(.+)$`, "im")
    );
    const value = match ? match[1].trim() : "";
    return value || null;
  } catch {
    return null;
  }
}

export async function refreshOpenProjectEnvOn401({ env, exec = defaultExec } = {}) {
  if (process.platform !== "win32" || env !== process.env) return false;
  const currentToken = String(env.OPENPROJECT_API_TOKEN ?? "").trim();
  const currentBaseUrl = String(env.OPENPROJECT_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!currentToken) return false;

  const [freshToken, freshBaseUrl] = await Promise.all([
    readWindowsUserEnvVar("OPENPROJECT_API_TOKEN", exec),
    readWindowsUserEnvVar("OPENPROJECT_BASE_URL", exec),
  ]);
  const nextBaseUrl = freshBaseUrl ? freshBaseUrl.replace(/\/+$/, "") : currentBaseUrl;
  const changed =
    (freshToken && freshToken !== currentToken) ||
    (nextBaseUrl && nextBaseUrl !== currentBaseUrl);
  if (!changed || !freshToken) return false;

  env.OPENPROJECT_API_TOKEN = freshToken;
  if (nextBaseUrl) env.OPENPROJECT_BASE_URL = nextBaseUrl;
  return true;
}

export function extractOpenProjectKey(input) {
  const text =
    typeof input === "string"
      ? input
      : `${input?.title || ""}\n${input?.body || ""}`;
  const explicitMatch = text.match(/(?:^|\n)\s*(?:[-*]\s*)?OpenProject:\s*(?:OP#)?(\d+)\b/im);
  if (explicitMatch) {
    return `OP#${explicitMatch[1]}`;
  }
  const fallbackMatch = text.match(/\bOP#(\d+)\b/i);
  return fallbackMatch ? `OP#${fallbackMatch[1]}` : null;
}

export const CANONICAL_GITHUB_TYPES = Object.freeze([
  "feat",
  "fix",
  "bug",
  "task",
  "review",
  "architecture",
  "security",
]);

function normalizeLabelNames(labels = []) {
  return (Array.isArray(labels) ? labels : [])
    .map((l) => (typeof l === "string" ? l : l?.name ?? ""))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function resolveGithubType({
  labels = [],
  body = "",
  title = "",
  mode = null,
  type = null,
  isSubtask = false,
} = {}) {
  const labelSet = new Set(normalizeLabelNames(labels));
  if (labelSet.has("factory:security") || labelSet.has("security")) return "security";
  if (
    labelSet.has("factory:architecture") ||
    labelSet.has("architecture") ||
    labelSet.has("improve-codebase-architecture")
  ) {
    return "architecture";
  }
  if (labelSet.has("factory:review") || labelSet.has("review")) return "review";
  if (labelSet.has("bug")) return "bug";
  if (labelSet.has("fix") || labelSet.has("hotfix")) return "fix";
  if (labelSet.has("feat") || labelSet.has("feature") || labelSet.has("enhancement")) return "feat";
  if (labelSet.has("task")) return "task";

  const modeRaw = String(mode ?? "").trim().toLowerCase();
  if (modeRaw === "feat" || modeRaw === "feature") return isSubtask ? "task" : "feat";
  if (modeRaw === "fix" || modeRaw === "hotfix") return isSubtask ? "task" : "fix";
  if (modeRaw === "bug") return "bug";

  const bodyMatch = String(body ?? "").match(/Mode:\s*`?(feat|fix|bug)`?/i);
  if (bodyMatch) {
    const bodyMode = bodyMatch[1].toLowerCase();
    if (!isSubtask || bodyMode === "bug") return bodyMode;
  }

  const cleanTitle = stripGithubPrefix(title).trim().toLowerCase();
  const titleMatch = cleanTitle.match(/^(feat|feature|fix|hotfix|bug)(?:[:/\s]|$)/);
  if (titleMatch) {
    if (titleMatch[1] === "feature") return "feat";
    if (titleMatch[1] === "hotfix") return "fix";
    return titleMatch[1];
  }

  const typeRaw = String(type ?? "").trim().toLowerCase();
  if (CANONICAL_GITHUB_TYPES.includes(typeRaw)) return typeRaw;
  if (typeRaw === "feature") return "feat";
  if (typeRaw.includes("bug")) return "bug";
  if (typeRaw.includes("fix")) return "fix";
  if (typeRaw === "task" || typeRaw === "subtask") return "task";

  return isSubtask ? "task" : "feat";
}

export function resolveGithubState({
  state = "open",
  labels = [],
  openBlockers = [],
  blockedByCount = 0,
} = {}) {
  const normalizedState = String(state ?? "").trim().toLowerCase();
  if (normalizedState === "closed" || normalizedState === "done" || normalizedState === "rejected") {
    return { state: "closed", readyForHuman: false };
  }
  const labelSet = new Set(normalizeLabelNames(labels));
  const readyForHuman = labelSet.has("ready-for-human");
  const hasOpenBlockers =
    (Array.isArray(openBlockers) && openBlockers.length > 0) || Number(blockedByCount) > 0;
  if (readyForHuman || hasOpenBlockers || labelSet.has("blocked")) {
    return { state: "blocked", readyForHuman };
  }
  if (labelSet.has("in-review")) {
    return { state: "in-review", readyForHuman: false };
  }
  if (labelSet.has("in-progress")) {
    return { state: "in-progress", readyForHuman: false };
  }
  return { state: "open", readyForHuman: false };
}

export function stripGithubPrefix(subject) {
  return String(subject ?? "").replace(/^\s*\[#\d+\]\s*/, "");
}

export function formatOpenProjectSubject(subject, ghNumber) {
  const clean = stripGithubPrefix(subject).trim();
  if (ghNumber == null || !Number.isFinite(Number(ghNumber))) return clean;
  return `[#${Number(ghNumber)}] ${clean}`;
}

