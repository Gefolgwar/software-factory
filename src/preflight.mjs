import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";

function defaultExec(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: options.cwd, env: options.env, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const exitCode = typeof error.code === "number" ? error.code : 1;
        resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
        return;
      }
      resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

function checkHerdr(env) {
  if (env.HERDR_ENV === "1") {
    return { ok: true, message: "HERDR_ENV=1 detected." };
  }
  return { ok: false, message: "HERDR_ENV must equal '1'." };
}

async function checkGh(exec, cwd, env) {
  try {
    const res = await exec("gh", ["auth", "status"], { cwd, env });
    if (res.exitCode === 0) {
      return { ok: true, message: "GitHub CLI authenticated." };
    }
    return { ok: false, message: (res.stderr || res.stdout || "gh auth status failed.").trim() };
  } catch (err) {
    return { ok: false, message: `Failed to execute gh: ${err.message}` };
  }
}

async function checkConfig(cwd) {
  const configPath = path.join(cwd, ".claude", "factory.json");
  let rawText;
  try {
    rawText = await readFile(configPath, "utf8");
  } catch (err) {
    return {
      ok: false,
      message: `Cannot read .claude/factory.json: ${err.message}`,
      errors: [{ field: "$", message: err.message }],
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return {
      ok: false,
      message: `Invalid JSON in .claude/factory.json: ${err.message}`,
      errors: [{ field: "$", message: err.message }],
    };
  }

  const validation = validateFactoryConfig(parsed);
  if (!validation.valid) {
    return {
      ok: false,
      message: `Invalid .claude/factory.json schema (${validation.errors.length} error(s)).`,
      errors: validation.errors,
    };
  }

  return {
    ok: true,
    message: "Valid .claude/factory.json configuration.",
    config: validation.config,
  };
}

async function checkJira(env, projectKey, fetchFn) {
  const missing = ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"].filter(
    (name) => typeof env[name] !== "string" || env[name].trim().length === 0
  );
  if (missing.length > 0) {
    return { ok: false, message: `Missing Jira environment variable(s): ${missing.join(", ")}.` };
  }

  if (!projectKey) {
    return { ok: false, message: "Cannot verify Jira project without a valid jira.projectKey in .claude/factory.json." };
  }

  const baseUrl = env.JIRA_BASE_URL.trim().replace(/\/+$/, "");
  const url = `${baseUrl}/rest/api/3/project/${encodeURIComponent(projectKey)}`;
  const auth = Buffer.from(`${env.JIRA_EMAIL.trim()}:${env.JIRA_API_TOKEN.trim()}`).toString("base64");

  try {
    const response = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      return { ok: false, message: `Jira API returned HTTP ${response.status} for project ${projectKey}.` };
    }
    const project = await response.json();
    return {
      ok: true,
      message: `Jira project ${project?.key ?? projectKey} reachable.`,
    };
  } catch (err) {
    return { ok: false, message: `Jira API request failed: ${err.message}` };
  }
}

async function checkConstitution(cwd) {
  const constitutionPath = path.join(cwd, "docs", "contribution.md");
  try {
    const content = await readFile(constitutionPath, "utf8");
    if (content.trim().length === 0) {
      return { ok: false, message: "docs/contribution.md is empty." };
    }
    return { ok: true, message: "docs/contribution.md is readable." };
  } catch (err) {
    return { ok: false, message: `Cannot read docs/contribution.md: ${err.message}` };
  }
}

async function checkGitStatus(exec, cwd, env) {
  try {
    const res = await exec("git", ["status", "--porcelain"], { cwd, env });
    if (res.exitCode !== 0) {
      return { ok: false, message: (res.stderr || res.stdout || "git status failed.").trim() };
    }
    if (res.stdout.trim().length > 0) {
      return { ok: false, message: "Git working tree has uncommitted changes." };
    }
    return { ok: true, message: "Git working tree is clean." };
  } catch (err) {
    return { ok: false, message: `Failed to execute git: ${err.message}` };
  }
}

export async function runPreflight({
  cwd = process.cwd(),
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec = defaultExec,
} = {}) {
  const herdr = checkHerdr(env);
  const configGate = await checkConfig(cwd);
  const projectKey = configGate.ok ? configGate.config.jira.projectKey : null;

  const [gh, jira, constitution, gitStatus] = await Promise.all([
    checkGh(exec, cwd, env),
    checkJira(env, projectKey, fetchFn),
    checkConstitution(cwd),
    checkGitStatus(exec, cwd, env),
  ]);

  const configResult = configGate.ok
    ? { ok: true, message: configGate.message }
    : { ok: false, message: configGate.message, errors: configGate.errors };

  const gates = {
    herdr,
    gh,
    jira,
    config: configResult,
    constitution,
    gitStatus,
  };

  const ok = Object.values(gates).every((gate) => gate.ok);
  return { ok, gates };
}
