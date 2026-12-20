import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFrontierExecutor } from "../src/executor.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function createTempProject({ defaultBranch = "main", maxConcurrency = 2 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-exec-repo-"));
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
      maxConcurrency,
      maxReworkPasses: 2,
    }),
    "utf8"
  );
  writeFileSync(path.join(dir, "docs", "contribution.md"), "# Guide\nUse TDD.\n", "utf8");
  writeFileSync(path.join(dir, "index.mjs"), "export const base = true;\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: init"]);
  return dir;
}

describe("parallel frontier executor", () => {
  it("dispatches unblocked tickets in parallel up to maxConcurrency, re-evaluates frontier, merges serially, and updates GitHub & Jira", async () => {
    const repoDir = createTempProject({ defaultBranch: "main", maxConcurrency: 2 });
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-exec-wt-"));

    // Graph: #10 and #11 unblocked; #12 blocked by #10; #13 unblocked.
    // With maxConcurrency=2, first wave runs #10 and #11 (or #13), never #12 until #10 closes.
    const issues = new Map([
      [1, { id: 1001, number: 1, title: "Spec: Demo", state: "open", labels: [{ name: "spec" }] }],
      [10, { id: 1010, number: 10, title: "Slice A", state: "open", labels: [{ name: "ready-for-agent" }], body: "Jira: SF-10" }],
      [11, { id: 1011, number: 11, title: "Slice B", state: "open", labels: [{ name: "ready-for-agent" }], body: "Jira: SF-11" }],
      [12, { id: 1012, number: 12, title: "Slice C (after A)", state: "open", labels: [{ name: "ready-for-agent" }], body: "Jira: SF-12" }],
      [13, { id: 1013, number: 13, title: "Slice D", state: "open", labels: [{ name: "ready-for-agent" }], body: "Jira: SF-13" }],
    ]);
    const blockedBy = new Map([
      [10, []],
      [11, []],
      [12, [10]],
      [13, []],
    ]);
    const ghComments = [];
    const jiraTransitions = [];
    const jiraWorklogs = [];
    const closedPanes = [];
    const paneWorktrees = new Map();
    const dispatchOrder = [];
    let activeCount = 0;
    let maxObservedConcurrency = 0;
    let nextPane = 1;

    const mockGhExec = async (cmd, args, opts) => {
      assert.equal(cmd, "gh");
      const endpoint = args[1] || "";
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1") {
        return { exitCode: 0, stdout: JSON.stringify(issues.get(1)), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([issues.get(10), issues.get(11), issues.get(12), issues.get(13)]),
          stderr: "",
        };
      }
      const blockerMatch = endpoint.match(/issues\/(\d+)\/dependencies\/blocked_by(?:\?|$)/);
      if (args[0] === "api" && blockerMatch) {
        const num = Number(blockerMatch[1]);
        const list = (blockedBy.get(num) || []).map((b) => ({ number: b, state: issues.get(b).state }));
        return { exitCode: 0, stdout: JSON.stringify(list), stderr: "" };
      }
      const issueMatch = endpoint.match(/issues\/(\d+)$/);
      if (args[0] === "api" && issueMatch && args.includes("PATCH")) {
        const num = Number(issueMatch[1]);
        issues.get(num).state = "closed";
        return { exitCode: 0, stdout: JSON.stringify({ number: num, state: "closed", html_url: `https://example.com/${num}` }), stderr: "" };
      }
      if (args[0] === "api" && issueMatch && !args.includes("POST") && !args.includes("PATCH")) {
        const num = Number(issueMatch[1]);
        return { exitCode: 0, stdout: JSON.stringify(issues.get(num)), stderr: "" };
      }
      const labelMatch = endpoint.match(/issues\/(\d+)\/labels$/);
      if (args[0] === "api" && labelMatch) {
        const num = Number(labelMatch[1]);
        const body = JSON.parse(opts.input);
        for (const name of body.labels) {
          issues.get(num).labels.push({ name });
        }
        return { exitCode: 0, stdout: JSON.stringify(issues.get(num).labels), stderr: "" };
      }
      const commentMatch = endpoint.match(/issues\/(\d+)\/comments$/);
      if (args[0] === "api" && commentMatch) {
        const num = Number(commentMatch[1]);
        const body = JSON.parse(opts.input);
        ghComments.push({ issueNumber: num, body: body.body });
        return { exitCode: 0, stdout: JSON.stringify({ id: ghComments.length, html_url: "https://example.com/c" }), stderr: "" };
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockHerdrExec = async (cmd, args) => {
      assert.equal(cmd, "herdr");
      if (args[0] === "pane" && args[1] === "split") {
        const cwdArg = args[args.indexOf("--cwd") + 1];
        const paneId = `w1:p${nextPane++}`;
        paneWorktrees.set(paneId, cwdArg);
        return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: paneId } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "start") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "prompt") {
        const paneId = args[2];
        const instruction = args[3];
        const match = instruction.match(/at ([^\s"]+)/);
        const promptBody = match ? readFileSync(match[1], "utf8") : instruction;
        const issueMatch = promptBody.match(/Ticket #(\d+)/);
        const issueNum = Number(issueMatch[1]);
        dispatchOrder.push(issueNum);

        activeCount += 1;
        if (activeCount > maxObservedConcurrency) maxObservedConcurrency = activeCount;
        await new Promise((r) => setTimeout(r, 20));
        activeCount -= 1;

        const wtPath = paneWorktrees.get(paneId);
        writeFileSync(path.join(wtPath, `slice-${issueNum}.mjs`), `export const slice${issueNum} = true;\n`, "utf8");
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
        return { exitCode: 0, stdout: "Implemented slice and verified tests.", stderr: "" };
      }
      if (args[0] === "pane" && args[1] === "close") {
        closedPanes.push(args[2]);
        paneWorktrees.delete(args[2]);
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.endsWith("/transitions") && (!init.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ transitions: [{ id: "31", name: "Done", to: { name: "Done" } }, { id: "21", name: "In Progress", to: { name: "In Progress" } }] }),
        };
      }
      if (url.endsWith("/transitions") && init.method === "POST") {
        const key = url.match(/\/issue\/([^/]+)\/transitions/)[1];
        const body = JSON.parse(init.body);
        jiraTransitions.push({ key, transitionId: body.transition.id });
        return { ok: true, status: 204, text: async () => "" };
      }
      if (url.endsWith("/worklog") && init.method === "POST") {
        const key = url.match(/\/issue\/([^/]+)\/worklog/)[1];
        jiraWorklogs.push({ key, body: JSON.parse(init.body) });
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "wl-1", timeSpent: "1m" }) };
      }
      throw new Error(`Unexpected fetch: ${init.method || "GET"} ${url}`);
    };

    try {
      const result = await runFrontierExecutor({
        cwd: repoDir,
        parentIssueNumber: 1,
        repo: "Gefolgwar/software-factory",
        mode: "feat",
        slug: "demo-run",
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
          throw new Error(`Unexpected exec cmd: ${cmd}`);
        },
      });

      assert.equal(result.ok, true);
      assert.equal(result.targetBranch, "feat/demo-run");
      assert.equal(result.completed.length, 4);
      assert.ok(maxObservedConcurrency <= 2, `Expected concurrency <= 2, got ${maxObservedConcurrency}`);
      assert.ok(dispatchOrder.indexOf(12) > dispatchOrder.indexOf(10), "#12 must not run before #10 finishes");
      assert.equal(closedPanes.length, 4);
      assert.equal(ghComments.length, 4);
      assert.ok(ghComments.every((c) => /commit\s+[0-9a-f]{7,40}/i.test(c.body)));
      assert.equal(jiraWorklogs.length, 4);
      assert.ok(jiraTransitions.some((t) => t.key === "SF-10" && t.transitionId === "31"));
      assert.equal(existsSync(path.join(repoDir, "slice-10.mjs")), true);
      assert.equal(existsSync(path.join(repoDir, "slice-12.mjs")), true);
      assert.equal(git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]), "feat/demo-run");
      const lastCommit = git(repoDir, ["log", "-1", "--pretty=%s"]);
      assert.match(lastCommit, /\(#1[0-3], SF-1[0-3]\)/);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("operates in fix mode on current branch, reuses idle panes via /clear, and stops failed/conflicting tickets without closing them", async () => {
    const repoDir = createTempProject({ defaultBranch: "main", maxConcurrency: 1 });
    git(repoDir, ["checkout", "-b", "bugfix/auth-race"]);
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-exec-fix-"));

    const issues = new Map([
      [2, { id: 2002, number: 2, title: "Spec: Fix auth race", state: "open", labels: [{ name: "spec" }] }],
      [20, { id: 2020, number: 20, title: "Fix race condition", state: "open", labels: [{ name: "ready-for-agent" }], body: "Jira: SF-20" }],
      [21, { id: 2021, number: 21, title: "Failing check slice", state: "open", labels: [{ name: "ready-for-agent" }], body: "Jira: SF-21" }],
    ]);
    const promptCalls = [];

    const mockGhExec = async (cmd, args, opts) => {
      const endpoint = args[1] || "";
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/2") {
        return { exitCode: 0, stdout: JSON.stringify(issues.get(2)), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/2/sub_issues?per_page=100") {
        return { exitCode: 0, stdout: JSON.stringify([issues.get(20), issues.get(21)]), stderr: "" };
      }
      if (args[0] === "api" && /dependencies\/blocked_by(?:\?|$)/.test(endpoint)) {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      const issueMatch = endpoint.match(/issues\/(\d+)$/);
      if (args[0] === "api" && issueMatch && args.includes("PATCH")) {
        const num = Number(issueMatch[1]);
        issues.get(num).state = "closed";
        return { exitCode: 0, stdout: JSON.stringify({ number: num, state: "closed", html_url: "https://example.com" }), stderr: "" };
      }
      if (args[0] === "api" && issueMatch) {
        return { exitCode: 0, stdout: JSON.stringify(issues.get(Number(issueMatch[1]))), stderr: "" };
      }
      if (args[0] === "api" && /labels$/.test(endpoint)) {
        const body = JSON.parse(opts.input);
        return { exitCode: 0, stdout: JSON.stringify(body.labels.map((name) => ({ name }))), stderr: "" };
      }
      if (args[0] === "api" && /comments$/.test(endpoint)) {
        return { exitCode: 0, stdout: JSON.stringify({ id: 1, html_url: "https://example.com/c" }), stderr: "" };
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockHerdrExec = async (cmd, args) => {
      if (args[0] === "pane" && args[1] === "list") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: {
              panes: [
                { pane_id: "w9:p2", workspace_id: "w9", agent: "claude", agent_status: "idle", focused: false },
              ],
            },
          }),
          stderr: "",
        };
      }
      if (args[0] === "agent" && args[1] === "prompt") {
        promptCalls.push({ pane: args[2], arg: args[3] });
        const match = args[3].match(/at ([^\s"]+)/);
        if (match) {
          const body = readFileSync(match[1], "utf8");
          if (body.includes("Ticket #21")) {
            return { exitCode: 0, stdout: JSON.stringify({ result: { status: "blocked" } }), stderr: "" };
          }
        }
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "list") {
        const isTicket21 = promptCalls.some((c) => c.arg.includes("sf-prompt") && issues.get(20).state === "closed");
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { agents: [{ pane_id: "w9:p2", agent: "claude", agent_status: isTicket21 ? "blocked" : "idle" }] },
          }),
          stderr: "",
        };
      }
      if (args[0] === "agent" && args[1] === "get") {
        const isTicket21 = promptCalls.some((c) => c.arg.includes("sf-prompt") && issues.get(20).state === "closed");
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            result: { agent: { pane_id: "w9:p2", agent: "claude", agent_status: isTicket21 ? "blocked" : "idle" } },
          }),
          stderr: "",
        };
      }
      if (args[0] === "agent" && args[1] === "read") {
        return { exitCode: 0, stdout: "Needs input", stderr: "" };
      }
      if (args[0] === "pane" && args[1] === "close") {
        throw new Error("Should not close reused pane");
      }
      throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
    };

    const deletedLabels = [];
    const trackingGhExec = async (cmd, args, opts) => {
      const endpoint = args[1] || "";
      if (args[0] === "api" && /issues\/\d+\/labels\/in-progress$/.test(endpoint) && args.includes("DELETE")) {
        const num = Number(endpoint.match(/issues\/(\d+)\/labels/)[1]);
        deletedLabels.push(num);
        const entry = issues.get(num);
        if (entry) {
          entry.labels = entry.labels.filter((l) => (typeof l === "string" ? l : l.name) !== "in-progress");
        }
        return { exitCode: 0, stdout: JSON.stringify({ removed: "in-progress" }), stderr: "" };
      }
      return mockGhExec(cmd, args, opts);
    };

    const jiraBlockedTransitions = [];
    const mockFetch = async (url, init = {}) => {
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
        const transitionId = JSON.parse(init.body).transition.id;
        if (transitionId === "41") {
          jiraBlockedTransitions.push(key);
        }
        return { ok: true, status: 204, text: async () => "" };
      }
      if (url.endsWith("/worklog") && init.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: "wl-1", timeSpent: "5m" }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const result = await runFrontierExecutor({
        cwd: repoDir,
        parentIssueNumber: 2,
        repo: "Gefolgwar/software-factory",
        mode: "fix",
        workspaceId: "w9",
        reuseIdle: true,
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
          if (cmd === "gh") return trackingGhExec(cmd, args, opts);
          if (cmd === "herdr") return mockHerdrExec(cmd, args, opts);
          throw new Error(`Unexpected exec cmd: ${cmd}`);
        },
      });

      assert.equal(result.ok, false);
      assert.equal(result.mode, "fix");
      assert.equal(result.targetBranch, "bugfix/auth-race");
      assert.equal(result.completed.length, 1);
      assert.equal(result.completed[0].issueNumber, 20);
      assert.equal(result.failed.length, 1);
      assert.equal(result.failed[0].issueNumber, 21);
      assert.equal(issues.get(20).state, "closed");
      assert.equal(issues.get(21).state, "open");
      assert.ok(deletedLabels.includes(20), "expected in-progress removed on closed ticket 20");
      assert.ok(deletedLabels.includes(21), "expected in-progress removed on failed ticket 21");
      assert.ok(jiraBlockedTransitions.includes("SF-21"), "expected Jira SF-21 transitioned to blocked on failure");
      assert.ok(promptCalls.some((c) => c.pane === "w9:p2" && c.arg === "/clear"));
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("instructs implementers with worktree path + merge latest targetBranch tip, prefers explicit Jira: KEY, and runs checks on targetBranch after merge-back", async () => {
    const repoDir = createTempProject({ defaultBranch: "main", maxConcurrency: 1 });
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-exec-postmerge-"));
    const capturedPrompts = [];
    const checkCalls = [];

    const issues = new Map([
      [1, { id: 1001, number: 1, title: "Spec: Post-merge check", state: "open", labels: [{ name: "spec" }] }],
      [10, { id: 1010, number: 10, title: "Replace UTF-8 parser", state: "open", labels: [{ name: "ready-for-agent" }], body: "Context mentions UTF-8\nJira: SF-99" }],
    ]);

    const mockGhExec = async (_cmd, args) => {
      const endpoint = args[1] || "";
      if (endpoint === "repos/Gefolgwar/software-factory/issues/1") {
        return { exitCode: 0, stdout: JSON.stringify(issues.get(1)), stderr: "" };
      }
      if (endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
        return { exitCode: 0, stdout: JSON.stringify([issues.get(10)]), stderr: "" };
      }
      if (/dependencies\/blocked_by/.test(endpoint)) {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      if (/issues\/10$/.test(endpoint) && !args.includes("PATCH")) {
        return { exitCode: 0, stdout: JSON.stringify(issues.get(10)), stderr: "" };
      }
      if (/issues\/10$/.test(endpoint) && args.includes("PATCH")) {
        issues.get(10).state = "closed";
        return { exitCode: 0, stdout: JSON.stringify({ number: 10, state: "closed", html_url: "https://example.com/10" }), stderr: "" };
      }
      if (/labels/.test(endpoint)) {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      if (/comments/.test(endpoint)) {
        return { exitCode: 0, stdout: JSON.stringify({ id: 1, html_url: "https://example.com/c" }), stderr: "" };
      }
      throw new Error(`Unexpected gh: ${args.join(" ")}`);
    };

    const paneWorktrees = new Map();
    const mockHerdrExec = async (_cmd, args) => {
      if (args[0] === "pane" && args[1] === "split") {
        const cwdArg = args[args.indexOf("--cwd") + 1];
        paneWorktrees.set("w1:p1", cwdArg);
        return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p1" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "start") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p1" } } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "prompt") {
        const match = args[3].match(/at ([^\s"]+)/);
        if (match) capturedPrompts.push(readFileSync(match[1], "utf8"));
        writeFileSync(path.join(paneWorktrees.get("w1:p1"), "parser.mjs"), "export const utf = 8;\n", "utf8");
        return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "list") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:p1", agent: "claude", agent_status: "idle" }] } }), stderr: "" };
      }
      if (args[0] === "agent" && args[1] === "get") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p1", agent: "claude", agent_status: "idle" } } }), stderr: "" };
      }
      if (args[0] === "pane" && args[1] === "close") {
        return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
      }
      throw new Error(`Unexpected herdr: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.includes("/issue/SF-99/transitions") && (!init.method || init.method === "GET")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ transitions: [{ id: "21", name: "In Progress", to: { name: "In Progress" } }, { id: "31", name: "Done", to: { name: "Done" } }] }) };
      }
      if (url.includes("/issue/SF-99/")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: "wl-1" }) };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    // Update factory.json to run a check script that appends process.cwd() to a log file in tempBase
    const cwdLogFile = path.join(tempBase, "check-cwds.log");
    const checkScript = path.join(tempBase, "log-cwd.mjs");
    writeFileSync(
      checkScript,
      `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(cwdLogFile)}, process.cwd() + "\\n");\n`,
      "utf8"
    );
    const markerCmd = `node "${checkScript}"`;
    writeFileSync(
      path.join(repoDir, ".claude", "factory.json"),
      JSON.stringify({
        jira: {
          projectKey: "SF",
          issueTypes: { parent: "Story", subTask: "Sub-task" },
          statuses: { todo: "To Do", inProgress: "In Progress", inReview: "In Review", done: "Done", blocked: "Blocked" },
        },
        git: { defaultBranch: "main", branchPattern: "feat/<slug>" },
        checks: { test: markerCmd, lint: markerCmd },
        maxConcurrency: 1,
        maxReworkPasses: 2,
      }),
      "utf8"
    );
    git(repoDir, ["add", ".claude/factory.json"]);
    git(repoDir, ["commit", "-m", "chore: update checks"]);

    try {
      const result = await runFrontierExecutor({
        cwd: repoDir,
        parentIssueNumber: 1,
        repo: "Gefolgwar/software-factory",
        mode: "feat",
        slug: "post-merge",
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

      assert.equal(result.ok, true, `Expected ok, failed: ${JSON.stringify(result.failed)}`);
      const loggedCwds = readFileSync(cwdLogFile, "utf8").trim().split(/\r?\n/);
      assert.equal(result.completed[0].jiraKey, "SF-99");
      assert.match(capturedPrompts[0], /git merge feat\/post-merge/);
      assert.match(capturedPrompts[0], /sf-exec-postmerge/);
      assert.ok(loggedCwds.some((c) => path.resolve(c) === path.resolve(repoDir)), "expected post-merge checks on targetBranch repoDir");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
