import { exec as shellExec, execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";

export const STAGE_LABELS = {
  review: "factory:review",
  architecture: "factory:architecture",
  security: "factory:security",
};

export const QUALITY_STAGE_ORDER = ["review", "architecture", "security"];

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

export function extractJsonObject(text, errorMessage = "Output did not contain valid JSON.") {
  const raw = String(text ?? "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(errorMessage);
  }
  return JSON.parse(candidate.slice(start, end + 1));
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
