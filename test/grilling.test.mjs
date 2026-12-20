import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runGrillingLoop } from "../src/grilling.mjs";

function createProjectFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-grilling-"));
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "constitution.md"), "# Project Constitution\nUse ESM.\n", "utf8");
  writeFileSync(path.join(dir, "CLAUDE.md"), "# Project Rules\nSimplicity first.\n", "utf8");
  return dir;
}

function createMockHerdrEnv({ grillerTurns, expertTurns }) {
  const tempBase = mkdtempSync(path.join(tmpdir(), "sf-grill-herdr-"));
  let nextPane = 10;
  const paneRole = new Map();
  const paneOutputs = new Map();
  const closedPanes = [];
  const promptsDelivered = [];
  let grillerIdx = 0;
  let expertIdx = 0;

  const exec = async (cmd, args) => {
    if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
    if (args[0] === "pane" && args[1] === "split") {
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
      const instruction = args[3];
      const match = instruction.match(/at ([^\s"]+)/);
      const body = match ? readFileSync(match[1], "utf8") : instruction;
      const role = paneRole.get(paneId) ?? paneId;
      promptsDelivered.push({ role, paneId, body });

      if (role.includes("griller")) {
        paneOutputs.set(paneId, grillerTurns[grillerIdx++] ?? "FRONTIER_EMPTY\nShared understanding reached.");
      } else if (role.includes("expert")) {
        paneOutputs.set(paneId, expertTurns[expertIdx++] ?? "No open items.");
      }
      return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
    }
    if (args[0] === "agent" && args[1] === "list") {
      const agents = [...paneRole.keys()].map((paneId) => ({
        pane_id: paneId,
        agent: "claude",
        agent_status: "idle",
      }));
      return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
    }
    if (args[0] === "agent" && args[1] === "get") {
      const paneId = args[2];
      return {
        exitCode: 0,
        stdout: JSON.stringify({ result: { agent: { pane_id: paneId, agent: "claude", agent_status: "idle" } } }),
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

  return { exec, tempBase, closedPanes, promptsDelivered };
}

describe("grilling loop", () => {
  it("routes technical questions from Griller to Codebase Expert, escalates batched [USER ACTION NEEDED] items to human, stops on empty frontier, and cleans up panes", async () => {
    const repoDir = createProjectFixture();
    const humanRounds = [];
    const mock = createMockHerdrEnv({
      grillerTurns: [
        "Q1: Which module format does the repo use?\nQ2: Should /factory allow overriding branch names?",
        "FRONTIER_EMPTY\nSummary: ESM confirmed by repo; branch overrides disabled by user.",
      ],
      expertTurns: [
        "ANSWER Q1: Repo uses zero-dependency Node.js ESM per docs/contribution.md.\n[USER ACTION NEEDED] Q2 - Allow branch name overrides?\nRecommendation: No, enforce feat/<slug>.",
      ],
    });

    try {
      const result = await runGrillingLoop({
        prompt: "Add factory orchestrator",
        cwd: repoDir,
        exec: mock.exec,
        tempDir: mock.tempBase,
        pollIntervalMs: 1,
        onUserActionNeeded: async (items) => {
          humanRounds.push(items);
          return "Q2: Yes, enforce feat/<slug>.";
        },
      });

      assert.equal(result.ok, true);
      assert.equal(result.rounds, 1);
      assert.equal(humanRounds.length, 1);
      assert.match(humanRounds[0][0], /Allow branch name overrides/);
      assert.match(result.summary, /ESM confirmed/);

      // Grounding check: both contribution.md and CLAUDE.md injected into initial prompts
      const grillerPrompt = mock.promptsDelivered.find((p) => p.role.includes("griller"));
      const expertPrompt = mock.promptsDelivered.find((p) => p.role.includes("expert"));
      assert.match(grillerPrompt.body, /Use ESM/);
      assert.match(grillerPrompt.body, /Simplicity first/);
      assert.match(expertPrompt.body, /Use ESM/);

      // Cleanup check: both panes closed, no files written inside repoDir
      assert.equal(mock.closedPanes.length, 2);
      assert.deepEqual(readdirSync(repoDir).sort(), ["CLAUDE.md", "docs"]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(mock.tempBase, { recursive: true, force: true });
    }
  });

  it("pauses with needsUserInput when [USER ACTION NEEDED] items exist and no interactive responder is provided", async () => {
    const repoDir = createProjectFixture();
    const mock = createMockHerdrEnv({
      grillerTurns: ["Q1: Which pricing tier should be default?"],
      expertTurns: ["[USER ACTION NEEDED] Q1 - Default pricing tier?\nRecommendation: Free tier."],
    });

    try {
      const result = await runGrillingLoop({
        prompt: "Add billing settings",
        cwd: repoDir,
        exec: mock.exec,
        tempDir: mock.tempBase,
        pollIntervalMs: 1,
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, "needs_user_input");
      assert.equal(result.userActionNeeded.length, 1);
      assert.match(result.userActionNeeded[0], /Default pricing tier/);
      assert.equal(mock.closedPanes.length, 2);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(mock.tempBase, { recursive: true, force: true });
    }
  });

  it("continues multi-round grilling via initialAnswers when resuming after needs_user_input", async () => {
    const repoDir = createProjectFixture();
    const mock = createMockHerdrEnv({
      grillerTurns: [
        "Q1: Default pricing tier?",
        "FRONTIER_EMPTY\nSummary: Pro tier confirmed.",
      ],
      expertTurns: [
        "[USER ACTION NEEDED] Q1 - Default pricing tier?\nRecommendation: Free tier.",
      ],
    });

    try {
      const result = await runGrillingLoop({
        prompt: "Add billing settings",
        cwd: repoDir,
        initialAnswers: "Q1: Use Pro tier.",
        exec: mock.exec,
        tempDir: mock.tempBase,
        pollIntervalMs: 1,
      });

      assert.equal(result.ok, true);
      assert.equal(result.status, "completed");
      assert.match(result.summary, /Pro tier confirmed/);
      const grillerPrompts = mock.promptsDelivered.filter((p) => p.role.includes("griller"));
      assert.equal(grillerPrompts.length, 2);
      assert.match(grillerPrompts[1].body, /Q1: Use Pro tier\./);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(mock.tempBase, { recursive: true, force: true });
    }
  });
});
