import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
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
      jira: {
        projectKey: "SF",
        issueTypes: { parent: "Story", subTask: "Sub-task" },
        statuses: {
          todo: "To Do",
          inProgress: "In Progress",
          inReview: "In Review",
          done: "Done",
          blocked: "Blocked",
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
  writeFileSync(path.join(dir, "docs", "contribution.md"), "# Guide\nUse TDD.\n", "utf8");
  writeFileSync(path.join(dir, "app.mjs"), "export const v = 1;\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: init"]);
  git(dir, ["checkout", "-b", "feat/demo"]);
  return dir;
}

describe("Tagged Finding -> Fix -> Report engine", () => {
  it("creates tagged GitHub sub-issue and Jira sub-task BEFORE fixing, dispatches fixer in worktree, posts structured Fix Report before closing, and transitions Jira to done", async () => {
    const repoDir = createTempProject();
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-find-wt-"));
    const events = [];
    const createdIssues = [];
    const createdSubTasks = [];
    const ghComments = [];
    const ghClosures = [];
    const jiraTransitions = [];
    const jiraWorklogs = [];
    const paneWorktrees = new Map();
    let nextIssueNum = 100;
    let nextJiraNum = 50;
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
      if (url.endsWith("/rest/api/3/issue") && init.method === "POST") {
        const key = `SF-${nextJiraNum++}`;
        const body = JSON.parse(init.body);
        createdSubTasks.push({ key, body });
        events.push(`jira:create-subtask:${key}`);
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "100", key }) };
      }
      if (url.endsWith("/remotelink") && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "rl-1", self: "https://jira.example.com/rl/1" }) };
      }
      if (url.endsWith("/transitions") && (!init.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            transitions: [
              { id: "21", name: "In Progress", to: { name: "In Progress" } },
              { id: "31", name: "Done", to: { name: "Done" } },
              { id: "41", name: "Blocked", to: { name: "Blocked" } },
            ],
          }),
        };
      }
      if (url.endsWith("/transitions") && init.method === "POST") {
        const key = url.match(/\/issue\/([^/]+)\/transitions/)[1];
        const body = JSON.parse(init.body);
        jiraTransitions.push({ key, transitionId: body.transition.id });
        events.push(`jira:transition:${key}:${body.transition.id}`);
        return { ok: true, status: 204, text: async () => "" };
      }
      if (url.endsWith("/worklog") && init.method === "POST") {
        const key = url.match(/\/issue\/([^/]+)\/worklog/)[1];
        jiraWorklogs.push({ key, body: JSON.parse(init.body) });
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "wl-1", timeSpent: "3m" }) };
      }
      throw new Error(`Unexpected fetch: ${init.method || "GET"} ${url}`);
    };

    try {
      const result = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        jiraParentKey: "SF-1",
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
          JIRA_BASE_URL: "https://jira.example.com",
          JIRA_EMAIL: "bot@example.com",
          JIRA_API_TOKEN: "secret",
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
      assert.equal(result.resolved[0].jiraKey, "SF-50");
      assert.match(result.resolved[0].commitSha, /^[0-9a-f]{7,40}$/);

      // GitHub issue has stage label + ready-for-agent, and persisted Jira key on body
      assert.deepEqual(createdIssues[0].labels, ["factory:security", "ready-for-agent"]);
      assert.match(createdIssues[0].body, /Jira: SF-50/);
      assert.ok(events.includes("gh:unlabel:#100:in-progress"), "expected in-progress label removed on close");
      // Jira sub-task linked to SF-1
      assert.equal(createdSubTasks[0].body.fields.parent.key, "SF-1");

      // Ordering: GitHub issue + Jira sub-task created BEFORE fixer runs; Fix Report comment BEFORE issue close
      const ghCreateIdx = events.findIndex((e) => e.startsWith("gh:create-issue:#100"));
      const jiraCreateIdx = events.findIndex((e) => e === "jira:create-subtask:SF-50");
      const fixerIdx = events.findIndex((e) => e.startsWith("fixer:run:"));
      const commentIdx = events.findIndex((e) => e === "gh:comment:#100");
      const closeIdx = events.findIndex((e) => e === "gh:close:#100");
      assert.ok(ghCreateIdx >= 0 && jiraCreateIdx > ghCreateIdx && fixerIdx > jiraCreateIdx);
      assert.ok(commentIdx > fixerIdx && closeIdx > commentIdx);

      // Structured Fix Report content
      assert.equal(ghComments.length, 1);
      const report = ghComments[0].body;
      assert.match(report, /## Fix Report/);
      assert.match(report, /Root Cause/);
      assert.match(report, /Changes Made/);
      assert.match(report, /Commit SHA/);
      assert.match(report, new RegExp(result.resolved[0].commitSha));
      assert.match(report, /Verification Output/);

      assert.deepEqual(ghClosures, [100]);
      assert.ok(jiraTransitions.some((t) => t.key === "SF-50" && t.transitionId === "31"));
      assert.equal(jiraWorklogs.length, 1);
      assert.equal(readFileSync(path.join(repoDir, "app.mjs"), "utf8"), "export const v = 2;\n");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("maps review -> factory:review and architecture -> factory:architecture, and enforces 2-pass stage / 3-pass pipeline rework cap with ready-for-human and Jira blocked escalation", async () => {
    const repoDir = createTempProject({ maxReworkPasses: 2 });
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-find-cap-"));
    const createdLabels = [];
    const addedLabels = [];
    const ghComments = [];
    const ghClosures = [];
    const jiraTransitions = [];
    let herdrSpawned = false;
    let nextIssue = 200;
    let nextJira = 80;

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
      if (url.endsWith("/rest/api/3/issue") && init.method === "POST") {
        const key = `SF-${nextJira++}`;
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "200", key }) };
      }
      if (url.endsWith("/remotelink") && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "rl-2" }) };
      }
      if (url.endsWith("/transitions") && (!init.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ transitions: [{ id: "41", name: "Blocked", to: { name: "Blocked" } }] }),
        };
      }
      if (url.endsWith("/transitions") && init.method === "POST") {
        const key = url.match(/\/issue\/([^/]+)\/transitions/)[1];
        jiraTransitions.push({ key, transitionId: JSON.parse(init.body).transition.id });
        return { ok: true, status: 204, text: async () => "" };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      // Stage cap exceeded: stagePass=3 > maxReworkPasses=2
      const stageCapRes = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        jiraParentKey: "SF-1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo",
        stage: "review",
        stagePass: 3,
        totalPasses: 3,
        findings: [{ title: "Unresolved lint smell", description: "Still failing review" }],
        tempBase,
        env: {
          ...process.env,
          JIRA_BASE_URL: "https://jira.example.com",
          JIRA_EMAIL: "bot@example.com",
          JIRA_API_TOKEN: "secret",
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
      assert.ok(jiraTransitions.some((t) => t.key === "SF-80" && t.transitionId === "41"));

      // Total pipeline cap exceeded: stagePass=1 <= 2, but totalPasses=4 > 3
      const totalCapRes = await runFindingsEngine({
        cwd: repoDir,
        parentIssueNumber: 1,
        jiraParentKey: "SF-1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo",
        stage: "architecture",
        stagePass: 1,
        totalPasses: 4,
        findings: [{ title: "Shallow module boundary", description: "Needs structural split" }],
        tempBase,
        env: {
          ...process.env,
          JIRA_BASE_URL: "https://jira.example.com",
          JIRA_EMAIL: "bot@example.com",
          JIRA_API_TOKEN: "secret",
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
      assert.ok(jiraTransitions.some((t) => t.key === "SF-81" && t.transitionId === "41"));
      assert.equal(herdrSpawned, false);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
