import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  classifyPrompt,
  parseFactoryArgs,
  checkSpecConsistency,
  publishPlan,
  reconstructResumeState,
} from "../src/pipeline.mjs";

function createContributionRepo(content) {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-pipe-"));
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "constitution.md"), content, "utf8");
  return dir;
}

describe("factory pipeline", () => {
  describe("intake & prompt classification", () => {
    it("parses /factory flags (--auto, --resume #<spec-issue>) and prompt text", () => {
      assert.deepEqual(parseFactoryArgs("--auto Add user audit log"), {
        auto: true,
        resumeSpecNumber: null,
        prompt: "Add user audit log",
      });

      assert.deepEqual(parseFactoryArgs("--resume #42"), {
        auto: false,
        resumeSpecNumber: 42,
        prompt: "",
      });

      assert.deepEqual(parseFactoryArgs("--resume 42 --auto"), {
        auto: true,
        resumeSpecNumber: 42,
        prompt: "",
      });
    });

    it("classifies clear feat and fix prompts using intent and docs/contribution.md rules", async () => {
      const dir = createContributionRepo(
        [
          "# Contribution Guidelines",
          "- Use `feat/<slug>` branch for new features (`feat` mode).",
          "- Use current branch for bug fixes, regressions, or hotfixes (`fix` mode).",
        ].join("\n")
      );

      try {
        const featRes = await classifyPrompt({
          cwd: dir,
          prompt: "Implement OAuth2 login flow and session middleware",
        });
        assert.equal(featRes.mode, "feat");
        assert.equal(featRes.ambiguous, false);
        assert.ok(featRes.constitutionRules.length > 0);

        const fixRes = await classifyPrompt({
          cwd: dir,
          prompt: "Fix race condition crashing session refresh on concurrent requests",
        });
        assert.equal(fixRes.mode, "fix");
        assert.equal(fixRes.ambiguous, false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("surfaces ambiguous classification instead of silently guessing when signals conflict or are absent", async () => {
      const dir = createContributionRepo("# Contribution Guidelines\nUse feat or fix.\n");

      try {
        const mixed = await classifyPrompt({
          cwd: dir,
          prompt: "Add retry logic to fix webhook delivery timeout",
        });
        assert.equal(mixed.ambiguous, true);
        assert.deepEqual(mixed.candidates, ["feat", "fix"]);

        const vague = await classifyPrompt({
          cwd: dir,
          prompt: "Update authentication module",
        });
        assert.equal(vague.ambiguous, true);
        assert.deepEqual(vague.candidates, ["feat", "fix"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("in-memory Spec-Kit cross-artifact consistency check", () => {
    it("passes when Constitution, Spec stories, and Ticket DAG are aligned and acyclic with test criteria", async () => {
      const dir = createContributionRepo(
        [
          "# Contribution Guidelines",
          "- Use zero-dependency Node.js ESM (`node:test`).",
          "- Never write factory Markdown files into the target repository.",
        ].join("\n")
      );

      try {
        const result = await checkSpecConsistency({
          cwd: dir,
          spec: {
            title: "Spec: Audit log pipeline",
            problem: "Need structured audit logging.",
            solution: "Emit JSON audit events.",
            userStories: ["US-1: Operator views audit log entries"],
            testingDecisions: "Verify JSON lines via node:test at logger seam.",
          },
          tickets: [
            {
              id: "T1",
              title: "1. Audit event serializer",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Serializes event with timestamp and actor", "Verified via node:test"],
              blockedBy: [],
            },
            {
              id: "T2",
              title: "2. Audit CLI command",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Prints JSON array on stdout", "Integration test covers exit code"],
              blockedBy: ["T1"],
            },
          ],
        });

        assert.equal(result.ok, true);
        assert.equal(result.issues.length, 0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("detects unmapped user stories, cyclic/unknown blockers, missing test criteria, and Zero-Repo-MD violations", async () => {
      const dir = createContributionRepo("# Contribution Guidelines\nUse node:test.\n");

      try {
        const result = await checkSpecConsistency({
          cwd: dir,
          spec: {
            title: "Spec: Broken plan",
            problem: "Problem",
            solution: "Write specs into .specify/spec.md and jobs/run.md",
            userStories: ["US-1: First story", "US-2: Orphan story"],
            testingDecisions: "",
          },
          tickets: [
            {
              id: "T1",
              title: "1. First slice",
              storyRefs: ["US-1"],
              acceptanceCriteria: [],
              blockedBy: ["T2", "T99"],
            },
            {
              id: "T2",
              title: "2. Second slice",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Works"],
              blockedBy: ["T1"],
            },
          ],
        });

        assert.equal(result.ok, false);
        const codes = new Set(result.issues.map((i) => i.code));
        assert.ok(codes.has("UNMAPPED_USER_STORY"), "expected UNMAPPED_USER_STORY");
        assert.ok(codes.has("UNKNOWN_BLOCKER"), "expected UNKNOWN_BLOCKER");
        assert.ok(codes.has("DEPENDENCY_CYCLE"), "expected DEPENDENCY_CYCLE");
        assert.ok(codes.has("MISSING_TEST_CRITERIA"), "expected MISSING_TEST_CRITERIA");
        assert.ok(codes.has("ZERO_REPO_MD_VIOLATION"), "expected ZERO_REPO_MD_VIOLATION");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("rejects empty userStories and enforces forbidden constitution patterns from docs/contribution.md and CLAUDE.md", async () => {
      const dir = createContributionRepo(
        [
          "# Contribution Guidelines",
          "- Never use `eval()` or `new Function()`.",
          "- Always use ESM modules.",
        ].join("\n")
      );
      writeFileSync(path.join(dir, "CLAUDE.md"), "- Never use CommonJS `require()`.\n", "utf8");

      try {
        const emptyStories = await checkSpecConsistency({
          cwd: dir,
          spec: {
            title: "Spec: Empty stories",
            problem: "Problem",
            solution: "Solution",
            userStories: [],
            testingDecisions: "Verify at seam.",
          },
          tickets: [
            {
              id: "T1",
              title: "1. Slice",
              storyRefs: [],
              acceptanceCriteria: ["Passes node:test"],
              blockedBy: [],
            },
          ],
        });
        assert.equal(emptyStories.ok, false);
        assert.ok(emptyStories.issues.some((i) => i.code === "EMPTY_USER_STORIES"));

        const constitutionBreach = await checkSpecConsistency({
          cwd: dir,
          spec: {
            title: "Spec: Dynamic eval",
            problem: "Problem",
            solution: "Use eval() to parse user input dynamically.",
            userStories: ["US-1: Parse input"],
            testingDecisions: "Verify via node:test.",
          },
          tickets: [
            {
              id: "T1",
              title: "1. Parser",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Passes node:test"],
              blockedBy: [],
            },
          ],
        });
        assert.equal(constitutionBreach.ok, false);
        assert.ok(constitutionBreach.issues.some((i) => i.code === "CONSTITUTION_VIOLATION"));

        const classified = await classifyPrompt({
          cwd: dir,
          prompt: "Implement dynamic plugin loader using eval()",
        });
        assert.equal(classified.constitutionViolations.length, 1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("publishPlan (GitHub Spec + blocked_by sub-issues + OpenProject parent/child + relations)", () => {
    it("publishes Spec, sub-issues with native blocked_by edges, and synced OpenProject Parent/Child work packages + blocked relations without writing repo files", async () => {
      const dir = createContributionRepo("# Contribution Guidelines\nUse ESM and node:test.\n");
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
          git: { defaultBranch: "main" },
          checks: { test: "npm test", lint: "npm run lint" },
        }),
        "utf8"
      );

      let nextGhNumber = 100;
      let nextOpId = 10;
      const createdGhIssues = [];
      const createdSubEdges = [];
      const createdBlockers = [];
      const createdWorkPackages = [];
      const opLinks = [];
      const opRelations = [];

      const mockExec = async (cmd, args, opts) => {
        assert.equal(cmd, "gh");
        const endpoint = args[1] || "";
        if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
          const body = JSON.parse(opts.input);
          const num = nextGhNumber++;
          const record = {
            id: 5000 + num,
            number: num,
            title: body.title,
            body: body.body,
            labels: body.labels || [],
            html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}`,
          };
          createdGhIssues.push(record);
          return { exitCode: 0, stdout: JSON.stringify(record), stderr: "" };
        }
        const subMatch = endpoint.match(/issues\/(\d+)\/sub_issues$/);
        if (args[0] === "api" && subMatch && args.includes("POST")) {
          const body = JSON.parse(opts.input);
          createdSubEdges.push({ parentNumber: Number(subMatch[1]), subIssueId: body.sub_issue_id });
          return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        const issuePatchMatch = endpoint.match(/issues\/(\d+)$/);
        if (args[0] === "api" && issuePatchMatch && args.includes("PATCH")) {
          const found = createdGhIssues.find((i) => i.number === Number(issuePatchMatch[1]));
          const patch = JSON.parse(opts.input);
          if (patch.body !== undefined) found.body = patch.body;
          if (patch.title !== undefined) found.title = patch.title;
          return { exitCode: 0, stdout: JSON.stringify(found), stderr: "" };
        }
        const issueGetMatch = endpoint.match(/issues\/(\d+)$/);
        if (args[0] === "api" && issueGetMatch && !args.includes("POST")) {
          const found = createdGhIssues.find((i) => i.number === Number(issueGetMatch[1]));
          return { exitCode: 0, stdout: JSON.stringify(found), stderr: "" };
        }
        const blockMatch = endpoint.match(/issues\/(\d+)\/dependencies\/blocked_by$/);
        if (args[0] === "api" && blockMatch && args.includes("POST")) {
          const body = JSON.parse(opts.input);
          createdBlockers.push({ issueNumber: Number(blockMatch[1]), blockerId: body.issue_id });
          return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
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
        if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
          const payload = JSON.parse(init.body);
          const id = nextOpId++;
          const key = `OP#${id}`;
          createdWorkPackages.push({ id, key, payload });
          return {
            ok: true,
            status: 201,
            text: async () => JSON.stringify({ id, subject: payload.subject }),
          };
        }
        if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
          opLinks.push(JSON.parse(init.body));
          return {
            ok: true,
            status: 201,
            text: async () => JSON.stringify({ id: 901 }),
          };
        }
        const relMatch = url.match(/\/api\/v3\/work_packages\/(\d+)\/relations$/);
        if (relMatch && init.method === "POST") {
          opRelations.push({ fromId: relMatch[1], ...JSON.parse(init.body) });
          return {
            ok: true,
            status: 201,
            text: async () => JSON.stringify({ id: 701, type: "blocks" }),
          };
        }
        throw new Error(`Unexpected fetch: ${init.method} ${url}`);
      };

      try {
        const published = await publishPlan({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          mode: "feat",
          spec: {
            title: "Spec: Audit Log",
            problem: "Missing audit trail.",
            solution: "Emit structured JSON logs.",
            userStories: ["US-1: View audit logs"],
            testingDecisions: "Test serializer and CLI seam.",
          },
          tickets: [
            {
              id: "T1",
              title: "1. Audit serializer",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Formats JSON line"],
              blockedBy: [],
            },
            {
              id: "T2",
              title: "2. Audit CLI integration",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Outputs JSON via factory-cli"],
              blockedBy: ["T1"],
            },
          ],
          env: {
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
        });

        assert.equal(published.ok, true);
        assert.equal(published.specIssue.number, 100);
        assert.deepEqual(createdGhIssues[0].labels, ["spec", "feat", "ready-for-agent"]);
        assert.deepEqual(createdGhIssues[1].labels, ["task", "ready-for-agent"]);
        assert.equal(published.opParent.key, "OP#10");
        assert.equal(published.tickets.length, 2);
        assert.equal(published.tickets[0].issueNumber, 101);
        assert.equal(published.tickets[0].openProjectKey, "OP#11");
        assert.equal(published.tickets[1].issueNumber, 102);
        assert.equal(published.tickets[1].openProjectKey, "OP#12");

        // Verify native sub-issues and blocked_by edge
        assert.equal(createdSubEdges.length, 2);
        assert.equal(createdBlockers.length, 1);
        assert.deepEqual(createdBlockers[0], { issueNumber: 102, blockerId: 5101 });

        // Verify OpenProject parent & child work packages + [#N] prefixes + activity links + blocked relation
        assert.equal(createdWorkPackages[0].payload.subject, "[#100] Spec: Audit Log");
        assert.equal(createdWorkPackages[1].payload.subject, "[#101] 1. Audit serializer");
        assert.equal(createdWorkPackages[2].payload.subject, "[#102] 2. Audit CLI integration");
        assert.equal(createdWorkPackages[0].payload._links.type.href, "/api/v3/types/4");
        assert.equal(createdWorkPackages[1].payload._links.type.href, "/api/v3/types/1");
        assert.equal(createdWorkPackages[1].payload._links.parent.href, "/api/v3/work_packages/10");
        assert.equal(opLinks.length, 3);
        assert.equal(opRelations.length, 1);
        assert.deepEqual(opRelations[0], {
          fromId: "12",
          type: "blocked",
          _links: { to: { href: "/api/v3/work_packages/11" } },
        });
        assert.match(createdGhIssues[0].body, /OP#10/);
        assert.match(createdGhIssues[1].body, /OP#11/);

        // Zero repo MD clutter
        assert.deepEqual(readdirSync(dir).sort(), [".claude", "docs"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("uses GitHub-first OpenProject types (fix/task/review) when available in the OpenProject project", async () => {
      const dir = createContributionRepo("# Contribution Guidelines\nUse ESM and node:test.\n");
      mkdirSync(path.join(dir, ".claude"), { recursive: true });
      writeFileSync(
        path.join(dir, ".claude", "factory.json"),
        JSON.stringify({
          openproject: {
            project: "software-factory",
            types: { parent: "feat", subTask: "task" },
            statuses: {
              todo: "open",
              inProgress: "in-progress",
              inReview: "in-review",
              done: "closed",
              blocked: "blocked",
              archived: "archived",
            },
          },
          git: { defaultBranch: "main" },
          checks: { test: "npm test", lint: "npm run lint" },
        }),
        "utf8"
      );

      let nextGhNumber = 200;
      let nextOpId = 20;
      const createdGhIssues = [];
      const createdWorkPackages = [];

      const mockExec = async (_cmd, args, opts) => {
        const endpoint = args[1] || "";
        if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
          const body = JSON.parse(opts.input);
          const num = nextGhNumber++;
          const record = {
            id: 6000 + num,
            number: num,
            title: body.title,
            body: body.body,
            labels: body.labels || [],
            html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}`,
          };
          createdGhIssues.push(record);
          return { exitCode: 0, stdout: JSON.stringify(record), stderr: "" };
        }
        if (args[0] === "api" && /issues\/\d+\/sub_issues$/.test(endpoint) && args.includes("POST")) {
          return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        const patchMatch = endpoint.match(/issues\/(\d+)$/);
        if (args[0] === "api" && patchMatch && args.includes("PATCH")) {
          const found = createdGhIssues.find((i) => i.number === Number(patchMatch[1]));
          const patch = JSON.parse(opts.input);
          if (patch.body !== undefined) found.body = patch.body;
          return { exitCode: 0, stdout: JSON.stringify(found), stderr: "" };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      };

      const mockFetch = async (url, init = {}) => {
        if (url.includes("/api/v3/projects?filters=")) {
          return { ok: true, status: 200, text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }) };
        }
        if (url.endsWith("/api/v3/projects/7/types")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              _embedded: {
                elements: [
                  { id: 10, name: "feat", _links: { self: { href: "/api/v3/types/10" } } },
                  { id: 11, name: "fix", _links: { self: { href: "/api/v3/types/11" } } },
                  { id: 12, name: "task", _links: { self: { href: "/api/v3/types/12" } } },
                  { id: 13, name: "review", _links: { self: { href: "/api/v3/types/13" } } },
                ],
              },
            }),
          };
        }
        if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
          const payload = JSON.parse(init.body);
          const id = nextOpId++;
          createdWorkPackages.push({ id, payload });
          return { ok: true, status: 201, text: async () => JSON.stringify({ id, subject: payload.subject }) };
        }
        if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
          return { ok: true, status: 201, text: async () => JSON.stringify({ id: 901 }) };
        }
        throw new Error(`Unexpected fetch: ${init.method} ${url}`);
      };

      try {
        const published = await publishPlan({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          mode: "fix",
          spec: {
            title: "Fix: Crash on empty payload",
            problem: "Crashes on empty payload.",
            solution: "Guard null input.",
            userStories: ["US-1: Handle empty payload safely"],
            testingDecisions: "Verify via node:test.",
          },
          tickets: [
            {
              id: "T1",
              title: "Guard null input",
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Returns error cleanly"],
              blockedBy: [],
            },
            {
              id: "T2",
              title: "Review finding",
              labels: ["factory:review"],
              storyRefs: ["US-1"],
              acceptanceCriteria: ["Addresses review finding"],
              blockedBy: [],
            },
          ],
          env: { OPENPROJECT_BASE_URL: "https://openproject.example.com", OPENPROJECT_API_TOKEN: "secret" },
          exec: mockExec,
          fetch: mockFetch,
        });

        assert.equal(published.ok, true);
        assert.deepEqual(createdGhIssues[0].labels, ["spec", "fix", "ready-for-agent"]);
        assert.equal(createdWorkPackages[0].payload._links.type.href, "/api/v3/types/11");
        assert.equal(createdWorkPackages[0].payload.subject, "[#200] Fix: Crash on empty payload");
        assert.equal(createdWorkPackages[1].payload._links.type.href, "/api/v3/types/12");
        assert.equal(createdWorkPackages[2].payload._links.type.href, "/api/v3/types/13");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("reconstructResumeState (idempotent --resume recovery)", () => {
    function initRepoWithBranch(branchName) {
      const dir = mkdtempSync(path.join(tmpdir(), "sf-resume-"));
      const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true }).trim();
      git(["init", "-b", "main"]);
      git(["config", "user.name", "Factory Test"]);
      git(["config", "user.email", "factory@example.com"]);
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
          git: { defaultBranch: "main", branchPattern: "feat/<slug>" },
          checks: { test: "npm test", lint: "npm run lint" },
        }),
        "utf8"
      );
      writeFileSync(path.join(dir, "README.md"), "# Demo\n", "utf8");
      git(["add", "."]);
      git(["commit", "-m", "chore: init"]);
      if (branchName && branchName !== "main") {
        git(["checkout", "-b", branchName]);
      }
      return dir;
    }

    it("resumes at implementation phase when open implementation sub-issues remain without duplicating issues", async () => {
      const dir = initRepoWithBranch("feat/spec-42");
      const issues = new Map([
        [42, { id: 4200, number: 42, title: "Spec: Audit", state: "open", html_url: "https://github.com/o/r/issues/42", labels: [{ name: "spec" }], body: "Mode: `feat`\nOpenProject: OP#100" }],
        [43, { id: 4300, number: 43, title: "1. Done slice", state: "closed", html_url: "https://github.com/o/r/issues/43", labels: [{ name: "ready-for-agent" }], body: "OpenProject: OP#101" }],
        [44, { id: 4400, number: 44, title: "2. Open slice", state: "open", html_url: "https://github.com/o/r/issues/44", labels: [{ name: "ready-for-agent" }], body: "OpenProject: OP#102" }],
      ]);

      const mockExec = async (cmd, args) => {
        assert.equal(cmd, "gh");
        const endpoint = args[1] || "";
        if (endpoint === "repos/Gefolgwar/software-factory/issues/42") {
          return { exitCode: 0, stdout: JSON.stringify(issues.get(42)), stderr: "" };
        }
        if (endpoint === "repos/Gefolgwar/software-factory/issues/42/sub_issues?per_page=100") {
          return { exitCode: 0, stdout: JSON.stringify([issues.get(43), issues.get(44)]), stderr: "" };
        }
        if (endpoint === "repos/Gefolgwar/software-factory/issues/44/dependencies/blocked_by?per_page=100") {
          return { exitCode: 0, stdout: JSON.stringify([{ number: 43, state: "closed" }]), stderr: "" };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      };

      const mockFetch = async (url) => {
        if (url.endsWith("/api/v3/work_packages/100")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              id: 100,
              subject: "Spec: Audit",
              lockVersion: 2,
              _links: {
                status: { title: "In progress" },
                type: { title: "Feature" },
                children: [
                  { href: "/api/v3/work_packages/101", title: "1. Done slice" },
                  { href: "/api/v3/work_packages/102", title: "2. Open slice" },
                ],
              },
            }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      try {
        const state = await reconstructResumeState({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          specIssueNumber: 42,
          env: {
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
        });

        assert.equal(state.ok, true);
        assert.equal(state.resumePhase, "implement");
        assert.equal(state.mode, "feat");
        assert.equal(state.currentBranch, "feat/spec-42");
        assert.equal(state.opParentKey, "OP#100");
        assert.deepEqual(state.frontier.map((f) => f.number), [44]);
        assert.deepEqual(state.closedSubIssues.map((i) => i.number), [43]);
        assert.equal(state.openFindings.length, 0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("resumes at quality_fix when implementation tickets are closed but open findings exist, and finalize when all sub-issues are closed", async () => {
      const dir = initRepoWithBranch("main");
      const mockExecWithFinding = async (cmd, args) => {
        const endpoint = args[1] || "";
        if (endpoint === "repos/Gefolgwar/software-factory/issues/50") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              id: 5000,
              number: 50,
              title: "Spec: Fix login",
              state: "open",
              html_url: "https://github.com/o/r/issues/50",
              labels: [{ name: "spec" }],
              body: "Mode: `fix`\nOpenProject: OP#200",
            }),
            stderr: "",
          };
        }
        if (endpoint === "repos/Gefolgwar/software-factory/issues/50/sub_issues?per_page=100") {
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              { id: 5001, number: 51, title: "1. Patch auth", state: "closed", html_url: "https://github.com/o/r/issues/51", labels: [{ name: "ready-for-agent" }] },
              { id: 5002, number: 52, title: "Review finding: missing test", state: "open", html_url: "https://github.com/o/r/issues/52", labels: [{ name: "factory:review" }, { name: "ready-for-agent" }] },
            ]),
            stderr: "",
          };
        }
        if (endpoint === "repos/Gefolgwar/software-factory/issues/52/dependencies/blocked_by?per_page=100") {
          return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      };

      const mockExecAllClosed = async (cmd, args) => {
        const endpoint = args[1] || "";
        if (endpoint === "repos/Gefolgwar/software-factory/issues/50") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              id: 5000,
              number: 50,
              title: "Spec: Fix login",
              state: "open",
              html_url: "https://github.com/o/r/issues/50",
              labels: [{ name: "spec" }],
              body: "Mode: `fix`\nOpenProject: OP#200",
            }),
            stderr: "",
          };
        }
        if (endpoint === "repos/Gefolgwar/software-factory/issues/50/sub_issues?per_page=100") {
          return {
            exitCode: 0,
            stdout: JSON.stringify([
              { id: 5001, number: 51, title: "1. Patch auth", state: "closed", html_url: "https://github.com/o/r/issues/51", labels: [{ name: "ready-for-agent" }] },
              { id: 5002, number: 52, title: "Review finding: missing test", state: "closed", html_url: "https://github.com/o/r/issues/52", labels: [{ name: "factory:review" }] },
            ]),
            stderr: "",
          };
        }
        throw new Error(`Unexpected gh call: ${args.join(" ")}`);
      };

      const mockFetch = async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          id: 200,
          subject: "Spec: Fix login",
          lockVersion: 1,
          _links: { status: { title: "In progress" }, type: { title: "Feature" }, children: [] },
        }),
      });

      try {
        const findingState = await reconstructResumeState({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          specIssueNumber: 50,
          env: {
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExecWithFinding,
          fetch: mockFetch,
        });
        assert.equal(findingState.resumePhase, "quality_fix");
        assert.equal(findingState.mode, "fix");
        assert.deepEqual(findingState.openFindings.map((f) => f.number), [52]);

        const finalizeState = await reconstructResumeState({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          specIssueNumber: 50,
          env: {
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExecAllClosed,
          fetch: mockFetch,
        });
        assert.equal(finalizeState.resumePhase, "quality_or_finalize");
        assert.equal(finalizeState.openFindings.length, 0);
        assert.equal(finalizeState.openTickets.length, 0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

});
