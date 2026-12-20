import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCliCommand } from "../bin/factory-cli.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(rootDir, "bin", "factory-cli.mjs");

function runCli(args, { cwd = rootDir, env = {} } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      { cwd, env: { ...process.env, ...env }, windowsHide: true },
      (error, stdout, stderr) => {
        const exitCode = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ exitCode, stdout, stderr });
      }
    );
  });
}

describe("factory-cli entrypoint", () => {
  it("runs preflight, emits deterministic JSON on stdout, exits non-zero on failure, and writes no repo clutter", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-"));
    mkdirSync(path.join(dir, ".claude"), { recursive: true });
    writeFileSync(path.join(dir, ".claude", "factory.json"), JSON.stringify({ openproject: {} }));

    try {
      const result = await runCli(["preflight", "--cwd", dir], {
        env: {
          HERDR_ENV: "0",
          OPENPROJECT_BASE_URL: "",
          OPENPROJECT_API_TOKEN: "",
        },
      });

      assert.notEqual(result.exitCode, 0);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.gates.herdr.ok, false);
      assert.equal(payload.gates.config.ok, false);
      assert.ok(Array.isArray(payload.gates.config.errors));
      assert.deepEqual(readdirSync(dir), [".claude"]);
      assert.deepEqual(readdirSync(path.join(dir, ".claude")), ["factory.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits non-zero with structured JSON error for unknown subcommands", async () => {
    const result = await runCli(["unknown-cmd"]);
    assert.notEqual(result.exitCode, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false);
    assert.match(payload.error, /Unknown command/);
  });

  it("exits non-zero with structured JSON error for invalid openproject or github subcommands without writing repo clutter", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-trackers-"));
    try {
      const opRes = await runCli(["openproject", "unknown-action", "--cwd", dir], {
        env: { OPENPROJECT_BASE_URL: "", OPENPROJECT_API_TOKEN: "" },
      });
      assert.notEqual(opRes.exitCode, 0);
      const opPayload = JSON.parse(opRes.stdout);
      assert.equal(opPayload.ok, false);
      assert.match(opPayload.error, /Unknown openproject action/);

      const ghRes = await runCli(["github", "unknown-action", "--cwd", dir]);
      assert.notEqual(ghRes.exitCode, 0);
      const ghPayload = JSON.parse(ghRes.stdout);
      assert.equal(ghPayload.ok, false);
      assert.match(ghPayload.error, /Unknown github action/);

      assert.deepEqual(readdirSync(dir), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exposes herdr-spawn, herdr-status, herdr-prompt, herdr-read, herdr-cleanup, and grill returning structured JSON", async () => {
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-cli-herdr-"));
    mkdirSync(path.join(tempBase, "docs"), { recursive: true });
    writeFileSync(path.join(tempBase, "docs", "constitution.md"), "# Constitution\n", "utf8");

    const mockExec = async (cmd, args) => {
      if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
      if (args[0] === "pane" && args[1] === "split") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p3" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "start") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p3" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              agents: [
                { pane_id: "w1:p3", agent: "claude", agent_status: "idle" },
                { pane_id: "w1:p4", agent: "claude", agent_status: "idle" },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (args[0] === "agent" && args[1] === "get") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }),
          stderr: "",
        };
      }
      if (args[0] === "agent" && args[1] === "prompt") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "read") {
        return { exitCode: 0, stdout: "FRONTIER_EMPTY\nDone.", stderr: "" };
      }
      if (args[0] === "pane" && args[1] === "close") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected args: ${args.join(" ")}`);
    };

    try {
      const spawnRes = await runCliCommand(["herdr-spawn", "--cwd", tempBase, "--name", "worker"], {
        exec: mockExec,
        tempDir: tempBase,
      });
      assert.equal(spawnRes.exitCode, 0);
      assert.equal(spawnRes.payload.ok, true);
      assert.equal(spawnRes.payload.paneId, "w1:p3");

      const statusRes = await runCliCommand(["herdr-status", "--pane", "w1:p3"], { exec: mockExec });
      assert.equal(statusRes.exitCode, 0);
      assert.equal(statusRes.payload.status, "idle");
      assert.equal(statusRes.payload.consistent, true);

      const promptRes = await runCliCommand(
        ["herdr-prompt", "--pane", "w1:p3", "--prompt", "/tdd slice 1"],
        { exec: mockExec, tempDir: tempBase }
      );
      assert.equal(promptRes.exitCode, 0);
      assert.equal(promptRes.payload.ok, true);

      const readRes = await runCliCommand(["herdr-read", "--pane", "w1:p3", "--lines", "50"], { exec: mockExec });
      assert.equal(readRes.exitCode, 0);
      assert.match(readRes.payload.text, /FRONTIER_EMPTY/);

      const cleanupRes = await runCliCommand(["herdr-cleanup", "--pane", "w1:p3"], { exec: mockExec });
      assert.equal(cleanupRes.exitCode, 0);
      assert.equal(cleanupRes.payload.ok, true);

      const grillRes = await runCliCommand(
        ["grill", "--cwd", tempBase, "--prompt", "Add telemetry"],
        { exec: mockExec, tempDir: tempBase, pollIntervalMs: 1 }
      );
      assert.equal(grillRes.exitCode, 0);
      assert.equal(grillRes.payload.ok, true);
      assert.equal(grillRes.payload.status, "completed");
    } finally {
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("exposes herdr-pool and skills-list returning structured JSON", async () => {
    const mockExec = async (cmd, args) => {
      if (cmd === "herdr" && args[0] === "pane" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              panes: [
                { pane_id: "w1:p2", workspace_id: "w1", agent: "codex", agent_status: "idle", focused: false, cwd: rootDir },
              ],
            },
          }),
          stderr: "",
        };
      }
      throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
    };

    const poolRes = await runCliCommand(["herdr-pool", "--workspace", "w1"], { exec: mockExec });
    assert.equal(poolRes.exitCode, 0);
    assert.equal(poolRes.payload.ok, true);
    assert.equal(poolRes.payload.panes.length, 1);
    assert.equal(poolRes.payload.panes[0].agent, "codex");

    const skillsRes = await runCliCommand(["skills-list", "--cwd", rootDir, "--query", "tdd"]);
    assert.equal(skillsRes.exitCode, 0);
    assert.equal(skillsRes.payload.ok, true);
    assert.ok(skillsRes.payload.skills.some((s) => s.name === "tdd"));
    assert.ok(skillsRes.payload.matched.some((s) => s.name === "tdd"));
  });

  it("exposes worktree-branch, worktree-create, worktree-merge, worktree-cleanup, and execute returning structured JSON", async () => {
    const repoDir = mkdtempSync(path.join(tmpdir(), "sf-cli-wt-"));
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-cli-wt-base-"));
    const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Factory Test"]);
    git(repoDir, ["config", "user.email", "factory@example.com"]);
    git(repoDir, ["config", "core.autocrlf", "false"]);
    mkdirSync(path.join(repoDir, ".claude"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".claude", "factory.json"),
      JSON.stringify({
        openproject: {
          project: "software-factory",
          types: { parent: "Feature", subTask: "Task" },
          statuses: { todo: "New", inProgress: "In progress", inReview: "In testing", done: "Closed", blocked: "On hold" },
        },
        git: { defaultBranch: "main", branchPattern: "feat/<slug>" },
        checks: { test: "node -e \"process.exit(0)\"", lint: "node -e \"process.exit(0)\"" },
        maxConcurrency: 3,
        maxReworkPasses: 2,
      }),
      "utf8"
    );
    writeFileSync(path.join(repoDir, "README.md"), "# Init\n", "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "chore: init"]);

    try {
      const branchRes = await runCliCommand([
        "worktree-branch",
        "--cwd",
        repoDir,
        "--mode",
        "feat",
        "--slug",
        "cli-slice",
        "--default-branch",
        "main",
      ]);
      assert.equal(branchRes.exitCode, 0);
      assert.equal(branchRes.payload.ok, true);
      assert.equal(branchRes.payload.branch, "feat/cli-slice");

      const createRes = await runCliCommand([
        "worktree-create",
        "--cwd",
        repoDir,
        "--target-branch",
        "feat/cli-slice",
        "--issue",
        "55",
        "--temp-base",
        tempBase,
      ]);
      assert.equal(createRes.exitCode, 0);
      assert.equal(createRes.payload.ok, true);
      assert.equal(existsSync(createRes.payload.worktreePath), true);

      writeFileSync(path.join(createRes.payload.worktreePath, "added.txt"), "ok\n", "utf8");

      const mergeRes = await runCliCommand([
        "worktree-merge",
        "--cwd",
        repoDir,
        "--target-branch",
        "feat/cli-slice",
        "--worktree",
        createRes.payload.worktreePath,
        "--branch",
        createRes.payload.branch,
        "--title",
        "feat: cli worktree",
        "--issue",
        "55",
        "--op-key",
        "OP#55",
      ]);
      assert.equal(mergeRes.exitCode, 0);
      assert.equal(mergeRes.payload.ok, true);
      assert.match(mergeRes.payload.commitSha, /^[0-9a-f]{7,40}$/);

      const cleanupRes = await runCliCommand([
        "worktree-cleanup",
        "--cwd",
        repoDir,
        "--worktree",
        createRes.payload.worktreePath,
        "--branch",
        createRes.payload.branch,
      ]);
      assert.equal(cleanupRes.exitCode, 0);
      assert.equal(cleanupRes.payload.ok, true);
      assert.equal(existsSync(createRes.payload.worktreePath), false);

      const execRes = await runCliCommand(
        [
          "execute",
          "--cwd",
          repoDir,
          "--parent",
          "1",
          "--repo",
          "Gefolgwar/software-factory",
          "--mode",
          "fix",
          "--temp-base",
          tempBase,
        ],
        {
          env: {
            ...process.env,
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: async (cmd, args) => {
            if (cmd === "gh" && args[1] === "repos/Gefolgwar/software-factory/issues/1") {
              return { exitCode: 0, stdout: JSON.stringify({ id: 1, number: 1, title: "Spec", state: "open", labels: [] }), stderr: "" };
            }
            if (cmd === "gh" && args[1] === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
              return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
            }
            throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
          },
        }
      );
      assert.equal(execRes.exitCode, 0);
      assert.equal(execRes.payload.ok, true);
      assert.equal(execRes.payload.targetBranch, "feat/cli-slice");

      const findingsFile = path.join(tempBase, "findings.json");
      writeFileSync(
        findingsFile,
        JSON.stringify([{ title: "CLI finding", description: "Fix export" }]),
        "utf8"
      );

      const findingRunRes = await runCliCommand(
        [
          "finding-run",
          "--cwd",
          repoDir,
          "--parent",
          "1",
          "--op-parent",
          "OP#1",
          "--repo",
          "Gefolgwar/software-factory",
          "--target-branch",
          "feat/cli-slice",
          "--stage",
          "review",
          "--stage-pass",
          "3",
          "--findings-file",
          findingsFile,
          "--temp-base",
          tempBase,
        ],
        {
          env: {
            ...process.env,
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: async (cmd, args) => {
            const endpoint = args[1] || "";
            if (cmd === "gh" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
              return { exitCode: 0, stdout: JSON.stringify({ id: 910, number: 77, title: "CLI finding", html_url: "https://github.com/Gefolgwar/software-factory/issues/77" }), stderr: "" };
            }
            if (cmd === "gh" && endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues") {
              return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
            }
            if (cmd === "gh" && /labels$/.test(endpoint)) {
              return { exitCode: 0, stdout: JSON.stringify([{ name: "ready-for-human" }]), stderr: "" };
            }
            if (cmd === "gh" && /comments$/.test(endpoint)) {
              return { exitCode: 0, stdout: JSON.stringify({ id: 1, html_url: "https://example.com/c" }), stderr: "" };
            }
            throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
          },
          fetch: async (url, init = {}) => {
            if (url.includes("/api/v3/projects?filters=")) {
              return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }) };
            }
            if (url.endsWith("/api/v3/projects/7/types")) {
              return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 1, name: "Task" }] } }) };
            }
            if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
              return { ok: true, status: 201, text: async () => JSON.stringify({ id: 77 }) };
            }
            if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
              return { ok: true, status: 201, text: async () => JSON.stringify({ id: 901 }) };
            }
            if (url.endsWith("/api/v3/statuses")) {
              return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 13, name: "On hold", _links: { self: { href: "/api/v3/statuses/13" } } }] } }) };
            }
            if (/\/api\/v3\/work_packages\/77$/.test(url) && (!init.method || init.method === "GET")) {
              return { ok: true, status: 200, text: async () => JSON.stringify({ id: 77, lockVersion: 1 }) };
            }
            if (/\/api\/v3\/work_packages\/77$/.test(url) && init.method === "PATCH") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ id: 77, lockVersion: 2 }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
          },
        }
      );
      assert.equal(findingRunRes.exitCode, 1);
      assert.equal(findingRunRes.payload.escalated, true);
      assert.equal(findingRunRes.payload.stageLabel, "factory:review");

      const finalizeRes = await runCliCommand(
        [
          "finalize",
          "--cwd",
          repoDir,
          "--mode",
          "fix",
          "--parent",
          "1",
          "--op-parent",
          "OP#1",
          "--repo",
          "Gefolgwar/software-factory",
          "--target-branch",
          "feat/cli-slice",
        ],
        {
          env: {
            ...process.env,
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: async (cmd, args) => {
            const endpoint = args[1] || "";
            if (cmd === "gh" && endpoint === "repos/Gefolgwar/software-factory/issues/1" && args.includes("PATCH")) {
              return { exitCode: 0, stdout: JSON.stringify({ number: 1, state: "closed", html_url: "https://example.com/1" }), stderr: "" };
            }
            if (cmd === "gh" && endpoint === "repos/Gefolgwar/software-factory/issues/1") {
              return { exitCode: 0, stdout: JSON.stringify({ id: 1, number: 1, title: "Spec", state: "open", labels: [] }), stderr: "" };
            }
            if (cmd === "gh" && endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
              return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
            }
            if (cmd === "gh" && endpoint === "repos/Gefolgwar/software-factory/issues/1/comments") {
              return { exitCode: 0, stdout: JSON.stringify({ id: 5, html_url: "https://example.com/c5" }), stderr: "" };
            }
            throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
          },
          fetch: async (url, init = {}) => {
            if (url.endsWith("/api/v3/statuses")) {
              return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 12, name: "Closed", _links: { self: { href: "/api/v3/statuses/12" } } }] } }) };
            }
            if (/\/api\/v3\/work_packages\/1$/.test(url) && (!init.method || init.method === "GET")) {
              return { ok: true, status: 200, text: async () => JSON.stringify({ id: 1, lockVersion: 1 }) };
            }
            if (/\/api\/v3\/work_packages\/1$/.test(url) && init.method === "PATCH") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ id: 1, lockVersion: 2, _links: { status: { title: "Closed" } } }) };
            }
            throw new Error(`Unexpected fetch: ${url}`);
          },
        }
      );
      assert.equal(finalizeRes.exitCode, 0);
      assert.equal(finalizeRes.payload.ok, true);
      assert.equal(finalizeRes.payload.specClosed, true);

      const qualRes = await runCliCommand(
        [
          "quality-loop",
          "--cwd",
          repoDir,
          "--parent",
          "1",
          "--op-parent",
          "OP#1",
          "--repo",
          "Gefolgwar/software-factory",
          "--target-branch",
          "feat/cli-slice",
          "--temp-base",
          tempBase,
        ],
        {
          env: {
            ...process.env,
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          pollIntervalMs: 1,
          exec: async (cmd, args) => {
            if (cmd === "gh" && args[1] === "repos/Gefolgwar/software-factory/issues/1") {
              return { exitCode: 0, stdout: JSON.stringify({ id: 1, number: 1, title: "Spec", body: "Check", state: "open", labels: [] }), stderr: "" };
            }
            if (cmd === "herdr") {
              if (args[0] === "pane" && args[1] === "split") {
                return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:qcli" } } }), stderr: "" };
              }
              if (args[0] === "agent" && args[1] === "start") {
                return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:qcli" } } }), stderr: "" };
              }
              if (args[0] === "agent" && args[1] === "prompt") {
                return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
              }
              if (args[0] === "agent" && args[1] === "list") {
                return { exitCode: 0, stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:qcli", agent: "claude", agent_status: "idle" }] } }), stderr: "" };
              }
              if (args[0] === "agent" && args[1] === "get") {
                return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:qcli", agent: "claude", agent_status: "idle" } } }), stderr: "" };
              }
              if (args[0] === "agent" && args[1] === "read") {
                return { exitCode: 0, stdout: JSON.stringify({ standards: [], spec: [], findings: [], summary: "Clean" }), stderr: "" };
              }
              if (args[0] === "pane" && args[1] === "close") {
                return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
              }
            }
            throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
          },
        }
      );
      assert.equal(qualRes.exitCode, 0);
      assert.equal(qualRes.payload.ok, true);
      assert.deepEqual(qualRes.payload.stages.map((s) => s.stage), ["review", "architecture", "security"]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("exposes classify, spec-check, publish-plan, resume-state, and run subcommands returning structured JSON", async () => {
    const repoDir = mkdtempSync(path.join(tmpdir(), "sf-cli-pipe-"));
    const git = (args) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true }).trim();
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Factory Test"]);
    git(["config", "user.email", "factory@example.com"]);
    mkdirSync(path.join(repoDir, ".claude"), { recursive: true });
    mkdirSync(path.join(repoDir, "docs"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".claude", "factory.json"),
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
        git: { defaultBranch: "main", branchPattern: "feat/<slug>" },
        checks: { test: "node -e \"process.exit(0)\"", lint: "node -e \"process.exit(0)\"" },
      }),
      "utf8"
    );
    writeFileSync(path.join(repoDir, "docs", "constitution.md"), "# Constitution\nUse ESM.\n", "utf8");
    const planFile = path.join(tmpdir(), `sf-cli-plan-${Date.now()}.json`);
    const validPlan = {
      spec: {
        title: "Spec: CLI Pipeline",
        problem: "Missing CLI pipeline command.",
        solution: "Expose pipeline subcommands.",
        userStories: ["US-1: Run pipeline from CLI"],
        testingDecisions: "Verify CLI JSON outputs.",
      },
      tickets: [
        {
          id: "T1",
          title: "1. CLI subcommand",
          storyRefs: ["US-1"],
          acceptanceCriteria: ["Emits JSON"],
          blockedBy: [],
        },
      ],
    };
    writeFileSync(planFile, JSON.stringify(validPlan), "utf8");
    git(["add", "."]);
    git(["commit", "-m", "chore: init"]);

    let nextGh = 300;
    const ghStore = new Map();

    const mockExec = async (cmd, args, opts) => {
      if (cmd === "gh") {
        if (args[0] === "auth" && args[1] === "status") {
          return { exitCode: 0, stdout: "Logged in", stderr: "" };
        }
        const endpoint = args[1] || "";
        if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
          const body = JSON.parse(opts.input);
          const num = nextGh++;
          const rec = {
            id: 6000 + num,
            number: num,
            title: body.title,
            body: body.body,
            state: "open",
            labels: (body.labels || []).map((name) => ({ name })),
            html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}`,
          };
          ghStore.set(num, rec);
          return { exitCode: 0, stdout: JSON.stringify(rec), stderr: "" };
        }
        const subPostMatch = endpoint.match(/issues\/(\d+)\/sub_issues$/);
        if (args[0] === "api" && subPostMatch && args.includes("POST")) {
          return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/300/sub_issues?per_page=100") {
          return { exitCode: 0, stdout: JSON.stringify([ghStore.get(301)]), stderr: "" };
        }
        if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/301/dependencies/blocked_by?per_page=100") {
          return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
        }
        const getMatch = endpoint.match(/issues\/(\d+)$/);
        if (args[0] === "api" && getMatch) {
          return { exitCode: 0, stdout: JSON.stringify(ghStore.get(Number(getMatch[1]))), stderr: "" };
        }
      }
      if (cmd === "herdr") {
        if (args[0] === "pane" && args[1] === "split") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p5" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "start") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "prompt") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "list") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:p5", agent: "claude", agent_status: "idle" }] } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "get") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "read") {
          return { exitCode: 0, stdout: "FRONTIER_EMPTY\nSummary.", stderr: "" };
        }
        if (args[0] === "pane" && args[1] === "close") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
        }
      }
      if (cmd === "git" && args[0] === "status") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }),
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }),
        };
      }
      if (url.endsWith("/api/v3/projects/7/types")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 1, name: "Task" }, { id: 4, name: "Feature" }] } }),
        };
      }
      if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 300 }) };
      }
      if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 901 }) };
      }
      if (/\/api\/v3\/work_packages\/300$/.test(url)) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id: 300,
            subject: "Spec",
            lockVersion: 1,
            _links: { status: { title: "New" }, type: { title: "Feature" }, children: [] },
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const env = {
      ...process.env,
      HERDR_ENV: "1",
      OPENPROJECT_BASE_URL: "https://openproject.example.com",
      OPENPROJECT_API_TOKEN: "secret",
    };

    try {
      const classifyRes = await runCliCommand(["classify", "--cwd", repoDir, "--prompt", "Implement audit command"]);
      assert.equal(classifyRes.exitCode, 0);
      assert.equal(classifyRes.payload.ok, true);
      assert.equal(classifyRes.payload.mode, "feat");

      const checkRes = await runCliCommand(["spec-check", "--cwd", repoDir, "--plan-file", planFile]);
      assert.equal(checkRes.exitCode, 0);
      assert.equal(checkRes.payload.ok, true);

      const pubRes = await runCliCommand(
        ["publish-plan", "--cwd", repoDir, "--repo", "Gefolgwar/software-factory", "--mode", "feat", "--plan-file", planFile],
        { env, exec: mockExec, fetch: mockFetch }
      );
      assert.equal(pubRes.exitCode, 0);
      assert.equal(pubRes.payload.ok, true);
      assert.equal(pubRes.payload.specIssue.number, 300);

      const resumeRes = await runCliCommand(
        ["resume-state", "--cwd", repoDir, "--repo", "Gefolgwar/software-factory", "--spec", "300"],
        { env, exec: mockExec, fetch: mockFetch }
      );
      assert.equal(resumeRes.exitCode, 0);
      assert.equal(resumeRes.payload.ok, true);
      assert.equal(resumeRes.payload.resumePhase, "awaiting_approval");

      const runRes = await runCliCommand(
        ["run", "--cwd", repoDir, "--repo", "Gefolgwar/software-factory", "--prompt", "Implement audit", "--plan-file", planFile],
        { env, exec: mockExec, fetch: mockFetch, pollIntervalMs: 1 }
      );
      assert.equal(runRes.exitCode, 0);
      assert.equal(runRes.payload.ok, true);
      assert.equal(runRes.payload.status, "awaiting_approval");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(planFile, { force: true });
    }
  });

  it("forwards deps into openproject and github subcommands and supports --answers / --answers-file in grill and run", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-deps-"));
    mkdirSync(path.join(dir, ".claude"), { recursive: true });
    mkdirSync(path.join(dir, "docs"), { recursive: true });
    writeFileSync(
      path.join(dir, ".claude", "factory.json"),
      JSON.stringify({
        openproject: {
          project: "software-factory",
          types: { parent: "Feature", subTask: "Task" },
          statuses: { todo: "New", inProgress: "In progress", inReview: "In testing", done: "Closed", blocked: "On hold" },
        },
        git: { defaultBranch: "main" },
        checks: { test: "npm test", lint: "npm run lint" },
      }),
      "utf8"
    );
    writeFileSync(path.join(dir, "docs", "constitution.md"), "# Constitution\n", "utf8");
    const answersFile = path.join(dir, "..", `sf-answers-${Date.now()}.txt`);
    writeFileSync(answersFile, "Q1: Use Postgres.", "utf8");

    const env = {
      OPENPROJECT_BASE_URL: "https://openproject.example.com",
      OPENPROJECT_API_TOKEN: "secret",
    };

    const mockFetch = async (url) => {
      if (url.endsWith("/api/v3/work_packages/42")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id: 42,
            subject: "Demo",
            lockVersion: 1,
            _links: { status: { title: "New" }, type: { title: "Feature" }, children: [] },
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    let grillerTurn = 0;
    let capturedSecondPrompt = "";
    const paneRole = new Map();
    const mockExec = async (cmd, args) => {
      if (cmd === "gh" && args[1] === "repos/Gefolgwar/software-factory/issues/5/comments") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 99, html_url: "https://example.com/c/99" }), stderr: "" };
      }
      if (cmd === "herdr") {
        if (args[0] === "pane" && args[1] === "split") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: `w1:g${paneRole.size + 1}` } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "start") {
          const paneId = args[args.indexOf("--pane") + 1];
          paneRole.set(paneId, args[2]);
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: paneId } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "prompt") {
          const match = (args[3] || "").match(/at ([^\s"]+)/);
          if (match && paneRole.get(args[2])?.includes("griller")) {
            const text = readFileSync(match[1], "utf8");
            if (text.includes("Human Decisions")) capturedSecondPrompt = text;
          }
          return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "list") {
          const agents = [...paneRole.keys()].map((id) => ({ pane_id: id, agent: "claude", agent_status: "idle" }));
          return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "get") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }), stderr: "" };
        }
        if (args[0] === "agent" && args[1] === "read") {
          grillerTurn += 1;
          if (grillerTurn === 1) {
            return { exitCode: 0, stdout: "Q1: Which database?", stderr: "" };
          }
          if (grillerTurn === 2) {
            return { exitCode: 0, stdout: "[USER ACTION NEEDED] Q1 - Database?\nRecommendation: SQLite.", stderr: "" };
          }
          return { exitCode: 0, stdout: "FRONTIER_EMPTY\nSummary: Postgres selected.", stderr: "" };
        }
        if (args[0] === "pane" && args[1] === "close") {
          return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
        }
      }
      throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
    };

    try {
      const opRes = await runCliCommand(["openproject", "get", "--cwd", dir, "--key", "OP#42"], {
        env,
        fetch: mockFetch,
      });
      assert.equal(opRes.exitCode, 0);
      assert.equal(opRes.payload.data.key, "OP#42");

      const ghRes = await runCliCommand(
        ["github", "comment", "--cwd", dir, "--repo", "Gefolgwar/software-factory", "--issue", "5", "--body", "hi"],
        { env, exec: mockExec }
      );
      assert.equal(ghRes.exitCode, 0);
      assert.equal(ghRes.payload.data.id, 99);

      const grillRes = await runCliCommand(
        ["grill", "--cwd", dir, "--prompt", "Add storage", "--answers-file", answersFile],
        { exec: mockExec, tempDir: dir, pollIntervalMs: 1 }
      );
      assert.equal(grillRes.exitCode, 0);
      assert.equal(grillRes.payload.status, "completed");
      assert.match(capturedSecondPrompt, /Q1: Use Postgres\./);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(answersFile, { force: true });
    }
  });
});
