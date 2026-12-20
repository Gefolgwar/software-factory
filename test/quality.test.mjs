import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runQualityLoop, parseQualityFindings } from "../src/quality.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function createQualityRepo({ defaultBranch = "main", maxReworkPasses = 2 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-qual-repo-"));
  git(dir, ["init", "-b", defaultBranch]);
  git(dir, ["config", "user.name", "Factory Test"]);
  git(dir, ["config", "user.email", "factory@example.com"]);
  git(dir, ["config", "core.autocrlf", "false"]);

  mkdirSync(path.join(dir, ".claude"), { recursive: true });
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(
    path.join(dir, ".claude", "factory.json"),
    JSON.stringify({
      openproject: {
        project: "software-factory",
        types: { parent: "Feature", subTask: "Task" },
        statuses: {
          todo: "New",
          inProgress: "In progress",
          inReview: "In testing",
          done: "Closed",
          blocked: "On hold",
        },
      },
      git: { defaultBranch, branchPattern: "feat/<slug>" },
      checks: {
        test: 'node -e "process.exit(0)"',
        lint: 'node -e "process.exit(0)"',
      },
      maxConcurrency: 2,
      maxReworkPasses,
    }),
    "utf8"
  );
  writeFileSync(
    path.join(dir, "docs", "constitution.md"),
    "# Project Constitution\n- Use zero-dependency Node.js ESM.\n- Keep modules cohesive.\n",
    "utf8"
  );
  writeFileSync(path.join(dir, "src", "auth.mjs"), "export function login(user) { return Boolean(user); }\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: init"]);

  git(dir, ["checkout", "-b", "feat/audit-auth"]);
  writeFileSync(
    path.join(dir, "src", "auth.mjs"),
    "export function login(user) {\n  if (!user) return false;\n  return user.active === true;\n}\n",
    "utf8"
  );
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "feat(auth): validate active flag (#1, OP#1)"]);
  return dir;
}

describe("3-stage headless quality loop", () => {
  it("runs Stage 1 (dual-axis Code Review) -> Stage 2 (Architecture) -> Stage 3 (Security) sequentially in fresh panes and completes cleanly with zero repo clutter", async () => {
    const repoDir = createQualityRepo();
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-qual-wt-"));
    const capturedPrompts = [];
    const closedPanes = [];
    let paneCounter = 1;

    const mockExec = async (cmd, args) => {
      if (cmd === "gh") {
        const endpoint = args[1] || "";
        if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              id: 1001,
              number: 1,
              title: "Spec: Validate active user on login",
              body: "## Solution\nReject inactive users during login.",
              state: "open",
              labels: [{ name: "spec" }],
            }),
            stderr: "",
          };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      }
      if (cmd === "herdr") {
        if (args[0] === "pane" && args[1] === "split") {
          const paneId = `w1:q${paneCounter++}`;
          return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: paneId } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "start") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "prompt") {
          const instruction = args[3] || "";
          const match = instruction.match(/at\s+(.+)$/);
          const promptContent = match ? readFileSync(match[1].trim(), "utf8") : instruction;
          capturedPrompts.push({ paneId: args[2], prompt: promptContent });
          return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "list") {
          const agents = [1, 2, 3].map((i) => ({ pane_id: `w1:q${i}`, agent: "claude", agent_status: "idle" }));
          return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "get") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "read") {
          if (args[2] === "w1:q1") {
            return { exitCode: 0, stdout: JSON.stringify({ standards: [], spec: [], summary: "Both axes clean" }), stderr: "" };
          }
          return { exitCode: 0, stdout: JSON.stringify({ findings: [], summary: "Clean" }), stderr: "" };
        }
        if (args[0] === "pane" && args[1] === "close") {
          closedPanes.push(args[2]);
          return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
        }
      }
      throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
    };

    try {
      const result = await runQualityLoop({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/audit-auth",
        tempBase,
        pollIntervalMs: 1,
        env: {
          ...process.env,
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret",
        },
        exec: mockExec,
      });

      assert.equal(result.ok, true);
      assert.equal(result.escalated, false);
      assert.equal(result.totalPasses, 0);
      assert.deepEqual(
        result.stages.map((s) => s.stage),
        ["review", "architecture", "security"]
      );
      assert.equal(capturedPrompts.length, 3);

      // Stage 1: dual-axis Standards (constitution.md + Fowler baseline) & Spec
      assert.match(capturedPrompts[0].prompt, /Mysterious Name/);
      assert.match(capturedPrompts[0].prompt, /Feature Envy/);
      assert.match(capturedPrompts[0].prompt, /docs\/constitution\.md/);
      assert.match(capturedPrompts[0].prompt, /Spec: Validate active user on login/);
      assert.match(capturedPrompts[0].prompt, /src\/auth\.mjs/);

      // Stage 2: Architecture scoped to touched files with codebase-design vocabulary, no browser/HTML
      assert.match(capturedPrompts[1].prompt, /codebase-design|deepening/i);
      assert.match(capturedPrompts[1].prompt, /\bmodule\b/i);
      assert.match(capturedPrompts[1].prompt, /\bseam\b/i);
      assert.match(capturedPrompts[1].prompt, /\bdepth\b/i);
      assert.match(capturedPrompts[1].prompt, /src\/auth\.mjs/);
      assert.match(capturedPrompts[1].prompt, /do not.*HTML|no.*HTML/i);
      assert.match(capturedPrompts[1].prompt, /do not.*browser|no.*browser/i);

      // Stage 3: Security diff-scoped, no CLAUDE-SECURITY-* folders, no auto-patching
      assert.match(capturedPrompts[2].prompt, /CLAUDE-SECURITY-/);
      assert.match(capturedPrompts[2].prompt, /src\/auth\.mjs/);
      assert.match(capturedPrompts[2].prompt, /do not.*patch|do not edit|Finding/i);

      // Fresh panes cleaned up and zero repo clutter
      assert.deepEqual(closedPanes, ["w1:q1", "w1:q2", "w1:q3"]);
      assert.deepEqual(readdirSync(repoDir).sort(), [".claude", ".git", "docs", "src"]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("feeds findings from any stage into runFindingsEngine, re-verifies, and escalates when rework cap (2/stage, 3 total) is exceeded", async () => {
    const repoDir = createQualityRepo({ maxReworkPasses: 2 });
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-qual-rework-"));
    let reviewCalls = 0;
    const engineCalls = [];
    let paneCounter = 1;
    const activePanes = new Set();

    const mockExec = async (cmd, args) => {
      if (cmd === "gh") {
        if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/1") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ id: 1001, number: 1, title: "Spec: Auth", body: "Check active flag", state: "open", labels: [] }),
            stderr: "",
          };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      }
      if (cmd === "herdr") {
        if (args[0] === "pane" && args[1] === "split") {
          const id = `w1:r${paneCounter++}`;
          activePanes.add(id);
          return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: id } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "start") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "prompt") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "list") {
          const agents = [...activePanes].map((paneId) => ({ pane_id: paneId, agent: "claude", agent_status: "idle" }));
          return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "get") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "read") {
          if (args[2] === "w1:r1") {
            reviewCalls += 1;
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                standards: [{ title: "Mysterious Name in auth.mjs", file: "src/auth.mjs", severity: "medium", description: "Rename user param" }],
                spec: [{ title: "Missing null check", file: "src/auth.mjs", severity: "high", description: "Spec requires rejecting null user" }],
                summary: "2 review findings",
              }),
              stderr: "",
            };
          }
          if (args[2] === "w1:r2") {
            reviewCalls += 1;
            return { exitCode: 0, stdout: JSON.stringify({ standards: [], spec: [], summary: "Review clean after fix" }), stderr: "" };
          }
          return { exitCode: 0, stdout: JSON.stringify({ findings: [], summary: "Clean" }), stderr: "" };
        }
        if (args[0] === "pane" && args[1] === "close") {
          activePanes.delete(args[2]);
          return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
        }
      }
      throw new Error(`Unexpected exec: ${cmd}`);
    };

    try {
      const okResult = await runQualityLoop({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/audit-auth",
        tempBase,
        timeoutMs: 2000,
        pollIntervalMs: 1,
        exec: mockExec,
        findingsRunner: async (opts) => {
          engineCalls.push({ stage: opts.stage, stagePass: opts.stagePass, totalPasses: opts.totalPasses, count: opts.findings.length });
          return {
            ok: true,
            escalated: false,
            stage: opts.stage,
            stageLabel: `factory:${opts.stage}`,
            resolved: [{ issueNumber: 101, openProjectKey: "OP#101", commitSha: "abc1234" }],
            escalatedFindings: [],
          };
        },
      });

      assert.equal(okResult.ok, true);
      assert.equal(okResult.totalPasses, 1);
      assert.equal(reviewCalls, 2);
      assert.deepEqual(engineCalls, [{ stage: "review", stagePass: 1, totalPasses: 1, count: 2 }]);
      assert.equal(okResult.stages[0].passes, 1);
      assert.equal(okResult.stages[0].resolved.length, 1);

      // Now test escalation when Stage 3 persistently reports findings beyond cap (maxReworkPasses=2 -> stagePass=3 escalates)
      let persistentCalls = 0;
      const persistentExec = async (cmd, args) => {
        if (cmd === "herdr" && args[0] === "agent" && args[1] === "read") {
          persistentCalls += 1;
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              findings: [{ title: "Unsanitized token", file: "src/auth.mjs", severity: "high", description: "Still exposed" }],
              summary: "1 security finding",
            }),
            stderr: "",
          };
        }
        return mockExec(cmd, args);
      };

      const capEngineCalls = [];
      const escalatedRes = await runQualityLoop({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/audit-auth",
        startStage: "security",
        tempBase,
        pollIntervalMs: 1,
        exec: persistentExec,
        findingsRunner: async (opts) => {
          capEngineCalls.push({ stage: opts.stage, stagePass: opts.stagePass, totalPasses: opts.totalPasses });
          if (opts.stagePass > 2) {
            return {
              ok: false,
              escalated: true,
              stage: opts.stage,
              stageLabel: "factory:security",
              resolved: [],
              escalatedFindings: [{ issueNumber: 205, openProjectKey: "OP#205", reason: "Rework cap exceeded" }],
            };
          }
          return {
            ok: true,
            escalated: false,
            stage: opts.stage,
            stageLabel: "factory:security",
            resolved: [{ issueNumber: 200 + opts.stagePass, openProjectKey: `OP#20${opts.stagePass}` }],
            escalatedFindings: [],
          };
        },
      });

      assert.equal(escalatedRes.ok, false);
      assert.equal(escalatedRes.escalated, true);
      assert.equal(escalatedRes.failedStage, "security");
      assert.equal(persistentCalls, 3);
      assert.deepEqual(capEngineCalls, [
        { stage: "security", stagePass: 1, totalPasses: 1 },
        { stage: "security", stagePass: 2, totalPasses: 2 },
        { stage: "security", stagePass: 3, totalPasses: 3 },
      ]);
      assert.equal(escalatedRes.escalatedFindings[0].issueNumber, 205);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("supports idle workspace pane reuse via /clear when reuseIdle + workspaceId are set and parses fenced JSON", async () => {
    const repoDir = createQualityRepo();
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-qual-reuse-"));
    const herdrCalls = [];

    const mockExec = async (cmd, args) => {
      if (cmd === "gh") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ id: 1001, number: 1, title: "Spec: Auth", body: "Check", state: "open", labels: [] }),
          stderr: "",
        };
      }
      if (cmd === "herdr") {
        herdrCalls.push(args);
        if (args[0] === "pane" && args[1] === "list") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              result: {
                panes: [{ pane_id: "w1:idle1", workspace_id: "w1", agent: "claude", agent_status: "idle", focused: false }],
              },
            }),
            stderr: "",
          };
        }
        if (args[0] === "agent" && args[1] === "prompt") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "list") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:idle1", agent: "claude", agent_status: "idle" }] } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "get") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:idle1", agent: "claude", agent_status: "idle" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "read") {
          return { exitCode: 0, stdout: "```json\n{\"standards\":[],\"spec\":[],\"findings\":[],\"summary\":\"ok\"}\n```", stderr: "" };
        }
        if (args[0] === "pane" && (args[1] === "split" || args[1] === "close")) {
          throw new Error("Should reuse idle pane and not split/close it");
        }
      }
      throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
    };

    try {
      const res = await runQualityLoop({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/audit-auth",
        workspaceId: "w1",
        reuseIdle: true,
        tempBase,
        pollIntervalMs: 1,
        exec: mockExec,
      });

      assert.equal(res.ok, true);
      const clearCalls = herdrCalls.filter((a) => a[0] === "agent" && a[1] === "prompt" && a[3] === "/clear");
      assert.equal(clearCalls.length, 3);
      assert.deepEqual(parseQualityFindings("review", '{"standards":[{"title":"x"}],"spec":[]}').findings.length, 1);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("handles fix-mode multi-commit ranges, avoids silent diff truncation loss, matches JSON markers accurately, and respects initialTotalPasses", async () => {
    const repoDir = createQualityRepo({ defaultBranch: "main", maxReworkPasses: 2 });
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-qual-multi-"));
    // Switch to main and create 2 commits directly on main (fix mode on defaultBranch)
    git(repoDir, ["checkout", "main"]);
    writeFileSync(path.join(repoDir, "src", "fix1.mjs"), "export const fix1 = 1;\n", "utf8");
    git(repoDir, ["add", "src/fix1.mjs"]);
    git(repoDir, ["commit", "-m", "fix: slice 1 (#10, OP#10)"]);
    const largeContent = "// " + "x".repeat(26_000) + "\nexport const fix2 = 2;\n";
    writeFileSync(path.join(repoDir, "src", "fix2.mjs"), largeContent, "utf8");
    git(repoDir, ["add", "src/fix2.mjs"]);
    git(repoDir, ["commit", "-m", "fix: slice 2 (#11, OP#11)"]);

    const capturedPrompts = [];
    let fallbackTriggered = false;
    let paneSeq = 1;

    const mockExec = async (cmd, args) => {
      if (cmd === "gh") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ id: 1, number: 1, title: "Spec: Fix mode multi", body: "Fix two bugs", state: "open", labels: [] }),
          stderr: "",
        };
      }
      if (cmd === "herdr") {
        if (args[0] === "pane" && args[1] === "split") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: `w1:m${paneSeq++}` } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "start") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "prompt") {
          const instr = args[3] || "";
          if (instr.includes("Write your complete response")) {
            fallbackTriggered = true;
            const match = instr.match(/to ([^\s"]+)/i);
            writeFileSync(match[1], JSON.stringify({ standards: [], spec: [], summary: "Fallback clean" }), "utf8");
          } else {
            const match = instr.match(/at ([^\s"]+)/);
            if (match) capturedPrompts.push(readFileSync(match[1], "utf8"));
          }
          return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "list") {
          const agents = [1, 2, 3].map((i) => ({ pane_id: `w1:m${i}`, agent: "claude", agent_status: "idle" }));
          return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "get") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "read") {
          if (args[2] === "w1:m1") {
            // Contains '{' in prose/code, but NO JSON payload marker -> must trigger fallback!
            return { exitCode: 0, stdout: "Checking function foo() { return 1; } ...", stderr: "" };
          }
          return { exitCode: 0, stdout: JSON.stringify({ findings: [{ title: "Need check", severity: "low", description: "detail" }], summary: "1 finding" }), stderr: "" };
        }
        if (args[0] === "pane" && args[1] === "close") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
        }
      }
      throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
    };

    try {
      const res = await runQualityLoop({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "main",
        baseBranch: "main",
        initialTotalPasses: 3,
        maxTotalPasses: 3,
        ticketNumbers: [10, 11],
        tempBase,
        pollIntervalMs: 1,
        exec: mockExec,
        findingsRunner: async (opts) => {
          // initialTotalPasses=3 + 1 => totalPasses=4 > maxTotalPasses=3 -> escalated immediately
          assert.equal(opts.totalPasses, 4);
          return {
            ok: false,
            escalated: true,
            stage: opts.stage,
            stageLabel: `factory:${opts.stage}`,
            resolved: [],
            escalatedFindings: [{ issueNumber: 99, reason: "Rework cap exceeded" }],
          };
        },
      });

      assert.equal(res.ok, false);
      assert.equal(res.escalated, true);
      assert.equal(fallbackTriggered, true, "stray '{' must not suppress temp-file fallback");
      // Fix-mode multi-commit range must include BOTH fix1.mjs and fix2.mjs
      assert.match(capturedPrompts[0], /src\/fix1\.mjs/);
      assert.match(capturedPrompts[0], /src\/fix2\.mjs/);
      // Must NOT silently truncate past 24KB without notice
      assert.match(capturedPrompts[0], /export const fix2 = 2;|DIFF TRUNCATED/i);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
