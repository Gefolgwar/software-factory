#!/usr/bin/env node

import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createOpenProjectClient } from "../src/openproject.mjs";
import { startLiveServer } from "../src/live.mjs";
import { loadConfig } from "../src/shared.mjs";

function writeJson(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  process.exitCode = exitCode;
}

function parseIntOpt(value) {
  return value ? Number.parseInt(value, 10) : undefined;
}

async function handleOpenProject(rest, deps = {}) {
  const [action, ...flagArgs] = rest;
  const { values } = parseArgs({
    args: flagArgs,
    options: {
      cwd: { type: "string" },
      key: { type: "string" },
      "parent-key": { type: "string" },
      summary: { type: "string" },
      description: { type: "string" },
      status: { type: "string" },
      body: { type: "string" },
      "time-spent": { type: "string" },
      "spent-on": { type: "string" },
      url: { type: "string" },
      title: { type: "string" },
      to: { type: "string" },
      type: { type: "string" },
      query: { type: "string" },
      "page-size": { type: "string" },
    },
    strict: true,
  });

  const supported = new Set([
    "create-parent",
    "create-subtask",
    "transition",
    "comment",
    "worklog",
    "link-github",
    "add-relation",
    "get",
    "list",
  ]);
  if (!supported.has(action)) {
    throw new Error(`Unknown openproject action: ${action || "(missing)"}`);
  }

  const cwd = values.cwd || process.cwd();
  const config = await loadConfig(cwd);
  const op = createOpenProjectClient({
    config,
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });

  if (action === "create-parent") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.createParentWorkPackage({
          summary: values.summary,
          description: values.description || "",
          ...(values.type ? { type: values.type } : {}),
        }),
      },
    };
  }
  if (action === "create-subtask") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.createSubTask({
          parentKey: values["parent-key"],
          summary: values.summary,
          description: values.description || "",
          ...(values.type ? { type: values.type } : {}),
        }),
      },
    };
  }
  if (action === "transition") {
    return {
      exitCode: 0,
      payload: { ok: true, data: await op.transitionWorkPackage(values.key, values.status) },
    };
  }
  if (action === "comment") {
    return {
      exitCode: 0,
      payload: { ok: true, data: await op.addComment(values.key, values.body ?? "") },
    };
  }
  if (action === "worklog") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.addWorklog(values.key, {
          timeSpent: values["time-spent"] || "1m",
          comment: values.body || "",
          ...(values["spent-on"] ? { spentOn: values["spent-on"] } : {}),
        }),
      },
    };
  }
  if (action === "link-github") {
    return {
      exitCode: 0,
      payload: { ok: true, data: await op.linkGitHubUrl(values.key, { url: values.url, title: values.title }) },
    };
  }
  if (action === "add-relation") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.addRelation(values.key, {
          toKeyOrId: values.to,
          type: values.type || "blocked",
          description: values.description,
        }),
      },
    };
  }
  if (action === "list") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.listWorkPackages({
          ...(values.query !== undefined ? { query: values.query } : {}),
          ...(values.status !== undefined ? { status: values.status } : {}),
          ...(values["parent-key"] ? { parentKey: values["parent-key"] } : {}),
          ...(values["page-size"] ? { pageSize: parseIntOpt(values["page-size"]) } : {}),
        }),
      },
    };
  }
  return { exitCode: 0, payload: { ok: true, data: await op.getWorkPackage(values.key) } };
}

async function handleLive(rest, deps = {}) {
  const { values } = parseArgs({
    args: rest,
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
      resolve({ exitCode: 0, payload: { ok: true, stopped: true } });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

export const COMMAND_HANDLERS = {
  openproject: handleOpenProject,
  op: handleOpenProject,
  live: handleLive,
  dashboard: handleLive,
};

export async function runCliCommand(argv, deps = {}) {
  const [command, ...rest] = argv;
  const handler = COMMAND_HANDLERS[command];
  if (handler) {
    return handler(rest, deps);
  }
  return {
    exitCode: 1,
    payload: {
      ok: false,
      error: command
        ? `Unknown command: ${command}`
        : `Missing command. Expected: ${Object.keys(COMMAND_HANDLERS).join(" | ")}`,
    },
  };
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
  runCliCommand(process.argv.slice(2))
    .then(({ exitCode, payload }) => writeJson(payload, exitCode))
    .catch((err) => writeJson({ ok: false, error: err?.message ?? String(err) }, 1));
}
