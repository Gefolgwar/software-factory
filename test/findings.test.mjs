import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFindingsEngine } from "../src/findings.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function createTempProject({ defaultBranch = "main", maxReworkPasses = 2 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-find-repo-"));
  git(dir, ["init", "-b", defaultBranch]);
  git(dir, ["config", "user.name", "Factory Test"]);
  git(dir, ["config", "user.email", "factory@example.com"]);
  git(dir, ["config", "core.autocrlf", "false"]);

  mkdirSync(path.join(dir, ".claude"), { recursive: true });
  mkdirSync(path.join(dir, "docs"), { recursive: true });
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
        test: "node -e \"process.exit(0)\"",
        lint: "node -e \"process.exit(0)\"",
      },
      maxConcurrency: 2,
      maxReworkPasses,
    }),
    "utf8"
  );
  writeFileSync(path.join(dir, "docs", "constitution.md"), "# Constitution\nUse TDD.\n", "utf8");
  writeFileSync(path.join(dir, "app.mjs"), "export const v = 1;\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: init"]);
  git(dir, ["checkout", "-b", "feat/demo"]);
  return dir;
}

describe("Tagged Finding -> Fix -> Report engine", () => {
  it("creates tagged GitHub sub-issue and OpenProject child work package BEFORE fixing, dispatches fixer in worktree, posts structured Fix Report before closing, and transitions OpenProject to done", async () => {
    const repoDir = createTempProject();
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-find-wt-"));
    const events = [];
    const createdIssues = [];
    const createdSubTasks = [];
    const ghComments = [];
    const ghClosures = [];
    const opTransitions = [];
    const opWorklogs = [];
    const paneWorktrees = new Map();
    let nextIssueNum = 100;
    let nextOpId = 50;
    let nextPane = 1;

    const mockGhExec = async (cmd, args, opts) => {
      assert.equal(cmd, "gh");
      const endpoint = args[1] || "";

      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
        const body = JSON.parse(opts.input);
        const num = nextIssueNum++;
        const id = 9000 + num;
        createdIssues.push({ num, ...body });
        events.push(`gh:create-issue:#${num}:${(body.labels || []).join(",")}`);
        return {
          exitCode: 0,
          stdout: JSON.stringify({ id, number: num, title: body.title, html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}` }),
          stderr: "",
        };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues") {
        events.push("gh:link-subissue");
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+\/labels$/.test(endpoint)) {
        const num = Number(endpoint.match(/issues\/(\d+)\/labels$/)[1]);
        const body = JSON.parse(opts.input);
        events.push(`gh:labels:#${num}:${body.labels.join(",")}`);
        return { exitCode: 0, stdout: JSON.stringify(body.labels.map((name) => ({ name }))), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+\/comments$/.test(endpoint)) {
        const num = Number(endpoint.match(/issues\/(\d+)\/comments$/)[1]);
        const body = JSON.parse(opts.input);
        ghComments.push({ issueNumber: num, body: body.body });
        events.push(`gh:comment:#${num}`);
        return { exitCode: 0, stdout: JSON.stringify({ id: ghComments.length, html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}#c` }), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+$/.test(endpoint) && args.includes("PATCH")) {
        const num = Number(endpoint.match(/issues\/(\d+)$/)[1]);
        const body = JSON.parse(opts.input || "{}");
        if (body.state === "closed") {
          ghClosures.push(num);
          events.push(`gh:close:#${num}`);
          return { exitCode: 0, stdout: JSON.stringify({ number: num, state: "closed", html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}` }), stderr: "" };
        }
        const existing = createdIssues.find((i) => i.num === num);
        if (existing && body.body !== undefined) {
          existing.body = body.body;
        }
        events.push(`gh:update:#${num}`);
        return { exitCode: 0, stdout: JSON.stringify({ number: num, body: body.body, state: "open", html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}` }), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+\/labels\/in-progress$/.test(endpoint) && args.includes("DELETE")) {
        const num = Number(endpoint.match(/issues\/(\d+)\/labels/)[1]);
        events.push(`gh:unlabel:#${num}:in-progress`);
        return { exitCode: 0, stdout: JSON.stringify({ removed: "in-progress" }), stderr: "" };
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockHerdrExec = async (cmd, args) => {
      assert.equal(cmd, "herdr");
      if (args[0] === "pane" && args[1] === "split") {
        const cwdArg = args[args.indexOf("--cwd") + 1];
        const paneId = `w1:p${nextPane++}`;
        paneWorktrees.set(paneId, cwdArg);
        events.push(`herdr:spawn:${paneId}`);
        return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: paneId } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "start") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "prompt") {
        const paneId = args[2];
        const wtPath = paneWorktrees.get(paneId);
        events.push(`fixer:run:${paneId}`);
        writeFileSync(path.join(wtPath, "app.mjs"), "export const v = 2;\n", "utf8");
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "list") {
        const agents = [...paneWorktrees.keys()].map((paneId) => ({ pane_id: paneId, agent: "claude", agent_status: "idle" }));
        return { exitCode: 0, stdout: JSON.stringify({ result: { agents } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "get") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[2], agent: "claude", agent_status: "idle" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "read") {
        return {
          exitCode: 0,
          stdout: [
            "ROOT_CAUSE: Stale version constant exported in app.mjs",
            "CHANGES_MADE: Updated v from 1 to 2 in app.mjs",
          ].join("\n"),
          stderr: "",
        };
      }
      if (args[0] === "pane" && args[1] === "close") {
        paneWorktrees.delete(args[2]);
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }),
        };
      }
      if (url.endsWith("/api/v3/projects/7/types")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              elements: [
                { id: 1, name: "Task", _links: { self: { href: "/api/v3/types/1" } } },
                { id: 4, name: "Feature", _links: { self: { href: "/api/v3/types/4" } } },
              ],
            },
          }),
        };
      }
      if (url.endsWith("/api/v3/statuses")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              elements: [
                { id: 7, name: "In progress", _links: { self: { href: "/api/v3/statuses/7" } } },
                { id: 12, name: "Closed", _links: { self: { href: "/api/v3/statuses/12" } } },
                { id: 13, name: "On hold", _links: { self: { href: "/api/v3/statuses/13" } } },
              ],
            },
          }),
        };
      }
      if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
        const id = nextOpId++;
        const key = `OP#${id}`;
        const body = JSON.parse(init.body);
        createdSubTasks.push({ key, body });
        events.push(`op:create-subtask:${key}`);
        return { ok: true, status: 201, text: async () => JSON.stringify({ id, subject: body.subject }) };
      }
      if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 901 }) };
      }
      const wpMatch = url.match(/\/api\/v3\/work_packages\/(\d+)$/);
      if (wpMatch && (!init.method || init.method === "GET")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: Number(wpMatch[1]), lockVersion: 1 }) };
      }
      if (wpMatch && init.method === "PATCH") {
        const key = `OP#${wpMatch[1]}`;
        const body = JSON.parse(init.body);
        opTransitions.push({ key, statusHref: body._links.status.href });
        events.push(`op:transition:${key}:${body._links.status.href}`);
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: Number(wpMatch[1]), lockVersion: 2 }) };
      }
      if (url.endsWith("/api/v3/time_entries/form") && init.method === "POST") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              payload: { _links: { activity: { href: "/api/v3/time_entries/activities/1" } } },
              schema: { activity: { _embedded: { allowedValues: [{ id: 1, name: "Development", default: true }] } } },
            },
          }),
        };
      }
      if (url.endsWith("/api/v3/time_entries") && init.method === "POST") {
        const body = JSON.parse(init.body);
        opWorklogs.push(body);
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 801, hours: body.hours }) };
      }
      throw new Error(`Unexpected fetch: ${init.method || "GET"} ${url}`);
    };

    try {
      const result = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo",
        stage: "security",
        findings: [
          {
            title: "Fix insecure version constant",
            description: "app.mjs exports v=1 instead of v=2",
            severity: "high",
            file: "app.mjs",
          },
        ],
        tempBase,
        pollIntervalMs: 1,
        env: {
          ...process.env,
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret",
        },
        fetch: mockFetch,
        exec: async (cmd, args, opts) => {
          if (cmd === "gh") return mockGhExec(cmd, args, opts);
          if (cmd === "herdr") return mockHerdrExec(cmd, args, opts);
          throw new Error(`Unexpected exec: ${cmd}`);
        },
      });

      assert.equal(result.ok, true);
      assert.equal(result.escalated, false);
      assert.equal(result.resolved.length, 1);
      assert.equal(result.resolved[0].stageLabel, "factory:security");
      assert.equal(result.resolved[0].issueNumber, 100);
      assert.equal(result.resolved[0].openProjectKey, "OP#50");
      assert.match(result.resolved[0].commitSha, /^[0-9a-f]{7,40}$/);

      assert.deepEqual(createdIssues[0].labels, ["factory:security", "ready-for-agent"]);
      assert.match(createdIssues[0].body, /OpenProject: OP#50/);
      assert.ok(events.includes("gh:unlabel:#100:in-progress"), "expected in-progress label removed on close");
      assert.equal(createdSubTasks[0].body._links.parent.href, "/api/v3/work_packages/1");

      const ghCreateIdx = events.findIndex((e) => e.startsWith("gh:create-issue:#100"));
      const opCreateIdx = events.findIndex((e) => e === "op:create-subtask:OP#50");
      const fixerIdx = events.findIndex((e) => e.startsWith("fixer:run:"));
      const commentIdx = events.findIndex((e) => e === "gh:comment:#100");
      const closeIdx = events.findIndex((e) => e === "gh:close:#100");
      assert.ok(ghCreateIdx >= 0 && opCreateIdx > ghCreateIdx && fixerIdx > opCreateIdx);
      assert.ok(commentIdx > fixerIdx && closeIdx > commentIdx);

      assert.equal(ghComments.length, 1);
      const report = ghComments[0].body;
      assert.match(report, /## Fix Report/);
      assert.match(report, /Root Cause/);
      assert.match(report, /Changes Made/);
      assert.match(report, /Commit SHA/);
      assert.match(report, new RegExp(result.resolved[0].commitSha));
      assert.match(report, /Verification Output/);

      assert.deepEqual(ghClosures, [100]);
      assert.ok(opTransitions.some((t) => t.key === "OP#50" && t.statusHref === "/api/v3/statuses/12"));
      assert.equal(opWorklogs.length, 1);
      assert.equal(readFileSync(path.join(repoDir, "app.mjs"), "utf8"), "export const v = 2;\n");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("maps review -> factory:review and architecture -> factory:architecture, and enforces 2-pass stage / 3-pass pipeline rework cap with ready-for-human and OpenProject blocked escalation", async () => {
    const repoDir = createTempProject({ maxReworkPasses: 2 });
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-find-cap-"));
    const createdLabels = [];
    const addedLabels = [];
    const ghComments = [];
    const ghClosures = [];
    const opTransitions = [];
    let herdrSpawned = false;
    let nextIssue = 200;
    let nextOpId = 80;

    const mockGhExec = async (cmd, args, opts) => {
      const endpoint = args[1] || "";
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
        const body = JSON.parse(opts.input);
        const num = nextIssue++;
        createdLabels.push({ num, labels: body.labels });
        return { exitCode: 0, stdout: JSON.stringify({ id: 8000 + num, number: num, title: body.title, html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}` }), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues") {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+\/labels$/.test(endpoint)) {
        const num = Number(endpoint.match(/issues\/(\d+)\/labels$/)[1]);
        const body = JSON.parse(opts.input);
        addedLabels.push({ num, labels: body.labels });
        return { exitCode: 0, stdout: JSON.stringify(body.labels.map((name) => ({ name }))), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+\/comments$/.test(endpoint)) {
        const num = Number(endpoint.match(/issues\/(\d+)\/comments$/)[1]);
        ghComments.push({ num, body: JSON.parse(opts.input).body });
        return { exitCode: 0, stdout: JSON.stringify({ id: 1, html_url: "https://example.com/c" }), stderr: "" };
      }
      if (args[0] === "api" && /issues\/\d+$/.test(endpoint) && args.includes("PATCH")) {
        const body = JSON.parse(opts.input || "{}");
        if (body.state === "closed") {
          ghClosures.push(Number(endpoint.match(/issues\/(\d+)$/)[1]));
          return { exitCode: 0, stdout: JSON.stringify({ number: 1, state: "closed" }), stderr: "" };
        }
        return { exitCode: 0, stdout: JSON.stringify({ number: Number(endpoint.match(/issues\/(\d+)$/)[1]), body: body.body, state: "open" }), stderr: "" };
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.includes("/api/v3/projects?filters=")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }) };
      }
      if (url.endsWith("/api/v3/projects/7/types")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 1, name: "Task" }] } }) };
      }
      if (url.endsWith("/api/v3/statuses")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 13, name: "On hold", _links: { self: { href: "/api/v3/statuses/13" } } }] } }),
        };
      }
      if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
        const id = nextOpId++;
        return { ok: true, status: 201, text: async () => JSON.stringify({ id }) };
      }
      if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 902 }) };
      }
      const wpMatch = url.match(/\/api\/v3\/work_packages\/(\d+)$/);
      if (wpMatch && (!init.method || init.method === "GET")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: Number(wpMatch[1]), lockVersion: 1 }) };
      }
      if (wpMatch && init.method === "PATCH") {
        const key = `OP#${wpMatch[1]}`;
        opTransitions.push({ key, statusHref: JSON.parse(init.body)._links.status.href });
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: Number(wpMatch[1]), lockVersion: 2 }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const stageCapRes = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo",
        stage: "review",
        stagePass: 3,
        totalPasses: 3,
        findings: [{ title: "Unresolved lint smell", description: "Still failing review" }],
        tempBase,
        env: {
          ...process.env,
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret",
        },
        fetch: mockFetch,
        exec: async (cmd, args, opts) => {
          if (cmd === "gh") return mockGhExec(cmd, args, opts);
          if (cmd === "herdr") {
            herdrSpawned = true;
            throw new Error("Should not dispatch fixer when rework cap is exceeded");
          }
          throw new Error(`Unexpected exec: ${cmd}`);
        },
      });

      assert.equal(stageCapRes.ok, false);
      assert.equal(stageCapRes.escalated, true);
      assert.equal(stageCapRes.stageLabel, "factory:review");
      assert.equal(stageCapRes.escalatedFindings.length, 1);
      assert.equal(herdrSpawned, false);
      assert.deepEqual(createdLabels[0].labels, ["factory:review", "ready-for-agent"]);
      assert.deepEqual(addedLabels[0].labels, ["ready-for-human"]);
      assert.deepEqual(ghClosures, []);
      assert.ok(opTransitions.some((t) => t.key === "OP#80" && t.statusHref === "/api/v3/statuses/13"));

      const totalCapRes = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo",
        stage: "architecture",
        stagePass: 1,
        totalPasses: 4,
        findings: [{ title: "Shallow module boundary", description: "Needs structural split" }],
        tempBase,
        env: {
          ...process.env,
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret",
        },
        fetch: mockFetch,
        exec: async (cmd, args, opts) => {
          if (cmd === "gh") return mockGhExec(cmd, args, opts);
          if (cmd === "herdr") {
            herdrSpawned = true;
            throw new Error("Should not dispatch fixer when total cap is exceeded");
          }
          throw new Error(`Unexpected exec: ${cmd}`);
        },
      });

      assert.equal(totalCapRes.ok, false);
      assert.equal(totalCapRes.escalated, true);
      assert.equal(totalCapRes.stageLabel, "factory:architecture");
      assert.deepEqual(createdLabels[1].labels, ["factory:architecture", "ready-for-agent"]);
      assert.deepEqual(addedLabels[1].labels, ["ready-for-human"]);
      assert.ok(opTransitions.some((t) => t.key === "OP#81" && t.statusHref === "/api/v3/statuses/13"));
      assert.equal(herdrSpawned, false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("fixes findings in-place on targetBranch without worktrees when worktree: false", async () => {
    const repoDir = createTempProject();
    writeFileSync(
      path.join(repoDir, ".claude", "factory.json"),
      JSON.stringify({
        openproject: {
          project: "software-factory",
          types: { parent: "Feature", subTask: "Task" },
          statuses: { todo: "New", inProgress: "In progress", inReview: "In testing", done: "Closed", blocked: "On hold" },
        },
        git: { defaultBranch: "main", branchPattern: "feat/<slug>" },
        checks: { test: 'node -e "process.exit(0)"', lint: 'node -e "process.exit(0)"' },
        worktree: false,
        maxConcurrency: 1,
        maxReworkPasses: 2,
      }),
      "utf8"
    );
    git(repoDir, ["add", ".claude/factory.json"]);
    git(repoDir, ["commit", "-m", "chore: disable worktrees"]);

    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-find-nowt-"));
    const paneCwds = [];
    const ghComments = [];

    const mockGhExec = async (_cmd, args, opts) => {
      const endpoint = args[1] || "";
      if (endpoint.endsWith("/sub_issues")) {
        return { exitCode: 0, stdout: JSON.stringify({ number: 100, html_url: "https://example.com/100" }), stderr: "" };
      }
      if (/issues\/100\/comments$/.test(endpoint)) {
        ghComments.push(JSON.parse(opts.input).body);
        return { exitCode: 0, stdout: JSON.stringify({ id: 1 }), stderr: "" };
      }
      return { exitCode: 0, stdout: JSON.stringify({ number: 100, state: "closed" }), stderr: "" };
    };

    const mockHerdrExec = async (_cmd, args) => {
      if (args[0] === "pane" && args[1] === "split") {
        paneCwds.push(args[args.indexOf("--cwd") + 1]);
        return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p1" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "start") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p1" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "prompt") {
        writeFileSync(path.join(repoDir, "app.mjs"), "export const v = 2;\n", "utf8");
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "list") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:p1", agent: "claude", agent_status: "idle" }] } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "get") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p1", agent: "claude", agent_status: "idle" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "read") {
        return { exitCode: 0, stdout: "ROOT_CAUSE: old value\nCHANGES_MADE: updated v=2", stderr: "" };
      }
      if (args[0] === "pane" && args[1] === "close") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected herdr: ${args.join(" ")}`);
    };

    try {
      const res = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo",
        stage: "review",
        findings: [{ title: "Fix v=1", description: "Update v=2", file: "app.mjs" }],
        tempBase,
        pollIntervalMs: 1,
        env: { ...process.env },
        exec: async (cmd, args, opts) => {
          if (cmd === "gh") return mockGhExec(cmd, args, opts);
          if (cmd === "herdr") return mockHerdrExec(cmd, args, opts);
          throw new Error(`Unexpected exec: ${cmd}`);
        },
      });

      assert.equal(res.ok, true);
      assert.equal(path.resolve(paneCwds[0]), path.resolve(repoDir));
      assert.equal(git(repoDir, ["worktree", "list"]).split(/\r?\n/).length, 1);
      assert.match(res.resolved[0].commitSha, /^[0-9a-f]{7,40}$/);
      assert.match(ghComments[0], /## Fix Report/);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
