import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFinalize } from "../src/finalize.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function createTempProject({ defaultBranch = "main" } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-fin-repo-"));
  git(dir, ["init", "-b", defaultBranch]);
  git(dir, ["config", "user.name", "Factory Test"]);
  git(dir, ["config", "user.email", "factory@example.com"]);
  git(dir, ["config", "core.autocrlf", "false"]);

  mkdirSync(path.join(dir, ".claude"), { recursive: true });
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
      maxConcurrency: 3,
      maxReworkPasses: 2,
    }),
    "utf8"
  );
  writeFileSync(path.join(dir, "index.mjs"), "export const ok = true;\n", "utf8");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: init"]);
  return dir;
}

describe("feat/fix finalization", () => {
  it("opens a /pr formatted GitHub PR with Closes #<spec>, OpenProject parent key, closed tickets, and Fix Reports for feat, and transitions OpenProject to inReview", async () => {
    const repoDir = createTempProject({ defaultBranch: "main" });
    git(repoDir, ["checkout", "-b", "feat/demo-feature"]);
    const prPayloads = [];
    const opTransitions = [];
    const ghClosures = [];

    const mockGhExec = async (cmd, args, opts) => {
      assert.equal(cmd, "gh");
      const endpoint = args[1] || "";
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 1001,
            number: 1,
            title: "Spec: Demo Feature",
            state: "open",
            html_url: "https://github.com/Gefolgwar/software-factory/issues/1",
            labels: [{ name: "spec" }],
          }),
          stderr: "",
        };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            { id: 1002, number: 2, title: "1. Slice A", state: "closed", html_url: "https://github.com/Gefolgwar/software-factory/issues/2", labels: [] },
            { id: 1003, number: 3, title: "Fix XSS", state: "closed", html_url: "https://github.com/Gefolgwar/software-factory/issues/3", labels: [{ name: "factory:security" }] },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/3/comments?per_page=100") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            { id: 9, body: "## Fix Report\n\n- **Root Cause:** Unescaped output\n- **Changes Made:** Escaped HTML\n- **Commit SHA:** abc1234\n- **Verification Output:** `npm test` (exit 0)" },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/2/comments?per_page=100") {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/pulls" && args.includes("POST")) {
        const body = JSON.parse(opts.input);
        prPayloads.push(body);
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            number: 42,
            html_url: "https://github.com/Gefolgwar/software-factory/pull/42",
            title: body.title,
          }),
          stderr: "",
        };
      }
      if (args[0] === "api" && /issues\/\d+$/.test(endpoint) && args.includes("PATCH")) {
        ghClosures.push(Number(endpoint.match(/issues\/(\d+)$/)[1]));
        return { exitCode: 0, stdout: JSON.stringify({ number: 1, state: "closed" }), stderr: "" };
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.endsWith("/api/v3/statuses")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              elements: [
                { id: 9, name: "In testing", _links: { self: { href: "/api/v3/statuses/9" } } },
                { id: 12, name: "Closed", _links: { self: { href: "/api/v3/statuses/12" } } },
              ],
            },
          }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/1") && (!init.method || init.method === "GET")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: 1, lockVersion: 2 }) };
      }
      if (url.endsWith("/api/v3/work_packages/1") && init.method === "PATCH") {
        const body = JSON.parse(init.body);
        opTransitions.push({ key: "OP#1", statusHref: body._links.status.href });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: 1, lockVersion: 3, _links: { status: { title: "In testing" } } }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const result = await runFinalize({
        cwd: repoDir,
        mode: "feat",
        parentIssueNumber: 1,
        opParentKey: "OP#1",
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/demo-feature",
        beforeEvidence: "0 failing -> feature not implemented",
        afterEvidence: "34/34 tests passing (`npm test`)",
        mergeDanger: { door: "two-way", blastRadius: "medium", notes: "Additive module changes" },
        env: {
          ...process.env,
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret",
        },
        fetch: mockFetch,
        exec: mockGhExec,
      });

      assert.equal(result.ok, true);
      assert.equal(result.mode, "feat");
      assert.equal(result.pr.number, 42);
      assert.equal(result.openProjectStatus, "In testing");
      assert.deepEqual(ghClosures, []);

      assert.equal(prPayloads.length, 1);
      const pr = prPayloads[0];
      assert.equal(pr.head, "feat/demo-feature");
      assert.equal(pr.base, "main");
      assert.match(pr.body, /## Summary/);
      assert.match(pr.body, /## Evidence/);
      assert.match(pr.body, /\*\*Before:\*\*/);
      assert.match(pr.body, /\*\*After:\*\*/);
      assert.match(pr.body, /## Merge Danger/);
      assert.match(pr.body, /\*\*Door:\*\* two-way/);
      assert.match(pr.body, /\*\*Blast Radius:\*\* medium/);
      assert.match(pr.body, /Closes #1/);
      assert.match(pr.body, /OpenProject: OP#1/);
      assert.match(pr.body, /#2/);
      assert.match(pr.body, /#3/);
      assert.match(pr.body, /## Fix Report/);
      assert.match(pr.body, /abc1234/);
      assert.ok(opTransitions.some((t) => t.key === "OP#1" && t.statusHref === "/api/v3/statuses/9"));
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("posts Final Factory Summary, closes Spec issue immediately, and transitions OpenProject parent to done for fix mode", async () => {
    const repoDir = createTempProject({ defaultBranch: "main" });
    git(repoDir, ["checkout", "-b", "hotfix/null-deref"]);
    const ghComments = [];
    const ghClosures = [];
    const opTransitions = [];

    const mockGhExec = async (cmd, args, opts) => {
      const endpoint = args[1] || "";
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/9" && args.includes("PATCH")) {
        ghClosures.push(9);
        return { exitCode: 0, stdout: JSON.stringify({ number: 9, state: "closed", html_url: "https://github.com/Gefolgwar/software-factory/issues/9" }), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/9") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 1009,
            number: 9,
            title: "Spec: Fix null deref",
            state: "open",
            html_url: "https://github.com/Gefolgwar/software-factory/issues/9",
            labels: [{ name: "spec" }],
          }),
          stderr: "",
        };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/9/sub_issues?per_page=100") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            { id: 1010, number: 10, title: "1. Guard null input", state: "closed", html_url: "https://github.com/Gefolgwar/software-factory/issues/10", labels: [] },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/10/comments?per_page=100") {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues/9/comments" && args.includes("POST")) {
        const body = JSON.parse(opts.input);
        ghComments.push({ num: 9, body: body.body });
        return { exitCode: 0, stdout: JSON.stringify({ id: 77, html_url: "https://github.com/Gefolgwar/software-factory/issues/9#c77" }), stderr: "" };
      }
      if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/pulls") {
        throw new Error("fix mode must not open a PR");
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.endsWith("/api/v3/statuses")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              elements: [{ id: 12, name: "Closed", _links: { self: { href: "/api/v3/statuses/12" } } }],
            },
          }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/9") && (!init.method || init.method === "GET")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: 9, lockVersion: 1 }) };
      }
      if (url.endsWith("/api/v3/work_packages/9") && init.method === "PATCH") {
        const body = JSON.parse(init.body);
        opTransitions.push({ key: "OP#9", statusHref: body._links.status.href });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: 9, lockVersion: 2, _links: { status: { title: "Closed" } } }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const result = await runFinalize({
        cwd: repoDir,
        mode: "fix",
        parentIssueNumber: 9,
        opParentKey: "OP#9",
        repo: "Gefolgwar/software-factory",
        targetBranch: "hotfix/null-deref",
        afterEvidence: "35/35 tests passing",
        env: {
          ...process.env,
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret",
        },
        fetch: mockFetch,
        exec: mockGhExec,
      });

      assert.equal(result.ok, true);
      assert.equal(result.mode, "fix");
      assert.equal(result.specClosed, true);
      assert.equal(result.openProjectStatus, "Closed");
      assert.equal(ghComments.length, 1);
      assert.match(ghComments[0].body, /## Final Factory Summary/);
      assert.match(ghComments[0].body, /OP#9/);
      assert.match(ghComments[0].body, /#10/);
      assert.match(ghComments[0].body, /hotfix\/null-deref/);
      assert.deepEqual(ghClosures, [9]);
      assert.ok(opTransitions.some((t) => t.key === "OP#9" && t.statusHref === "/api/v3/statuses/12"));
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("pushes targetBranch to origin remote before creating PR when origin exists", async () => {
    const repoDir = createTempProject({ defaultBranch: "main" });
    const bareRemote = mkdtempSync(path.join(tmpdir(), "sf-fin-remote-"));
    git(bareRemote, ["init", "--bare"]);
    git(repoDir, ["remote", "add", "origin", bareRemote]);
    git(repoDir, ["checkout", "-b", "feat/pushed-branch"]);
    writeFileSync(path.join(repoDir, "feature.mjs"), "export const pushed = true;\n", "utf8");
    git(repoDir, ["add", "feature.mjs"]);
    git(repoDir, ["commit", "-m", "feat: add pushed module"]);

    const events = [];
    const mockGhExec = async (_cmd, args, opts) => {
      const endpoint = args[1] || "";
      if (endpoint === "repos/Gefolgwar/software-factory/issues/1") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 1, number: 1, title: "Spec: Push", state: "open", labels: [] }), stderr: "" };
      }
      if (endpoint === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      if (endpoint === "repos/Gefolgwar/software-factory/pulls" && args.includes("POST")) {
        events.push("gh:create-pr");
        const remoteRefs = git(bareRemote, ["show-ref"]);
        assert.match(remoteRefs, /refs\/heads\/feat\/pushed-branch/);
        const body = JSON.parse(opts.input);
        return { exitCode: 0, stdout: JSON.stringify({ number: 55, title: body.title, html_url: "https://example.com/pull/55" }), stderr: "" };
      }
      throw new Error(`Unexpected gh: ${args.join(" ")}`);
    };

    try {
      const result = await runFinalize({
        cwd: repoDir,
        mode: "feat",
        parentIssueNumber: 1,
        repo: "Gefolgwar/software-factory",
        targetBranch: "feat/pushed-branch",
        exec: mockGhExec,
      });
      assert.equal(result.ok, true);
      assert.equal(result.pushed, true);
      assert.deepEqual(events, ["gh:create-pr"]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(bareRemote, { recursive: true, force: true });
    }
  });

  it("archives OpenProject parent spec and closed subtasks when archived status is available", async () => {
    const repoDir = createTempProject({ defaultBranch: "main" });
    git(repoDir, ["checkout", "-b", "hotfix/archive-test"]);
    const opTransitions = [];

    const mockGhExec = async (_cmd, args) => {
      const endpoint = args[1] || "";
      if (endpoint === "repos/Gefolgwar/software-factory/issues/9" && args.includes("PATCH")) {
        return { exitCode: 0, stdout: JSON.stringify({ number: 9, state: "closed", html_url: "https://github.com/Gefolgwar/software-factory/issues/9" }), stderr: "" };
      }
      if (endpoint === "repos/Gefolgwar/software-factory/issues/9") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ id: 1009, number: 9, title: "Fix: Archive", state: "open", labels: [{ name: "spec" }, { name: "fix" }] }),
          stderr: "",
        };
      }
      if (endpoint === "repos/Gefolgwar/software-factory/issues/9/sub_issues?per_page=100") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            { id: 1010, number: 10, title: "Sub 1", state: "closed", body: "OpenProject: OP#10", labels: [] },
            { id: 1011, number: 11, title: "Sub 2", state: "closed", body: "OpenProject: OP#11", labels: [] },
          ]),
          stderr: "",
        };
      }
      if (/issues\/(10|11)\/comments\?per_page=100$/.test(endpoint)) {
        return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
      }
      if (endpoint === "repos/Gefolgwar/software-factory/issues/9/comments" && args.includes("POST")) {
        return { exitCode: 0, stdout: JSON.stringify({ id: 77 }), stderr: "" };
      }
      throw new Error(`Unexpected gh args: ${args.join(" ")}`);
    };

    const mockFetch = async (url, init = {}) => {
      if (url.endsWith("/api/v3/statuses")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              elements: [
                { id: 12, name: "closed", _links: { self: { href: "/api/v3/statuses/12" } } },
                { id: 15, name: "archived", _links: { self: { href: "/api/v3/statuses/15" } } },
              ],
            },
          }),
        };
      }
      const wpMatch = url.match(/\/api\/v3\/work_packages\/(\d+)$/);
      if (wpMatch && (!init.method || init.method === "GET")) {
        const id = Number(wpMatch[1]);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id,
            lockVersion: 1,
            _links: {
              children: id === 9 ? [{ href: "/api/v3/work_packages/10", title: "Sub 1" }, { href: "/api/v3/work_packages/11", title: "Sub 2" }] : [],
            },
          }),
        };
      }
      if (wpMatch && init.method === "PATCH") {
        const body = JSON.parse(init.body);
        opTransitions.push({ key: `OP#${wpMatch[1]}`, statusHref: body._links.status.href });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: Number(wpMatch[1]), lockVersion: 2, _links: { status: { title: "archived" } } }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const result = await runFinalize({
        cwd: repoDir,
        mode: "fix",
        parentIssueNumber: 9,
        opParentKey: "OP#9",
        repo: "Gefolgwar/software-factory",
        targetBranch: "hotfix/archive-test",
        env: { OPENPROJECT_BASE_URL: "https://openproject.example.com", OPENPROJECT_API_TOKEN: "secret" },
        fetch: mockFetch,
        exec: mockGhExec,
      });

      assert.equal(result.ok, true);
      assert.equal(result.openProjectStatus, "archived");
      assert.deepEqual(result.archivedSubtasks.sort(), ["OP#10", "OP#11"]);
      assert.deepEqual(opTransitions, [
        { key: "OP#9", statusHref: "/api/v3/statuses/15" },
        { key: "OP#10", statusHref: "/api/v3/statuses/15" },
        { key: "OP#11", statusHref: "/api/v3/statuses/15" },
      ]);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
