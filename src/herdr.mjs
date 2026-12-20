import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function defaultExec(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode = typeof error.code === "number" ? error.code : 1;
          resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
          return;
        }
        resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
      }
    );
  });
}

function parseJsonResponse(res, context) {
  if (res.exitCode !== 0) {
    const errText = (res.stderr || res.stdout || `${context} failed`).trim();
    throw new Error(errText);
  }
  const raw = (res.stdout || "").trim();
  if (!raw) return {};
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // try earlier line or full JSON
    }
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON from ${context}: ${err.message}`);
  }
}

export function createHerdrCoordinator({
  exec = defaultExec,
  env = process.env,
  tempDir = tmpdir(),
  pollIntervalMs = 500,
} = {}) {
  const execEnv = { ...env, MSYS_NO_PATHCONV: "1" };
  const ownedPanes = new Set();
  const tempFiles = new Set();

  async function runHerdr(args, context) {
    const res = await exec("herdr", args, { env: execEnv });
    return { res, json: parseJsonResponse(res, context) };
  }

  async function listAgents() {
    const { json } = await runHerdr(["agent", "list"], "herdr agent list");
    return json?.result?.agents ?? [];
  }

  async function listPanes(workspaceId) {
    const args = ["pane", "list"];
    if (workspaceId) {
      args.push("--workspace", workspaceId);
    }
    const { json } = await runHerdr(args, "herdr pane list");
    return json?.result?.panes ?? [];
  }

  async function getAgent(target) {
    const { json } = await runHerdr(["agent", "get", target], `herdr agent get ${target}`);
    return json?.result?.agent ?? null;
  }

  async function getAgentStatus(paneId) {
    const agents = await listAgents();
    const listEntry = agents.find((entry) => entry.pane_id === paneId);
    if (!listEntry) {
      return {
        ok: false,
        paneId,
        status: "unknown",
        consistent: false,
        error: `Pane ${paneId} not found in agent list`,
      };
    }
    const detail = await getAgent(paneId);
    if (!detail || detail.pane_id !== paneId) {
      return {
        ok: false,
        paneId,
        status: listEntry.agent_status ?? "unknown",
        consistent: false,
        error: `Agent get mismatch for ${paneId}`,
      };
    }
    return {
      ok: true,
      paneId,
      status: detail.agent_status ?? "unknown",
      listStatus: listEntry.agent_status ?? "unknown",
      consistent: listEntry.agent_status === detail.agent_status,
      agent: detail,
    };
  }

  async function spawnClaudePane({
    name,
    cwd = process.cwd(),
    direction = "right",
    sourcePane = "--current",
    agentArgs = [],
  } = {}) {
    const splitArgs = ["pane", "split"];
    if (sourcePane === "--current") {
      splitArgs.push("--current");
    } else {
      splitArgs.push("--pane", sourcePane);
    }
    splitArgs.push("--direction", direction, "--cwd", cwd, "--no-focus");

    const { json: splitJson } = await runHerdr(splitArgs, "herdr pane split");
    const paneId = splitJson?.result?.pane?.pane_id;
    if (!paneId) {
      throw new Error("herdr pane split did not return result.pane.pane_id");
    }
    ownedPanes.add(paneId);

    const agentName = name || `sf-${randomUUID().slice(0, 8)}`;
    const startArgs = ["agent", "start", agentName, "--kind", "claude", "--pane", paneId];
    if (agentArgs.length > 0) {
      startArgs.push("--", ...agentArgs);
    }
    await runHerdr(startArgs, `herdr agent start ${agentName}`);

    return { paneId, name: agentName, reused: false };
  }

  async function acquireClaudePane({
    name,
    cwd = process.cwd(),
    workspaceId,
    direction = "right",
    reuseIdle = false,
    excludePaneIds = [],
    agentArgs = [],
  } = {}) {
    if (reuseIdle && workspaceId) {
      const excluded = new Set(excludePaneIds);
      const panes = await listPanes(workspaceId);
      const idlePane = panes.find(
        (p) =>
          p.workspace_id === workspaceId &&
          p.agent === "claude" &&
          (p.agent_status === "idle" || p.agent_status === "done") &&
          !p.focused &&
          !excluded.has(p.pane_id)
      );
      if (idlePane) {
        await runHerdr(["agent", "prompt", idlePane.pane_id, "/clear", "--wait"], `herdr agent prompt ${idlePane.pane_id} /clear`);
        return { paneId: idlePane.pane_id, name: name || idlePane.pane_id, reused: true };
      }
    }
    return spawnClaudePane({ name, cwd, direction, agentArgs });
  }

  async function sendPrompt(target, promptText, { wait = true, timeoutMs } = {}) {
    const promptPath = path.join(tempDir, `sf-prompt-${randomUUID()}.txt`);
    await writeFile(promptPath, promptText, "utf8");
    tempFiles.add(promptPath);

    try {
      const instruction = `Read and execute the full instructions in the file at ${promptPath}`;
      const args = ["agent", "prompt", target, instruction];
      if (wait) {
        args.push("--wait");
      }
      if (Number.isInteger(timeoutMs) && timeoutMs > 0) {
        args.push("--timeout", String(timeoutMs));
      }
      const { json } = await runHerdr(args, `herdr agent prompt ${target}`);
      return { ok: true, target, promptPath, result: json?.result ?? json };
    } finally {
      await unlink(promptPath).catch(() => {});
      tempFiles.delete(promptPath);
    }
  }

  async function readRawOutput(target, { lines = 120, source = "recent-unwrapped" } = {}) {
    const res = await exec(
      "herdr",
      ["agent", "read", target, "--source", source, "--lines", String(lines)],
      { env: execEnv }
    );
    if (res.exitCode !== 0) {
      throw new Error((res.stderr || res.stdout || `herdr agent read ${target} failed`).trim());
    }
    return res.stdout ?? "";
  }

  async function readOutput(target, { lines = 120, source = "recent-unwrapped", fallbackIfMissing } = {}) {
    const text = await readRawOutput(target, { lines, source });
    if (!fallbackIfMissing) {
      return { source, text };
    }
    const markerMissing =
      fallbackIfMissing instanceof RegExp
        ? !fallbackIfMissing.test(text)
        : !text.includes(fallbackIfMissing);
    if (!markerMissing) {
      return { source, text };
    }

    const outputPath = path.join(tempDir, `sf-output-${randomUUID()}.md`);
    tempFiles.add(outputPath);
    try {
      await runHerdr(
        [
          "agent",
          "prompt",
          target,
          `Write your complete response to ${outputPath} as Markdown and reply only with the file path.`,
          "--wait",
        ],
        `herdr agent prompt fallback ${target}`
      );
      const fallbackText = await readFile(outputPath, "utf8");
      return { source: "temp-file", text: fallbackText };
    } finally {
      await unlink(outputPath).catch(() => {});
      tempFiles.delete(outputPath);
    }
  }

  async function waitForCompletion(paneId, { timeoutMs = 120_000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const check = await getAgentStatus(paneId);
      if (check.ok && check.consistent) {
        if (check.status === "idle" || check.status === "done") {
          return { ok: true, paneId, status: check.status };
        }
        if (check.status === "blocked") {
          const output = await readRawOutput(paneId, { lines: 80 }).catch(() => "");
          return { ok: false, reason: "blocked", paneId, status: "blocked", output };
        }
      }
      if (Date.now() >= deadline) {
        return {
          ok: false,
          reason: "timeout",
          paneId,
          status: check.status ?? "unknown",
        };
      }
      await delay(pollIntervalMs);
    }
  }

  async function closePane(paneId) {
    await runHerdr(["pane", "close", paneId], `herdr pane close ${paneId}`);
    ownedPanes.delete(paneId);
  }

  async function cleanup() {
    const errors = [];
    for (const paneId of [...ownedPanes]) {
      try {
        await closePane(paneId);
      } catch (err) {
        errors.push({ paneId, error: err.message });
      }
    }
    for (const filePath of [...tempFiles]) {
      await unlink(filePath).catch(() => {});
      tempFiles.delete(filePath);
    }
    return { ok: errors.length === 0, errors };
  }

  return {
    listAgents,
    listPanes,
    getAgent,
    getAgentStatus,
    spawnClaudePane,
    acquireClaudePane,
    sendPrompt,
    readOutput,
    waitForCompletion,
    closePane,
    cleanup,
  };
}
