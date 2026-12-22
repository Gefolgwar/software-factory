import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHerdrCoordinator } from "../src/herdr.mjs";

describe("herdr coordinator", () => {
  it("parses pane-bound agent_status from agent list and cross-checks via agent get", async () => {
    const calls = [];
    const mockExec = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: "cli:agent:list",
            type: "agent_list",
            result: {
              agents: [
                { pane_id: "w1:p1", workspace_id: "w1", agent: "claude", agent_status: "idle" },
                { pane_id: "w1:p2", workspace_id: "w1", agent: "claude", agent_status: "working" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "get" && args[2] === "w1:p2") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: "cli:agent:get",
            type: "agent_info",
            result: {
              agent: { pane_id: "w1:p2", workspace_id: "w1", agent: "claude", agent_status: "working" },
            },
          }),
          stderr: "",
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    const coordinator = createHerdrCoordinator({ exec: mockExec });
    const status = await coordinator.getAgentStatus("w1:p2");

    assert.equal(status.ok, true);
    assert.equal(status.paneId, "w1:p2");
    assert.equal(status.status, "working");
    assert.equal(status.consistent, true);
    assert.equal(calls.length, 2);
  });

  it("reports inconsistent status when agent list and agent get disagree on agent_status", async () => {
    const mockExec = async (cmd, args) => {
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              agents: [
                { pane_id: "w1:p2", workspace_id: "w1", agent: "claude", agent_status: "done" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "get" && args[2] === "w1:p2") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              agent: { pane_id: "w1:p2", workspace_id: "w1", agent: "claude", agent_status: "working" },
            },
          }),
          stderr: "",
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    const coordinator = createHerdrCoordinator({ exec: mockExec });
    const status = await coordinator.getAgentStatus("w1:p2");

    assert.equal(status.ok, true);
    assert.equal(status.consistent, false);
    assert.equal(status.status, "working");
  });

  it("spawns sibling claude pane with --no-focus and --cwd, delivers slash/multiline prompt directly, and cleans up pane", async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-herdr-test-"));
    const calls = [];
    let observedPromptText = null;

    const mockExec = async (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts?.env });
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "split") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { pane: { pane_id: "w1:p9", workspace_id: "w1" } },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "start") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p9", agent: "claude" } } }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") {
        observedPromptText = args[3];
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: { status: "idle" } }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "close") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    try {
      const coordinator = createHerdrCoordinator({ exec: mockExec, tempDir: tempBase });
      const spawned = await coordinator.spawnClaudePane({
        name: "griller",
        cwd: "D:\\Project\\repo",
        direction: "right",
      });

      assert.equal(spawned.paneId, "w1:p9");
      assert.equal(spawned.reused, false);
      const splitCall = calls.find((c) => c.args[0] === "pane" && c.args[1] === "split");
      assert.ok(splitCall.args.includes("--no-focus"));
      assert.ok(splitCall.args.includes("--cwd"));
      assert.equal(splitCall.args[splitCall.args.indexOf("--cwd") + 1], "D:\\Project\\repo");
      assert.equal(splitCall.env.MSYS_NO_PATHCONV, "1");

      const rawPrompt = "/grilling\nLine 2 with \"quotes\" and 'single' and $VARS";
      await coordinator.sendPrompt("w1:p9", rawPrompt, { wait: true, timeoutMs: 5000 });

      assert.equal(observedPromptText, rawPrompt);
      assert.equal(
        calls.some((c) => c.args.some((a) => String(a).includes("sf-prompt"))),
        false,
        "prompt must be sent directly without a temp file"
      );
      assert.equal(
        calls.some((c) => c.args.includes("send-keys")),
        false,
        "must never use send-keys enter hacks"
      );

      await coordinator.cleanup();
      assert.ok(calls.some((c) => c.args[0] === "pane" && c.args[1] === "close" && c.args[2] === "w1:p9"));
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("reuses an idle pane in target workspace by sending /clear before dispatching and does not close reused pane on cleanup", async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-herdr-reuse-"));
    const calls = [];
    const mockExec = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              panes: [
                { pane_id: "w2:p1", workspace_id: "w2", agent: "claude", agent_status: "working", focused: true },
                { pane_id: "w2:p2", workspace_id: "w2", agent: "claude", agent_status: "idle", focused: false },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "close") {
        throw new Error("Should not close a reused pane");
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    try {
      const coordinator = createHerdrCoordinator({ exec: mockExec, tempDir: tempBase });
      const acquired = await coordinator.acquireClaudePane({
        name: "expert",
        workspaceId: "w2",
        reuseIdle: true,
        excludePaneIds: ["w2:p1"],
      });

      assert.equal(acquired.paneId, "w2:p2");
      assert.equal(acquired.reused, true);
      const promptCalls = calls.filter((c) => c.args[0] === "agent" && c.args[1] === "prompt");
      assert.equal(promptCalls.length, 1);
      assert.equal(promptCalls[0].args[2], "w2:p2");
      assert.equal(promptCalls[0].args[3], "/clear");

      await coordinator.cleanup();
      assert.equal(calls.some((c) => c.args[1] === "close"), false);
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("supports poolOnly mode across non-claude harnesses without spawning new panes and lists available space panes", async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-herdr-pool-"));
    const calls = [];
    const mockExec = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              panes: [
                { pane_id: "w5:p1", workspace_id: "w5", agent: "claude", agent_status: "working", focused: true, cwd: "/repo" },
                { pane_id: "w5:p2", workspace_id: "w5", agent: "codex", agent_status: "idle", focused: false, cwd: "/other" },
                { pane_id: "w5:p3", workspace_id: "w5", agent: "gemini", agent_status: "working", focused: false, cwd: "/repo" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "split") {
        throw new Error("poolOnly must not split panes");
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    try {
      const coordinator = createHerdrCoordinator({ exec: mockExec, tempDir: tempBase, pollIntervalMs: 1 });
      const pool = await coordinator.listAvailableSpacePanes("w5");
      assert.equal(pool.length, 2);
      assert.equal(pool[0].paneId, "w5:p2");
      assert.equal(pool[0].agent, "codex");
      assert.equal(pool[0].available, true);
      assert.equal(pool[1].available, false);

      const acquired = await coordinator.acquireClaudePane({
        cwd: "/wt/ticket-1",
        workspaceId: "w5",
        poolOnly: true,
      });
      assert.equal(acquired.paneId, "w5:p2");
      assert.equal(acquired.agent, "codex");
      assert.equal(acquired.reused, true);
      assert.ok(calls.some((c) => c.args[0] === "agent" && c.args[1] === "prompt" && c.args[2] === "w5:p2" && c.args[3] === "/new"));

      await assert.rejects(
        () =>
          coordinator.acquireClaudePane({
            cwd: "/wt/ticket-2",
            workspaceId: "w5",
            poolOnly: true,
            excludePaneIds: ["w5:p2"],
          }),
        /poolOnly mode does not spawn new panes/
      );
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("claims distinct idle panes for concurrent acquisitions and allows reuse after releasePane", async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-herdr-concurrent-"));
    const mockExec = async (cmd, args) => {
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              panes: [
                { pane_id: "w8:p1", workspace_id: "w8", agent: "claude", agent_status: "idle", focused: false, cwd: "/repo" },
                { pane_id: "w8:p2", workspace_id: "w8", agent: "claude", agent_status: "idle", focused: false, cwd: "/repo" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    try {
      const coordinator = createHerdrCoordinator({ exec: mockExec, tempDir: tempBase });
      const [first, second] = await Promise.all([
        coordinator.acquireClaudePane({ cwd: "/repo", workspaceId: "w8", poolOnly: true }),
        coordinator.acquireClaudePane({ cwd: "/repo", workspaceId: "w8", poolOnly: true }),
      ]);
      assert.notEqual(first.paneId, second.paneId);
      assert.deepEqual([first.paneId, second.paneId].sort(), ["w8:p1", "w8:p2"]);

      await assert.rejects(
        () => coordinator.acquireClaudePane({ cwd: "/repo", workspaceId: "w8", poolOnly: true }),
        /poolOnly mode does not spawn new panes/
      );

      coordinator.releasePane(first.paneId);
      const reacquired = await coordinator.acquireClaudePane({ cwd: "/repo", workspaceId: "w8", poolOnly: true });
      assert.equal(reacquired.paneId, first.paneId);

      await coordinator.sendPrompt(first.paneId, "hello after release");
      coordinator.releasePane(first.paneId);
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("creates tempDir lazily when missing, matches cwd on reuseIdle (or locks worktree path), and ignores idle panes with mismatched cwd", async () => {
    const tempParent = mkdtempSync(path.join(tmpdir(), "sf-herdr-mkdir-"));
    const nestedTemp = path.join(tempParent, "nested", "prompts");
    const calls = [];
    const mockExec = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              panes: [
                { pane_id: "w3:wrong", workspace_id: "w3", agent: "claude", agent_status: "idle", focused: false, cwd: "/other/repo" },
                { pane_id: "w3:match", workspace_id: "w3", agent: "claude", agent_status: "idle", focused: false, cwd: "/target/wt" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "split") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w3:fresh" } } }), stderr: "" };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "start") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w3:fresh" } } }), stderr: "" };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") {
        if (args[3].includes("Write your complete response")) {
          const match = args[3].match(/to ([^\s"]+)/i);
          writeFileSync(match[1], "FALLBACK_OK", "utf8");
        }
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "read") {
        return { exitCode: 0, stdout: "no marker here", stderr: "" };
      }
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "close") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    try {
      const coordinator = createHerdrCoordinator({ exec: mockExec, tempDir: nestedTemp });
      // sendPrompt delivers directly without touching tempDir
      await coordinator.sendPrompt("w3:match", "hello world");

      // readOutput fallback into non-existent nestedTemp subdirectory must succeed
      const nestedFallback = path.join(tempParent, "nested2", "out");
      const fallbackCoord = createHerdrCoordinator({ exec: mockExec, tempDir: nestedFallback });
      const readRes = await fallbackCoord.readOutput("w3:match", { fallbackIfMissing: "FALLBACK_OK" });
      assert.equal(readRes.source, "temp-file");
      assert.equal(existsSync(nestedFallback), true);

      // reuseIdle with matching cwd reuses w3:match
      const reused = await coordinator.acquireClaudePane({
        cwd: "/target/wt",
        workspaceId: "w3",
        reuseIdle: true,
      });
      assert.equal(reused.paneId, "w3:match");
      assert.equal(reused.reused, true);

      // reuseIdle with unmatched cwd does NOT reuse w3:wrong; spawns fresh pane instead
      const spawned = await coordinator.acquireClaudePane({
        cwd: "/brand/new/wt",
        workspaceId: "w3",
        reuseIdle: true,
      });
      assert.equal(spawned.paneId, "w3:fresh");
      assert.equal(spawned.reused, false);
      await coordinator.cleanup();
    } finally {
      rmSync(tempParent, { recursive: true, force: true });
    }
  });

  it("handles blocked UI state and timeout during waitForCompletion without falsely declaring done", async () => {
    let pollCount = 0;
    const mockExec = async (cmd, args) => {
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "list") {
        pollCount += 1;
        const status = pollCount === 1 ? "working" : "blocked";
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { agents: [{ pane_id: "w1:p5", agent: "claude", agent_status: status }] },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "get") {
        const status = pollCount === 1 ? "working" : "blocked";
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { agent: { pane_id: "w1:p5", agent: "claude", agent_status: status } },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "read") {
        return {
          exitCode: 0,
          stdout: "Allow bash tool execution? [y/n]",
          stderr: "",
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    const coordinator = createHerdrCoordinator({ exec: mockExec, pollIntervalMs: 1 });
    const blockedRes = await coordinator.waitForCompletion("w1:p5", { timeoutMs: 200 });

    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.reason, "blocked");
    assert.equal(blockedRes.status, "blocked");
    assert.match(blockedRes.output, /Allow bash tool execution/);

    const alwaysWorkingExec = async (cmd, args) => {
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { agents: [{ pane_id: "w1:p6", agent: "claude", agent_status: "working" }] },
          }),
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "get") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { agent: { pane_id: "w1:p6", agent: "claude", agent_status: "working" } },
          }),
          stderr: "",
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    const timeoutCoordinator = createHerdrCoordinator({ exec: alwaysWorkingExec, pollIntervalMs: 1 });
    const timeoutRes = await timeoutCoordinator.waitForCompletion("w1:p6", { timeoutMs: 20 });

    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.reason, "timeout");
  });

  it("reads output with recent-unwrapped and falls back to temp-file markdown output when marker is missing", async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-herdr-read-"));
    let promptCalls = 0;
    let fallbackFilePath = null;

    const mockExec = async (cmd, args) => {
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "read") {
        assert.ok(args.includes("--source"));
        assert.equal(args[args.indexOf("--source") + 1], "recent-unwrapped");
        return {
          exitCode: 0,
          stdout: "truncated alternate screen output without marker",
          stderr: "",
        };
      }
      if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") {
        promptCalls += 1;
        const match = args[3].match(/write your complete response to ([^\s"]+)/i);
        fallbackFilePath = match[1];
        writeFileSync(fallbackFilePath, "FULL_MARKDOWN_RESPONSE\nQ1: resolved", "utf8");
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    try {
      const coordinator = createHerdrCoordinator({ exec: mockExec, tempDir: tempBase });
      const output = await coordinator.readOutput("w1:p7", {
        lines: 120,
        fallbackIfMissing: "FULL_MARKDOWN_RESPONSE",
      });

      assert.equal(promptCalls, 1);
      assert.equal(output.source, "temp-file");
      assert.match(output.text, /FULL_MARKDOWN_RESPONSE/);
      assert.equal(existsSync(fallbackFilePath), false, "fallback temp file should be cleaned up after read");
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
