import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startGrillingSession } from "../src/grilling.mjs";

function createProjectFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-grilling-"));
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "constitution.md"), "# Project Constitution\nUse ESM.\n", "utf8");
  writeFileSync(path.join(dir, "CLAUDE.md"), "# Project Rules\nSimplicity first.\n", "utf8");
  return dir;
}

function createMockHerdrEnv({ output, idle = true } = {}) {
  const tempBase = mkdtempSync(path.join(tmpdir(), "sf-grill-herdr-"));
  let nextPane = 10;
  const paneRole = new Map();
  const paneOutputs = new Map();
  const closedPanes = [];
  const promptsDelivered = [];
  let splitCount = 0;
  const turnOutput = output ?? "❓ **Q1** - **Storage**: Which database?\n\n➡️ Postgres\n\n---";

  const exec = async (cmd, args) => {
    if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
    if (args[0] === "pane" && args[1] === "split") {
      splitCount += 1;
      const paneId = `w1:p${nextPane++}`;
      return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: paneId } } }), stderr: "" };
    }
    if (args[0] === "agent" && args[1] === "start") {
      const name = args[2];
      const paneId = args[args.indexOf("--pane") + 1];
      paneRole.set(paneId, name);
      return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: paneId } } }), stderr: "" };
    }
    if (args[0] === "agent" && args[1] === "prompt") {
      const paneId = args[2];
      const body = args[3];
      promptsDelivered.push({ paneId, role: paneRole.get(paneId), body });
      paneOutputs.set(paneId, typeof turnOutput === "function" ? turnOutput(promptsDelivered.length) : turnOutput);
      return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
    }
    if (args[0] === "agent" && args[1] === "list") {
      const agents = [...paneRole.keys()].map((paneId) => ({
        pane_id: paneId,
        agent: "opencode",
        agent_status: idle ? "idle" : "working",
      }));
      return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
    }
    if (args[0] === "agent" && args[1] === "get") {
      const paneId = args[2];
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          result: { agent: { pane_id: paneId, agent: "opencode", agent_status: idle ? "idle" : "working" } },
        }),
        stderr: "",
      };
    }
    if (args[0] === "agent" && args[1] === "read") {
      const paneId = args[2];
      return { exitCode: 0, stdout: paneOutputs.get(paneId) ?? "", stderr: "" };
    }
    if (args[0] === "pane" && args[1] === "close") {
      closedPanes.push(args[2]);
      paneRole.delete(args[2]);
      return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
    }
    throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
  };

  return { exec, tempBase, closedPanes, promptsDelivered, splitCount: () => splitCount };
}

describe("grilling session", () => {
  it("starts one Griller in a neighboring pane, asks the orchestrator, and leaves the pane open for answers", async () => {
    const repoDir = createProjectFixture();
    const mock = createMockHerdrEnv();

    try {
      const result = await startGrillingSession({
        prompt: "Add factory orchestrator",
        cwd: repoDir,
        exec: mock.exec,
        tempDir: mock.tempBase,
        pollIntervalMs: 1,
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, "questioning");
      assert.equal(result.paneId, "w1:p10");
      assert.match(result.questions, /Which database/);
      assert.match(result.answerCommand, /herdr-prompt --pane w1:p10/);
      assert.equal(mock.splitCount(), 1, "expected exactly one Griller pane");
      assert.equal(mock.promptsDelivered.length, 1, "expected one initial Griller prompt, no Expert prompt");
      assert.equal(mock.closedPanes.length, 0, "grilling pane must stay open for orchestrator answers");

      const grillerPrompt = mock.promptsDelivered[0];
      assert.match(grillerPrompt.body, /Add factory orchestrator/);
      assert.match(grillerPrompt.body, /Use ESM/);
      assert.match(grillerPrompt.body, /Simplicity first/);
      assert.match(grillerPrompt.body, /skills[\\/]grilling[\\/]SKILL\.md/);
      assert.match(grillerPrompt.body, /FRONTIER_EMPTY/);
      assert.doesNotMatch(grillerPrompt.body, /Codebase Expert/);
      assert.deepEqual(readdirSync(repoDir).sort(), ["CLAUDE.md", "docs"]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(mock.tempBase, { recursive: true, force: true });
    }
  });

  it("reports confirmation status when the Griller reaches FRONTIER_EMPTY and asks for final confirmation", async () => {
    const repoDir = createProjectFixture();
    const mock = createMockHerdrEnv({
      output:
        "FRONTIER_EMPTY\n\nSynthesis: Use Postgres.\n\n❓ **Final check** - **Did I understand you correctly?**: Is everything settled?\n\n➡️ Yes, proceed.",
    });

    try {
      const result = await startGrillingSession({
        prompt: "Add storage",
        cwd: repoDir,
        exec: mock.exec,
        tempDir: mock.tempBase,
        pollIntervalMs: 1,
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, "confirmation");
      assert.match(result.questions, /Did I understand you correctly/);
      assert.equal(mock.closedPanes.length, 0);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(mock.tempBase, { recursive: true, force: true });
    }
  });

  it("closes a newly spawned pane and reports timeout when the Griller never becomes idle", async () => {
    const repoDir = createProjectFixture();
    const mock = createMockHerdrEnv({ idle: false });

    try {
      const result = await startGrillingSession({
        prompt: "Add storage",
        cwd: repoDir,
        exec: mock.exec,
        tempDir: mock.tempBase,
        pollIntervalMs: 1,
        timeoutMs: 5,
      });

      assert.equal(result.ok, false);
      assert.equal(result.status, "timeout");
      assert.deepEqual(mock.closedPanes, ["w1:p10"]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(mock.tempBase, { recursive: true, force: true });
    }
  });

  it("rejects an empty prompt without touching Herdr", async () => {
    let called = false;
    const result = await startGrillingSession({
      prompt: "   ",
      exec: async () => {
        called = true;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, "invalid_prompt");
    assert.equal(called, false);
  });
});
