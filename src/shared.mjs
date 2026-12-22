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

export async function loadConfig(cwd) {
  const raw = JSON.parse(await readFile(path.join(cwd, ".claude", "factory.json"), "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const msg = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${msg}`);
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
