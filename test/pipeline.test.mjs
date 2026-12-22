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
  runFactoryPipeline,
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
        assert.deepEqual(createdGhIssues[0].labels, ["spec", "ready-for-agent"]);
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

        // Verify OpenProject parent & child work packages + activity links + blocked relation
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

  describe("runFactoryPipeline (approval gate, --auto, and --resume orchestration)", () => {
    function setupPipelineRepo() {
      const dir = mkdtempSync(path.join(tmpdir(), "sf-pipe-run-"));
      const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true }).trim();
      git(["init", "-b", "main"]);
      git(["config", "user.name", "Factory Test"]);
      git(["config", "user.email", "factory@example.com"]);
      git(["config", "core.autocrlf", "false"]);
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
          git: { defaultBranch: "main", branchPattern: "feat/<slug>" },
          checks: { test: "node -e \"process.exit(0)\"", lint: "node -e \"process.exit(0)\"" },
          maxConcurrency: 2,
          maxReworkPasses: 2,
        }),
        "utf8"
      );
      writeFileSync(path.join(dir, "docs", "constitution.md"), "# Constitution\nUse ESM.\n", "utf8");
      writeFileSync(path.join(dir, "index.mjs"), "export const ok = true;\n", "utf8");
      git(["add", "."]);
      git(["commit", "-m", "chore: init"]);
      return dir;
    }

    it("pauses at single approval gate after publishing Spec & tickets unless approved or --auto is set, and writes zero repo clutter", async () => {
      const dir = setupPipelineRepo();
      const tempBase = mkdtempSync(path.join(tmpdir(), "sf-pipe-wt-"));
      let nextIssue = 200;
      const ghIssues = new Map();
      const subIssueLinks = [];
      let executeInvoked = 0;

      const mockExec = async (cmd, args, opts) => {
        if (cmd === "gh") {
          if (args[0] === "auth" && args[1] === "status") {
            return { exitCode: 0, stdout: "Logged in", stderr: "" };
          }
          const endpoint = args[1] || "";
          if (args[0] === "api" && endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
            const body = JSON.parse(opts.input);
            const num = nextIssue++;
            const rec = {
              id: 8000 + num,
              number: num,
              title: body.title,
              body: body.body,
              state: "open",
              labels: (body.labels || []).map((name) => ({ name })),
              html_url: `https://github.com/Gefolgwar/software-factory/issues/${num}`,
            };
            ghIssues.set(num, rec);
            return { exitCode: 0, stdout: JSON.stringify(rec), stderr: "" };
          }
          const subMatch = endpoint.match(/issues\/(\d+)\/sub_issues$/);
          if (args[0] === "api" && subMatch && args.includes("POST")) {
            subIssueLinks.push(Number(subMatch[1]));
            return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
          }
          const getMatch = endpoint.match(/issues\/(\d+)$/);
          if (args[0] === "api" && getMatch && !args.includes("POST") && !args.includes("PATCH")) {
            return { exitCode: 0, stdout: JSON.stringify(ghIssues.get(Number(getMatch[1]))), stderr: "" };
          }
          throw new Error(`Unexpected gh call: ${args.join(" ")}`);
        }
        if (cmd === "herdr") {
          if (args[0] === "pane" && args[1] === "split") {
            return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p9" } } }), stderr: "" };
          }
          if (args[0] === "agent" && args[1] === "start") {
            return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: args[args.indexOf("--pane") + 1] } } }), stderr: "" };
          }
          if (args[0] === "agent" && args[1] === "prompt") {
            return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
          }
          if (args[0] === "agent" && args[1] === "list") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:p9", agent: "claude", agent_status: "idle" }] } }),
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
          if (args[0] === "agent" && args[1] === "read") {
            return { exitCode: 0, stdout: "FRONTIER_EMPTY\nSummary: Ready.", stderr: "" };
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
            text: async () => JSON.stringify({
              _embedded: {
                elements: [
                  { id: 1, name: "Task" },
                  { id: 4, name: "Feature" },
                ],
              },
            }),
          };
        }
        if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
          return { ok: true, status: 201, text: async () => JSON.stringify({ id: 300 }) };
        }
        if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
          return { ok: true, status: 201, text: async () => JSON.stringify({ id: 901 }) };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      const plan = {
        spec: {
          title: "Spec: Audit trail",
          problem: "Need audit events.",
          solution: "Emit structured JSON audit records.",
          userStories: ["US-1: View audit events"],
          testingDecisions: "Verify JSON records via node:test.",
        },
        tickets: [
          {
            id: "T1",
            title: "1. Audit record formatter",
            storyRefs: ["US-1"],
            acceptanceCriteria: ["Formats JSON record"],
            blockedBy: [],
          },
        ],
      };

      try {
        const paused = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "Implement audit logging",
          plan,
          tempBase,
          pollIntervalMs: 1,
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
          runExecutor: async () => {
            executeInvoked += 1;
            return { ok: true, completed: [], failed: [] };
          },
        });

        assert.equal(paused.ok, true);
        assert.equal(paused.status, "awaiting_approval");
        assert.equal(paused.approvalPrompt, "Approve spec & tickets to start implementation?");
        assert.equal(paused.specIssue.number, 200);
        assert.equal(executeInvoked, 0);

        const stageOrder = [];
        const autoRes = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--auto Implement audit logging",
          plan,
          tempBase,
          pollIntervalMs: 1,
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
          runExecutor: async (opts) => {
            executeInvoked += 1;
            stageOrder.push("execute");
            return {
              ok: true,
              parentIssueNumber: opts.parentIssueNumber,
              targetBranch: "feat/audit-trail",
              completed: [{ issueNumber: 203 }],
              failed: [],
            };
          },
          runQuality: async (opts) => {
            stageOrder.push(`quality:${opts.startStage || "review"}`);
            assert.equal(opts.targetBranch, "feat/audit-trail");
            assert.equal(opts.opParentKey, "OP#300");
            return { ok: true, escalated: false, totalPasses: 0, stages: [] };
          },
          runFinalizer: async (opts) => {
            stageOrder.push(`finalize:${opts.mode}`);
            assert.equal(opts.targetBranch, "feat/audit-trail");
            assert.equal(opts.opParentKey, "OP#300");
            return { ok: true, mode: opts.mode, pr: { number: 88, url: "https://github.com/o/r/pull/88" } };
          },
        });

        assert.equal(autoRes.ok, true);
        assert.equal(autoRes.status, "completed");
        assert.equal(executeInvoked, 1);
        assert.deepEqual(stageOrder, ["execute", "quality:review", "finalize:feat"]);
        assert.equal(autoRes.finalization.pr.number, 88);
        assert.deepEqual(readdirSync(dir).sort(), [".claude", ".git", "docs", "index.mjs"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(tempBase, { recursive: true, force: true });
      }
    });

    it("starts a single Griller session and returns grilling_started when no plan is supplied", async () => {
      const dir = setupPipelineRepo();
      const tempBase = mkdtempSync(path.join(tmpdir(), "sf-pipe-grill-"));
      const prompts = [];
      const closed = [];

      const mockExec = async (cmd, args) => {
        if (cmd === "gh" && args[0] === "auth" && args[1] === "status") {
          return { exitCode: 0, stdout: "Logged in", stderr: "" };
        }
        if (cmd === "git" && args[0] === "status") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (cmd === "herdr") {
          if (args[0] === "pane" && args[1] === "split") {
            return { exitCode: 0, stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p21" } } }), stderr: "" };
          }
          if (args[0] === "agent" && args[1] === "start") {
            return { exitCode: 0, stdout: JSON.stringify({ result: { agent: { pane_id: "w1:p21" } } }), stderr: "" };
          }
          if (args[0] === "agent" && args[1] === "prompt") {
            prompts.push(args[3] || "");
            return { exitCode: 0, stdout: JSON.stringify({ result: { status: "idle" } }), stderr: "" };
          }
          if (args[0] === "agent" && args[1] === "list") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({ result: { agents: [{ pane_id: "w1:p21", agent: "claude", agent_status: "idle" }] } }),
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
          if (args[0] === "agent" && args[1] === "read") {
            return { exitCode: 0, stdout: "❓ **Q1** - **Auth**: Which provider?\n\n➡️ OAuth2", stderr: "" };
          }
          if (args[0] === "pane" && args[1] === "close") {
            closed.push(args[2]);
            return { exitCode: 0, stdout: JSON.stringify({ result: { closed: true } }), stderr: "" };
          }
        }
        throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
      };

      const mockFetch = async (url) => {
        if (url.includes("/api/v3/projects?filters=")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      try {
        const res = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "Implement OAuth2 login flow and session middleware",
          tempBase,
          pollIntervalMs: 1,
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
        });

        assert.equal(res.ok, true);
        assert.equal(res.status, "grilling_started");
        assert.equal(res.mode, "feat");
        assert.equal(res.grilling.paneId, "w1:p21");
        assert.equal(res.grilling.status, "questioning");
        assert.match(res.grilling.questions, /Which provider/);
        assert.equal(prompts.length, 1, "only the initial Griller prompt should be sent");
        assert.doesNotMatch(prompts[0], /Codebase Expert/);
        assert.equal(closed.length, 0, "grilling pane must stay open for orchestrator answers");
        assert.deepEqual(readdirSync(dir).sort(), [".claude", ".git", "docs", "index.mjs"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(tempBase, { recursive: true, force: true });
      }
    });

    it("resumes via --resume #<spec-issue> at the open frontier without creating duplicate Spec or ticket issues", async () => {
      const dir = setupPipelineRepo();
      const createdPosts = [];
      let executorInput = null;
      const resumeOrder = [];

      const mockExec = async (cmd, args) => {
        if (cmd === "gh") {
          if (args[0] === "auth" && args[1] === "status") {
            return { exitCode: 0, stdout: "Logged in", stderr: "" };
          }
          if (args.includes("POST")) {
            createdPosts.push(args);
            throw new Error("Should not create duplicate issues during --resume");
          }
          const endpoint = args[1] || "";
          if (endpoint === "repos/Gefolgwar/software-factory/issues/77") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                id: 7700,
                number: 77,
                title: "Spec: Resume Demo",
                state: "open",
                html_url: "https://github.com/o/r/issues/77",
                labels: [{ name: "spec" }],
                body: "Mode: `feat`\nOpenProject: OP#77",
              }),
              stderr: "",
            };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/77/sub_issues?per_page=100") {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                { id: 7701, number: 78, title: "1. Done", state: "closed", html_url: "https://github.com/o/r/issues/78", labels: [{ name: "ready-for-agent" }] },
                { id: 7702, number: 79, title: "2. Pending", state: "open", html_url: "https://github.com/o/r/issues/79", labels: [{ name: "ready-for-agent" }] },
              ]),
              stderr: "",
            };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/79/dependencies/blocked_by?per_page=100") {
            return { exitCode: 0, stdout: JSON.stringify([{ number: 78, state: "closed" }]), stderr: "" };
          }
        }
        if (cmd === "git" && args[0] === "status") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
      };

      const mockFetch = async (url) => {
        if (url.includes("/api/v3/projects?filters=")) {
          return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }) };
        }
        if (url.endsWith("/api/v3/work_packages/77")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              id: 77,
              subject: "Spec: Resume Demo",
              lockVersion: 1,
              _links: { status: { title: "In progress" }, type: { title: "Feature" }, children: [] },
            }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      try {
        const res = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--resume #77 --auto",
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
          runExecutor: async (opts) => {
            executorInput = opts;
            resumeOrder.push("execute");
            return { ok: true, targetBranch: "feat/spec-77", completed: [{ issueNumber: 79 }], failed: [] };
          },
          runQuality: async (opts) => {
            resumeOrder.push(`quality:${opts.startStage}`);
            return { ok: true, escalated: false, totalPasses: 0, stages: [] };
          },
          runFinalizer: async (opts) => {
            resumeOrder.push(`finalize:${opts.mode}`);
            return { ok: true, mode: opts.mode, pr: { number: 77 } };
          },
        });

        assert.equal(res.ok, true);
        assert.equal(res.resumed, true);
        assert.equal(res.status, "completed");
        assert.equal(createdPosts.length, 0);
        assert.equal(executorInput.parentIssueNumber, 77);
        assert.equal(executorInput.mode, "feat");
        assert.deepEqual(resumeOrder, ["execute", "quality:review", "finalize:feat"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("resumes via --resume #<spec-issue> directly into quality_fix (resolving open tagged findings then continuing quality -> finalize) and quality_or_finalize", async () => {
      const dir = setupPipelineRepo();
      const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true }).trim();
      git(["checkout", "-b", "feat/spec-88"]);

      const resolvedFindings = [];
      const qualityStarts = [];
      let finalized = false;
      let openFinding = true;

      const mockExec = async (cmd, args) => {
        if (cmd === "gh") {
          if (args[0] === "auth" && args[1] === "status") {
            return { exitCode: 0, stdout: "Logged in", stderr: "" };
          }
          const endpoint = args[1] || "";
          if (endpoint === "repos/Gefolgwar/software-factory/issues/88") {
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                id: 8800,
                number: 88,
                title: "Spec: Quality Resume",
                state: "open",
                html_url: "https://github.com/o/r/issues/88",
                labels: [{ name: "spec" }, { name: "approved" }],
                body: "Mode: `feat`\nOpenProject: OP#88",
              }),
              stderr: "",
            };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/88/sub_issues?per_page=100") {
            return {
              exitCode: 0,
              stdout: JSON.stringify([
                { id: 8801, number: 89, title: "1. Slice", state: "closed", html_url: "https://github.com/o/r/issues/89", labels: [{ name: "ready-for-agent" }] },
                {
                  id: 8802,
                  number: 90,
                  title: "Arch deepening",
                  state: openFinding ? "open" : "closed",
                  html_url: "https://github.com/o/r/issues/90",
                  labels: [{ name: "factory:architecture" }, { name: "ready-for-agent" }],
                  body: "OpenProject: OP#90\nFile: index.mjs\nFix shallow seam",
                },
              ]),
              stderr: "",
            };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/90/dependencies/blocked_by?per_page=100") {
            return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
          }
        }
        if (cmd === "git" && args[0] === "status") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
      };

      const mockFetch = async (url) => {
        if (url.includes("/api/v3/projects?filters=")) {
          return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }) };
        }
        if (url.endsWith("/api/v3/work_packages/88")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              id: 88,
              subject: "Spec: Quality Resume",
              lockVersion: 1,
              _links: { status: { title: "In progress" }, type: { title: "Feature" }, children: [] },
            }),
          };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      try {
        const resFix = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--resume #88",
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
          runFindings: async (opts) => {
            resolvedFindings.push({ stage: opts.stage, issueNumber: opts.findings[0].issueNumber, targetBranch: opts.targetBranch });
            openFinding = false;
            return { ok: true, escalated: false, resolved: [{ issueNumber: 90 }], escalatedFindings: [] };
          },
          runQuality: async (opts) => {
            qualityStarts.push(opts.startStage);
            return { ok: true, escalated: false, totalPasses: 0, stages: [] };
          },
          runFinalizer: async (opts) => {
            finalized = true;
            return { ok: true, mode: opts.mode, pr: { number: 123 } };
          },
        });

        assert.equal(resFix.ok, true);
        assert.equal(resFix.resumed, true);
        assert.equal(resFix.status, "completed");
        assert.deepEqual(resolvedFindings, [{ stage: "architecture", issueNumber: 90, targetBranch: "feat/spec-88" }]);
        assert.deepEqual(qualityStarts, ["architecture"]);
        assert.equal(finalized, true);

        // Now all sub-issues are closed -> quality_or_finalize runs quality from review then finalizes
        finalized = false;
        const resQuality = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--resume #88",
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
          runQuality: async (opts) => {
            qualityStarts.push(opts.startStage);
            return { ok: true, escalated: false, totalPasses: 0, stages: [] };
          },
          runFinalizer: async (opts) => {
            finalized = true;
            return { ok: true, mode: opts.mode, pr: { number: 124 } };
          },
        });

        assert.equal(resQuality.ok, true);
        assert.equal(resQuality.status, "completed");
        assert.deepEqual(qualityStarts, ["architecture", "review"]);
        assert.equal(finalized, true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("handles --resume at decompose_tickets, preserves slug, adds approved label on --resume approval, and threads totalPasses into runQualityLoop and real evidence into runFinalize", async () => {
      const dir = setupPipelineRepo();
      const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true }).trim();
      git(["checkout", "-b", "feat/custom-feature"]);

      const addedLabels = [];
      const createdSubIssues = [];
      let nextNum = 600;
      const spec600 = {
        id: 6000,
        number: 600,
        title: "Spec: Custom Feature",
        state: "open",
        html_url: "https://github.com/o/r/issues/600",
        labels: [{ name: "spec" }],
        body: "Mode: `feat`\nOpenProject: OP#600\n\n## Problem Statement\nNeed feature.\n\n## Solution\nBuild feature.\n\n## User Stories\n1. US-1: Use feature\n\n## Testing Decisions\nTest via node:test.",
      };

      const mockExec = async (cmd, args, opts) => {
        if (cmd === "gh") {
          if (args[0] === "auth" && args[1] === "status") {
            return { exitCode: 0, stdout: "Logged in", stderr: "" };
          }
          const endpoint = args[1] || "";
          if (endpoint === "repos/Gefolgwar/software-factory/issues/600") {
            return { exitCode: 0, stdout: JSON.stringify(spec600), stderr: "" };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/600/sub_issues?per_page=100") {
            return { exitCode: 0, stdout: JSON.stringify(createdSubIssues), stderr: "" };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
            const body = JSON.parse(opts.input);
            const num = ++nextNum;
            const rec = { id: 6000 + num, number: num, title: body.title, body: body.body, state: "open", labels: (body.labels || []).map((name) => ({ name })), html_url: `https://github.com/o/r/issues/${num}` };
            createdSubIssues.push(rec);
            return { exitCode: 0, stdout: JSON.stringify(rec), stderr: "" };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/600/sub_issues" && args.includes("POST")) {
            return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
          }
          if (/dependencies\/blocked_by/.test(endpoint)) {
            return { exitCode: 0, stdout: JSON.stringify([]), stderr: "" };
          }
          if (endpoint === "repos/Gefolgwar/software-factory/issues/600/labels" && args.includes("POST")) {
            const body = JSON.parse(opts.input);
            addedLabels.push(...body.labels);
            return { exitCode: 0, stdout: JSON.stringify(body.labels.map((name) => ({ name }))), stderr: "" };
          }
          if (/issues\/\d+$/.test(endpoint)) {
            return { exitCode: 0, stdout: JSON.stringify(createdSubIssues.find((i) => i.number === Number(endpoint.match(/issues\/(\d+)$/)[1]))), stderr: "" };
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
        if (url.endsWith("/api/v3/work_packages/600")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              id: 600,
              subject: "Spec",
              lockVersion: 1,
              _links: { status: { title: "New" }, type: { title: "Feature" }, children: [] },
            }),
          };
        }
        if (url.endsWith("/api/v3/work_packages") && init.method === "POST") {
          return { ok: true, status: 201, text: async () => JSON.stringify({ id: 601 }) };
        }
        if (/\/api\/v3\/work_packages\/\d+\/activities$/.test(url) && init.method === "POST") {
          return { ok: true, status: 201, text: async () => JSON.stringify({ id: 901 }) };
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      try {
        let capturedExecOpts = null;
        let capturedQualOpts = null;
        let capturedFinOpts = null;

        // 1a. Resume when Spec #600 has 0 sub-issues and no plan was supplied -> needs_plan
        const needsPlan = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--resume #600",
          env: {
            ...process.env,
            HERDR_ENV: "1",
            OPENPROJECT_BASE_URL: "https://openproject.example.com",
            OPENPROJECT_API_TOKEN: "secret",
          },
          exec: mockExec,
          fetch: mockFetch,
        });
        assert.equal(needsPlan.ok, true);
        assert.equal(needsPlan.status, "needs_plan");
        assert.equal(createdSubIssues.length, 0);

        // 1b. Resume when Spec #600 has 0 sub-issues -> decompose_tickets, pauses at approval
        const decomposedPaused = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--resume #600",
          plan: {
            spec: {
              title: "Spec: Custom Feature",
              problem: "Need feature.",
              solution: "Build feature.",
              userStories: ["US-1: Use feature"],
              testingDecisions: "Test via node:test.",
            },
            tickets: [
              { id: "T1", title: "1. Slice", storyRefs: ["US-1"], acceptanceCriteria: ["Passes node:test"], blockedBy: [] },
            ],
          },
          env: { ...process.env, HERDR_ENV: "1", OPENPROJECT_BASE_URL: "https://openproject.example.com", OPENPROJECT_API_TOKEN: "secret" },
          exec: mockExec,
          fetch: mockFetch,
        });
        assert.equal(decomposedPaused.ok, true);
        assert.equal(decomposedPaused.status, "awaiting_approval");
        assert.equal(createdSubIssues.length, 1);

        // 2. Resume at awaiting_approval with approved: true -> adds 'approved' label, preserves slug 'custom-feature', passes initialTotalPasses & real evidence
        const completed = await runFactoryPipeline({
          cwd: dir,
          repo: "Gefolgwar/software-factory",
          args: "--resume #600",
          approved: true,
          env: { ...process.env, HERDR_ENV: "1", OPENPROJECT_BASE_URL: "https://openproject.example.com", OPENPROJECT_API_TOKEN: "secret" },
          exec: mockExec,
          fetch: mockFetch,
          runExecutor: async (opts) => {
            capturedExecOpts = opts;
            return {
              ok: true,
              targetBranch: "feat/custom-feature",
              completed: [{ issueNumber: 601, commitSha: "deadbee", verification: "`node --test` (exit 0)" }],
              failed: [],
            };
          },
          runQuality: async (opts) => {
            capturedQualOpts = opts;
            return {
              ok: true,
              escalated: false,
              totalPasses: 1,
              stages: [{ stage: "review", passes: 1, resolved: [{ issueNumber: 602, commitSha: "cafebabe" }], summary: "Clean" }],
            };
          },
          runFinalizer: async (opts) => {
            capturedFinOpts = opts;
            return { ok: true, mode: opts.mode, pr: { number: 99 } };
          },
        });

        assert.equal(completed.ok, true);
        assert.ok(addedLabels.includes("approved"), "expected approved label applied on --resume approval");
        assert.equal(capturedExecOpts.slug, "custom-feature");
        assert.equal(capturedQualOpts.initialTotalPasses, 0);
        assert.match(capturedFinOpts.beforeEvidence, /Spec #600|Custom Feature/);
        assert.match(capturedFinOpts.afterEvidence, /deadbee|node --test|review/);
        assert.equal(capturedFinOpts.mergeDanger.door, "two-way");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
