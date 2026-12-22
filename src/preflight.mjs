import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";
import { defaultExec, refreshOpenProjectEnvOn401 } from "./shared.mjs";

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

async function checkOpenProject(env, projectRef, fetchFn, exec) {
  const missing = ["OPENPROJECT_BASE_URL", "OPENPROJECT_API_TOKEN"].filter(
    (name) => typeof env[name] !== "string" || env[name].trim().length === 0
  );
  if (missing.length > 0) {
    return { ok: false, message: `Missing OpenProject environment variable(s): ${missing.join(", ")}.` };
  }

  if (!projectRef) {
    return {
      ok: false,
      message: "Cannot verify OpenProject project without a valid openproject.project in .claude/factory.json.",
    };
  }

  const isNumeric = /^\d+$/.test(String(projectRef).trim());
  const buildTarget = () => {
    const baseUrl = env.OPENPROJECT_BASE_URL.trim().replace(/\/+$/, "");
    const auth = Buffer.from(`apikey:${env.OPENPROJECT_API_TOKEN.trim()}`).toString("base64");
    const url = isNumeric
      ? `${baseUrl}/api/v3/projects/${encodeURIComponent(projectRef)}`
      : `${baseUrl}/api/v3/projects?filters=${encodeURIComponent(
          JSON.stringify([{ name_and_identifier: { operator: "=", values: [String(projectRef).trim()] } }])
        )}`;
    return { url, auth };
  };

  try {
    let { url, auth } = buildTarget();
    let response = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
      },
    });
    if (response.status === 401 && (await refreshOpenProjectEnvOn401({ env, exec }))) {
      ({ url, auth } = buildTarget());
      response = await fetchFn(url, {
        method: "GET",
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: "application/json",
        },
      });
    }
    if (!response.ok) {
      return {
        ok: false,
        message: `OpenProject API returned HTTP ${response.status} for project ${projectRef}.`,
      };
    }
    const data = await response.json();
    if (isNumeric) {
      return {
        ok: true,
        message: `OpenProject project ${data?.identifier ?? data?.name ?? projectRef} reachable.`,
      };
    }
    const elements = Array.isArray(data?._embedded?.elements) ? data._embedded.elements : [];
    const wanted = String(projectRef).trim().toLowerCase();
    const project =
      elements.find((p) => String(p?.identifier ?? "").toLowerCase() === wanted) ||
      elements.find((p) => String(p?.name ?? "").toLowerCase() === wanted) ||
      (elements.length === 1 ? elements[0] : null);
    if (!project) {
      return { ok: false, message: `OpenProject project ${projectRef} not found.` };
    }
    return {
      ok: true,
      message: `OpenProject project ${project.identifier ?? project.name ?? projectRef} reachable.`,
    };
  } catch (err) {
    return { ok: false, message: `OpenProject API request failed: ${err.message}` };
  }
}

async function checkConstitution(cwd) {
  const candidates = [
    { rel: "docs/constitution.md", full: path.join(cwd, "docs", "constitution.md") },
    { rel: "docs/contribution.md", full: path.join(cwd, "docs", "contribution.md") },
  ];
  for (const candidate of candidates) {
    try {
      const content = await readFile(candidate.full, "utf8");
      if (content.trim().length === 0) {
        return { ok: false, message: `${candidate.rel} is empty.` };
      }
      return { ok: true, message: `${candidate.rel} is readable.` };
    } catch {
      // try next candidate
    }
  }
  return { ok: false, message: "Cannot read docs/constitution.md (or legacy docs/contribution.md)." };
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
  const projectRef = configGate.ok ? configGate.config.openproject.project : null;

  const [gh, openproject, constitution, gitStatus] = await Promise.all([
    checkGh(exec, cwd, env),
    checkOpenProject(env, projectRef, fetchFn, exec),
    checkConstitution(cwd),
    checkGitStatus(exec, cwd, env),
  ]);

  const configResult = configGate.ok
    ? { ok: true, message: configGate.message }
    : { ok: false, message: configGate.message, errors: configGate.errors };

  const gates = {
    herdr,
    gh,
    openproject,
    config: configResult,
    constitution,
    gitStatus,
  };

  const ok = Object.values(gates).every((gate) => gate.ok);
  return { ok, gates };
}
