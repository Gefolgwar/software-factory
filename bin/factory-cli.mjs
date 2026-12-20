#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runPreflight } from "../src/preflight.mjs";
import { createHerdrCoordinator } from "../src/herdr.mjs";
import { runGrillingLoop } from "../src/grilling.mjs";

function writeJson(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  process.exitCode = exitCode;
}

async function resolvePromptText(promptArg, promptFileArg) {
  if (promptFileArg) {
    return readFile(promptFileArg, "utf8");
  }
  return promptArg ?? "";
}

export async function runCliCommand(argv, deps = {}) {
  const [command, ...rest] = argv;

  if (command === "preflight") {
    const { values } = parseArgs({
      args: rest,
      options: { cwd: { type: "string" } },
      strict: true,
    });
    const result = await runPreflight({
      cwd: values.cwd || process.cwd(),
      ...(deps.env ? { env: deps.env } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.exec ? { exec: deps.exec } : {}),
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "herdr-spawn") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        name: { type: "string" },
        direction: { type: "string" },
        workspace: { type: "string" },
        "reuse-idle": { type: "boolean" },
      },
      strict: true,
    });
    const coordinator = createHerdrCoordinator(deps);
    const pane = await coordinator.acquireClaudePane({
      cwd: values.cwd || process.cwd(),
      name: values.name,
      direction: values.direction || "right",
      workspaceId: values.workspace,
      reuseIdle: Boolean(values["reuse-idle"]),
    });
    return { exitCode: 0, payload: { ok: true, ...pane } };
  }

  if (command === "herdr-status") {
    const { values } = parseArgs({
      args: rest,
      options: { pane: { type: "string" } },
      strict: true,
    });
    if (!values.pane) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
    }
    const coordinator = createHerdrCoordinator(deps);
    const status = await coordinator.getAgentStatus(values.pane);
    return { exitCode: status.ok ? 0 : 1, payload: status };
  }

  if (command === "herdr-prompt") {
    const { values } = parseArgs({
      args: rest,
      options: {
        pane: { type: "string" },
        prompt: { type: "string" },
        "prompt-file": { type: "string" },
        wait: { type: "boolean" },
        timeout: { type: "string" },
      },
      strict: true,
    });
    if (!values.pane) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
    }
    const promptText = await resolvePromptText(values.prompt, values["prompt-file"]);
    if (!promptText) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --prompt or --prompt-file option." } };
    }
    const coordinator = createHerdrCoordinator(deps);
    const timeoutMs = values.timeout ? Number.parseInt(values.timeout, 10) : undefined;
    const result = await coordinator.sendPrompt(values.pane, promptText, {
      wait: values.wait ?? true,
      timeoutMs,
    });
    return { exitCode: 0, payload: result };
  }

  if (command === "herdr-read") {
    const { values } = parseArgs({
      args: rest,
      options: {
        pane: { type: "string" },
        lines: { type: "string" },
        source: { type: "string" },
      },
      strict: true,
    });
    if (!values.pane) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
    }
    const coordinator = createHerdrCoordinator(deps);
    const lines = values.lines ? Number.parseInt(values.lines, 10) : 120;
    const result = await coordinator.readOutput(values.pane, {
      lines,
      source: values.source || "recent-unwrapped",
    });
    return { exitCode: 0, payload: { ok: true, ...result } };
  }

  if (command === "herdr-cleanup") {
    const { values } = parseArgs({
      args: rest,
      options: { pane: { type: "string" } },
      strict: true,
    });
    if (!values.pane) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
    }
    const coordinator = createHerdrCoordinator(deps);
    await coordinator.closePane(values.pane);
    return { exitCode: 0, payload: { ok: true, closed: values.pane } };
  }

  if (command === "grill") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        prompt: { type: "string" },
        "prompt-file": { type: "string" },
        "max-rounds": { type: "string" },
        timeout: { type: "string" },
        workspace: { type: "string" },
        "reuse-idle": { type: "boolean" },
      },
      strict: true,
    });
    const promptText = await resolvePromptText(values.prompt, values["prompt-file"]);
    const result = await runGrillingLoop({
      prompt: promptText,
      cwd: values.cwd || process.cwd(),
      maxRounds: values["max-rounds"] ? Number.parseInt(values["max-rounds"], 10) : undefined,
      timeoutMs: values.timeout ? Number.parseInt(values.timeout, 10) : undefined,
      workspaceId: values.workspace,
      reuseIdle: Boolean(values["reuse-idle"]),
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  return {
    exitCode: 1,
    payload: {
      ok: false,
      error: command
        ? `Unknown command: ${command}`
        : "Missing command. Expected: preflight, herdr-spawn, herdr-status, herdr-prompt, herdr-read, herdr-cleanup, grill",
    },
  };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  runCliCommand(process.argv.slice(2))
    .then(({ exitCode, payload }) => writeJson(payload, exitCode))
    .catch((err) => writeJson({ ok: false, error: err?.message ?? String(err) }, 1));
}
