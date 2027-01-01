import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRunJournal } from "../src/journal.mjs";
import {
  buildLiveState,
  detectFactorySkillInOpenCodeParts,
  detectFactorySkillInSessionJsonl,
  detectModelFromText,
  detectProviderPause,
  nestWorkPackages,
  PIPELINE_STAGES,
  renderDashboardHtml,
  resolveSpecPipeline,
  startLiveServer,
} from "../src/live.mjs";

function createHerdrExec({ modelText = "Using claude-sonnet-4 for this task" } = {}) {
  return async (cmd, args) => {
    if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
    if (args[0] === "api" && args[1] === "snapshot") {
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          result: {
            snapshot: {
              agents: [
                {
                  pane_id: "wX:p1",
                  tab_id: "wX:t1",
                  agent: "opencode",
                  agent_status: "working",
                  workspace_id: "wX",
                  cwd: "D:\\demo",
                  terminal_title_stripped: "Working on ticket",
                  focused: true,
                },
              ],
              tabs: [{ tab_id: "wX:t1", workspace_id: "wX", label: "1o" }],
              workspaces: [{ workspace_id: "wX", label: "demo" }],
            },
          },
        }),
      };
    }
    if (args[0] === "agent" && args[1] === "read") {
      return { exitCode: 0, stderr: "", stdout: modelText };
    }
    throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
  };
}

function createPaneExec({ status = "working", readText } = {}) {
  return async (cmd, args) => {
    if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
    if (args[0] === "api" && args[1] === "snapshot") {
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          result: {
            snapshot: {
              agents: [
                {
                  pane_id: "wX:p1",
                  agent: "opencode",
                  agent_status: status,
                  workspace_id: "wX",
                  cwd: "D:\\demo",
                  terminal_title_stripped: "Pane",
                  focused: false,
                },
              ],
              workspaces: [{ workspace_id: "wX", label: "demo" }],
            },
          },
        }),
      };
    }
    if (args[0] === "agent" && args[1] === "read") {
      return readText(args[args.indexOf("--source") + 1]);
    }
    throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
  };
}

function createOpenProjectFetch() {
  const base = "http://op.local";
  const routes = new Map([
    [
      `${base}/api/v3/projects?pageSize=100`,
      { _embedded: { elements: [{ id: 3, identifier: "demo", name: "Demo Project" }] } },
    ],
    [
      `${base}/api/v3/projects/3/work_packages?pageSize=100`,
      {
        _embedded: {
          elements: [
            {
              id: 41,
              subject: "Build the live panel",
              updatedAt: "2026-01-01T00:00:00Z",
              _links: {
                status: { title: "In progress" },
                type: { title: "Task" },
                parent: { href: `${base}/work_packages/40` },
              },
            },
          ],
        },
      },
    ],
  ]);
  return async (url) => {
    const data = routes.get(String(url));
    if (!data) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => data };
  };
}

async function seedJournal(dir) {
  const journal = createRunJournal({
    runId: "sf-live-test",
    base: { project: "demo", mode: "feat" },
    dir,
    now: () => new Date("2026-01-01T00:00:00.000Z"),
  });
  await journal.emit({
    stage: "execute",
    state: "running",
    spec: { number: 40, title: "Live UI", url: "http://gh/spec/40" },
    task: { issueNumber: 41, title: "Build the live panel", url: "http://gh/41", opKey: "OP#41" },
    agent: { paneId: "wX:p1", harness: "opencode", model: null },
    detail: "Agent is implementing the ticket",
  });
  return journal;
}

function activeOrchestratorAgent(paneId = "wSF:p1") {
  return {
    pane_id: paneId,
    agent: "opencode",
    agent_status: "idle",
    workspace_id: "wSF",
    cwd: "D:\\software-factory",
    terminal_title_stripped: "Senior",
    focused: false,
  };
}

async function seedActiveOrchestratorRun(
  dir,
  { runId = "sf-active-orch", paneId = "wSF:p1", workspaceId = "wSF" } = {}
) {
  const journal = createRunJournal({
    runId,
    base: { project: "software-factory", mode: "feat", orchestrator: { paneId, workspaceId } },
    dir,
    now: () => new Date("2026-01-01T00:02:00.000Z"),
  });
  await journal.emit({
    stage: "awaiting_approval",
    state: "waiting_human",
    detail: "Approve spec & tickets to start implementation?",
  });
}

describe("live state aggregation", () => {
  it("detects known model names from pane buffer text", () => {
    assert.equal(detectModelFromText("model: claude-sonnet-4-20250514\n"), "claude-sonnet-4-20250514");
    assert.equal(detectModelFromText("running gpt-4o-mini now"), "gpt-4o-mini");
    assert.equal(detectModelFromText("no model mentioned"), null);
  });

  it("prefers the harness status line and ignores conversation mentions", () => {
    assert.equal(
      detectModelFromText("  Build · deepseek-v4.1-flash OmniRoute\n  ⬝⬝ esc interrupt"),
      "deepseek-v4.1-flash"
    );
    assert.equal(
      detectModelFromText("  Build · deepseek-v4.1-flash · 46m 44s · 174.3 tok/s"),
      "deepseek-v4.1-flash"
    );
    assert.equal(
      detectModelFromText("  Build · <model> ... in docs\n  Build · deepseek-v4.1-flash OmniRoute\n"),
      "deepseek-v4.1-flash"
    );
    assert.equal(
      detectModelFromText("▝▜██████▀  aistudio/gemini-4-hydrogen · API Usage Billing", "claude"),
      "aistudio/gemini-4-hydrogen"
    );
    assert.equal(
      detectModelFromText("▝▜██████▀  local-llm/qwen4-35b-a3b-compact · Claude Max", "claude"),
      "local-llm/qwen4-35b-a3b-compact"
    );
    assert.equal(detectModelFromText("we discussed deepseek-v4.1-flash earlier", "claude"), null);
  });

  it("falls back to Claude session files when the banner scrolled out of the pane buffer", async () => {
    const homeDir = mkdtempSync(path.join(tmpdir(), "sf-claude-home-"));
    const stateDir = mkdtempSync(path.join(tmpdir(), "sf-live-claude-"));
    try {
      const repoDir = path.join(homeDir, "repo");
      const profileDir = path.join(homeDir, ".claude-fourth");
      const sessionsDir = path.join(profileDir, "sessions");
      const projectSlug = repoDir.replace(/[^a-zA-Z0-9-]/g, "-");
      const projectDir = path.join(profileDir, "projects", projectSlug);
      mkdirSync(sessionsDir, { recursive: true });
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(
        path.join(sessionsDir, `${process.pid}.json`),
        JSON.stringify({
          pid: process.pid,
          sessionId: "sess-123",
          cwd: repoDir,
          name: "VPN IP keys",
          updatedAt: Date.now(),
        })
      );
      writeFileSync(
        path.join(projectDir, "sess-123.jsonl"),
        `${JSON.stringify({ type: "assistant", requestedModel: "aistudio/gemini-4-hydrogen" })}\n` +
          `${JSON.stringify({ type: "user", message: { content: "<command-name>/factory</command-name>" } })}\n`
      );

      const state = await buildLiveState({
        env: { USERPROFILE: homeDir, HOME: homeDir },
        stateDir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      {
                        pane_id: "wT:p2",
                        agent: "claude",
                        agent_status: "idle",
                        workspace_id: "wT",
                        cwd: repoDir,
                        terminal_title_stripped: "VPN IP keys",
                        focused: false,
                      },
                    ],
                    workspaces: [{ workspace_id: "wT", label: "software-factory" }],
                  },
                },
              }),
            };
          }
          if (args[0] === "agent" && args[1] === "read") {
            return { exitCode: 0, stderr: "", stdout: "Conversation without status banner\n" };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: true,
      });

      assert.equal(state.agents[0].model, "aistudio/gemini-4-hydrogen");
      assert.equal(state.agents[0].modelSource, "session");
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("parses wrapped provider retry notices from pane buffers", () => {
    const pause = detectProviderPause(
      [
        '  "Retrying in 824s · attempt 2 · All credentials for model deepseek-v4.1-flash are',
        '  cooling down"',
        "",
        "  Thought for 23s",
      ].join("\n")
    );
    assert.deepEqual(pause, {
      retryInSeconds: 824,
      attempt: 2,
      model: "deepseek-v4.1-flash",
      detail:
        "Retrying in 824s · attempt 2 · All credentials for model deepseek-v4.1-flash are cooling down",
    });
    assert.equal(detectProviderPause("all good"), null);
  });

  it("combines journal runs, Herdr agents, and all OpenProject projects into one state", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-"));
    try {
      await seedJournal(dir);
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: "http://op.local", OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: createHerdrExec(),
        fetch: createOpenProjectFetch(),
        detectModels: true,
        now: () => new Date("2026-01-01T00:01:00.000Z"),
      });

      assert.equal(state.ok, true);
      assert.deepEqual(state.warnings, []);
      assert.equal(state.runs.length, 1);
      const run = state.runs[0];
      assert.equal(run.runId, "sf-live-test");
      assert.equal(run.project, "demo");
      assert.equal(run.stage, "execute");
      assert.equal(run.state, "running");
      assert.equal(run.tasks.length, 1);
      assert.equal(run.tasks[0].opKey, "OP#41");
      assert.equal(run.tasks[0].agent.paneId, "wX:p1");
      assert.equal(run.tasks[0].agent.tabLabel, "1o");

      assert.equal(state.agents.length, 1);
      assert.equal(state.agents[0].paneId, "wX:p1");
      assert.equal(state.agents[0].tabId, "wX:t1");
      assert.equal(state.agents[0].tabLabel, "1o");
      assert.equal(state.agents[0].workspaceLabel, "demo");
      assert.equal(state.agents[0].model, "claude-sonnet-4");
      assert.equal(state.agents[0].modelSource, "buffer");
      assert.equal(state.agents[0].assignment.active, true);
      assert.equal(state.agents[0].assignment.task.key, "OP#41");

      assert.equal(state.projects.length, 1);
      assert.equal(state.projects[0].identifier, "demo");
      assert.equal(state.projects[0].workPackages.length, 1);
      const wp = state.projects[0].workPackages[0];
      assert.equal(wp.key, "OP#41");
      assert.equal(wp.parentKey, "OP#40");
      assert.equal(wp.live.runId, "sf-live-test");
      assert.equal(wp.live.stage, "execute");
      assert.equal(wp.live.state, "running");
      assert.equal(wp.live.agent.paneId, "wX:p1");
      assert.equal(wp.live.agent.tabLabel, "1o");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows working Herdr agents as running and humanizes structured timeout details", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-reconcile-"));
    try {
      const journal = createRunJournal({
        runId: "sf-live-reconcile",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "execute",
        state: "running",
        spec: { number: 40, title: "Live UI", url: "http://gh/spec/40" },
      });
      await journal.emit({
        stage: "execute",
        task: { issueNumber: 41, title: "Build the live panel", url: "http://gh/41", opKey: "OP#41" },
        state: "waiting_human",
        agent: { paneId: "wX:p1", harness: "opencode", model: null },
        detail:
          '{"error":{"code":"timeout","message":"timed out waiting for agent status"},"id":"cli:agent:prompt"}',
      });
      await journal.emit({
        stage: "execute",
        state: "failed",
        detail: "1 ticket(s) failed and need a human",
      });

      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: "http://op.local", OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: createHerdrExec(),
        fetch: createOpenProjectFetch(),
        detectModels: false,
      });

      const run = state.runs[0];
      assert.equal(run.state, "running");
      assert.equal(run.tasks[0].state, "running");
      assert.equal(run.tasks[0].detail, "Agent is still working; timed out waiting for agent status");
      assert.doesNotMatch(run.tasks[0].detail, /\{"error"/);
      assert.equal(state.agents[0].status, "working");
      assert.equal(state.agents[0].assignment.state, "running");
      assert.equal(state.agents[0].assignment.active, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps technical errors and rework escalations to failed, keeping waiting_human only for orchestrator questions", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-waiting-human-"));
    try {
      const failJournal = createRunJournal({
        runId: "sf-tech-fail",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await failJournal.emit({
        stage: "architecture",
        state: "waiting_human",
        task: { issueNumber: 464, title: "Fixer check", url: "http://gh/464", opKey: "OP#50" },
        detail: "Verification failed (npm test): exit 1",
      });
      await failJournal.emit({
        stage: "architecture",
        state: "waiting_human",
        detail: "Rework cap exceeded at architecture; escalated to ready-for-human",
      });

      const questionJournal = createRunJournal({
        runId: "sf-question",
        base: { project: "demo", mode: "feat", orchestrator: { paneId: "wX:p1", workspaceId: "wX" } },
        dir,
        now: () => new Date("2026-01-01T00:01:00.000Z"),
      });
      await questionJournal.emit({
        stage: "awaiting_approval",
        state: "waiting_human",
        spec: { number: 12, title: "Spec #12", url: "http://gh/12" },
        detail: "Approve spec & tickets to start implementation?",
      });

      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: createPaneExec({ status: "idle", readText: () => ({ exitCode: 0, stdout: "", stderr: "" }) }),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: false,
      });

      const techFail = state.runs.find((r) => r.runId === "sf-tech-fail");
      assert.equal(techFail.state, "failed");
      assert.equal(techFail.tasks[0].state, "failed");

      const question = state.runs.find((r) => r.runId === "sf-question");
      assert.equal(question.state, "waiting_human");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads panes from the visible screen without triggering alternate-screen scrollback", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-visible-"));
    const sources = [];
    try {
      await seedActiveOrchestratorRun(dir, { paneId: "wX:p1", workspaceId: "wX" });
      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: createPaneExec({
          status: "idle",
          readText: (source) => {
            sources.push(source);
            assert.equal(source, "visible");
            return { exitCode: 0, stderr: "", stdout: "  Build · deepseek-v4.1-flash OmniRoute\n" };
          },
        }),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: true,
        now: () => new Date("2026-01-01T00:01:00.000Z"),
      });

      assert.deepEqual(sources, ["visible"]);
      assert.equal(state.agents[0].assignment, null);
      assert.equal(state.agents[0].model, "deepseek-v4.1-flash");
      assert.equal(state.agents[0].modelSource, "buffer");
      assert.equal(state.agents[0].providerPause, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("surfaces provider cooldowns as retrying instead of working", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-retry-"));
    try {
      const journal = createRunJournal({
        runId: "sf-live-retry",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "execute",
        state: "running",
        spec: { number: 40, title: "Live UI", url: "http://gh/spec/40" },
      });
      await journal.emit({
        stage: "execute",
        task: { issueNumber: 41, title: "Build the live panel", url: "http://gh/41", opKey: "OP#41" },
        state: "running",
        agent: { paneId: "wX:p1", harness: "opencode", model: null },
        detail: "Agent is implementing the ticket",
      });

      const detail =
        "Retrying in 895s · attempt 3 · All credentials for model deepseek-v4.1-flash are cooling down";
      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: createPaneExec({
          readText: () => ({
            exitCode: 0,
            stderr: "",
            stdout:
              "  Build · deepseek-v4.1-flash OmniRoute\n" +
              "  Retrying in 895s · attempt 3 · All credentials for model deepseek-v4.1-flash are\n" +
              "  cooling down\n",
          }),
        }),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: true,
        now: () => new Date("2026-01-01T00:01:00.000Z"),
      });

      const agent = state.agents[0];
      assert.equal(agent.model, "deepseek-v4.1-flash");
      assert.equal(agent.providerPause.detail, detail);
      assert.equal(agent.assignment.state, "retrying");
      assert.equal(agent.assignment.active, false);
      assert.equal(agent.assignment.detail, detail);

      const run = state.runs[0];
      assert.equal(run.tasks[0].state, "retrying");
      assert.equal(run.tasks[0].detail, detail);
      assert.equal(run.tasks[0].agent.providerPause.detail, detail);
      assert.equal(run.detail, detail);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks tasks closed in OpenProject as done and ignores stale pane status from newer runs", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-closed-op-"));
    try {
      const oldJournal = createRunJournal({
        runId: "sf-old-run",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await oldJournal.emit({
        stage: "execute",
        state: "running",
        spec: { number: 460, title: "Fix: Restore", url: "http://gh/460" },
        opKey: "OP#46",
      });
      await oldJournal.emit({
        stage: "execute",
        task: { issueNumber: 461, title: "Old ticket", url: "http://gh/461", opKey: "OP#47" },
        state: "waiting_human",
        agent: { paneId: "wX:p1", harness: "opencode", model: null },
        detail: "timed out waiting for agent status",
      });

      const newJournal = createRunJournal({
        runId: "sf-new-run",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:05:00.000Z"),
      });
      await newJournal.emit({
        stage: "architecture",
        task: { issueNumber: 464, title: "Current finding", url: "http://gh/464", opKey: "OP#50" },
        state: "running",
        agent: { paneId: "wX:p1", harness: "opencode", model: null },
        detail: "Fixer agent is working on the finding",
      });

      const base = "http://op.local";
      const wpFilters = encodeURIComponent(JSON.stringify([{ status: { operator: "*", values: [] } }]));
      const wpSort = encodeURIComponent(JSON.stringify([["id", "desc"]]));
      const responses = new Map([
        [
          `${base}/api/v3/projects?pageSize=100`,
          { _embedded: { elements: [{ id: 3, identifier: "demo", name: "Demo Project" }] } },
        ],
        [
          `${base}/api/v3/projects/3/work_packages?pageSize=100&filters=${wpFilters}&sortBy=${wpSort}`,
          {
            _embedded: {
              elements: [
                { id: 46, subject: "Spec", _links: { type: { title: "Feature" }, status: { title: "New" } } },
                {
                  id: 47,
                  subject: "Old ticket",
                  _links: { type: { title: "Task" }, status: { title: "Closed" }, parent: { href: `${base}/work_packages/46` } },
                },
                {
                  id: 50,
                  subject: "Current finding",
                  _links: { type: { title: "Task" }, status: { title: "In progress" }, parent: { href: `${base}/work_packages/46` } },
                },
              ],
            },
          },
        ],
      ]);

      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: createPaneExec({
          status: "working",
          readText: () => ({ exitCode: 0, stderr: "", stdout: "  Build · deepseek-v4.1-flash\n" }),
        }),
        fetch: async (url) => {
          const data = responses.get(String(url));
          if (!data) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => data };
        },
        detectModels: true,
      });

      const oldRun = state.runs.find((r) => r.runId === "sf-old-run");
      assert.equal(oldRun.tasks[0].opKey, "OP#47");
      assert.equal(oldRun.tasks[0].state, "done");
      assert.equal(oldRun.tasks[0].detail, "Closed in OpenProject");
      const op47 = state.projects[0].workPackages[0].children.find((c) => c.key === "OP#47");
      assert.equal(op47.status, "Closed");
      assert.equal(op47.live.state, "done");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clears agent assignments when released and stops showing completed auditor panes as active", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-released-"));
    try {
      const journal = createRunJournal({
        runId: "sf-release-test",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "architecture",
        state: "running",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        detail: "Auditor pane assigned for architecture",
      });
      await journal.emit({
        stage: "architecture",
        state: "running",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        agentReleased: true,
        detail: "9 finding(s) reported; starting findings engine",
      });
      await journal.emit({
        stage: "architecture",
        task: { issueNumber: 466, title: "Fixer verification", url: "http://gh/466", opKey: "OP#52" },
        state: "running",
        agent: { paneId: "wK:p1", harness: "opencode", model: null },
        detail: "Fixer agent is working on the finding",
      });
      await journal.emit({
        stage: "architecture",
        task: { issueNumber: 466, title: "Fixer verification", url: "http://gh/466", opKey: "OP#52" },
        state: "running",
        agent: { paneId: "wK:p1", harness: "opencode", model: null },
        agentReleased: true,
        detail: "Agent finished; running verification checks",
      });
      await seedActiveOrchestratorRun(dir, { paneId: "wK:p1", workspaceId: "wK" });

      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      { pane_id: "wK:p1", agent: "opencode", agent_status: "idle", workspace_id: "wK" },
                      { pane_id: "wK:p4", agent: "opencode", agent_status: "idle", workspace_id: "wK" },
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                  },
                },
              }),
            };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: false,
      });

      assert.equal(state.agents.find((a) => a.paneId === "wK:p1").assignment, null);
      assert.equal(state.agents.find((a) => a.paneId === "wK:p4").assignment, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks stale running runs, tasks, and assignments as stopped when all Herdr panes are idle or cleared", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-stopped-"));
    try {
      const runningJournal = createRunJournal({
        runId: "sf-stopped-run",
        base: { project: "examde", mode: "fix", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await runningJournal.emit({
        stage: "review",
        state: "running",
        spec: { number: 460, title: "Fix: Restore tests", url: "http://gh/460" },
        opKey: "OP#46",
      });
      await runningJournal.emit({
        stage: "review",
        task: { issueNumber: 473, title: "Done finding", url: "http://gh/473", opKey: "OP#58" },
        state: "done",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        detail: "Finding fixed",
      });
      await runningJournal.emit({
        stage: "review",
        task: { issueNumber: 476, title: "Interrupted verification", url: "http://gh/476", opKey: "OP#61" },
        state: "running",
        agent: { paneId: "wK:p3", harness: "opencode", model: null },
        agentReleased: true,
        detail: "Agent finished; running verification checks",
      });
      await runningJournal.emit({
        stage: "review",
        task: { issueNumber: 477, title: "Cleared worker pane", url: "http://gh/477", opKey: "OP#62" },
        state: "running",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        detail: "Fixer agent is working",
      });

      const closedOrchJournal = createRunJournal({
        runId: "sf-closed-orch",
        base: { project: "examde", mode: "feat", orchestrator: { paneId: "wK:p9", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:01:00.000Z"),
      });
      await closedOrchJournal.emit({
        stage: "awaiting_approval",
        state: "waiting_human",
        spec: { number: 461, title: "Closed pane approval", url: "http://gh/461" },
        detail: "Approve spec?",
      });
      await seedActiveOrchestratorRun(dir);

      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      { pane_id: "wK:p1", agent: "opencode", agent_status: "idle", workspace_id: "wK", terminal_title_stripped: "OpenCode" },
                      { pane_id: "wK:p3", agent: "opencode", agent_status: "idle", workspace_id: "wK", terminal_title_stripped: "OpenCode" },
                      { pane_id: "wK:p4", agent: "opencode", agent_status: "idle", workspace_id: "wK", terminal_title_stripped: "OpenCode" },
                      activeOrchestratorAgent(),
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                  },
                },
              }),
            };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: false,
      });

      const stoppedRun = state.runs.find((r) => r.runId === "sf-stopped-run");
      assert.equal(stoppedRun.state, "stopped");
      assert.equal(stoppedRun.tasks.find((t) => t.opKey === "OP#58").state, "done");
      assert.equal(stoppedRun.tasks.find((t) => t.opKey === "OP#61").state, "stopped");
      assert.equal(stoppedRun.tasks.find((t) => t.opKey === "OP#62").state, "stopped");

      const orch = state.agents.find((a) => a.paneId === "wK:p1");
      assert.equal(orch.role, "worker");
      assert.equal(orch.orchestratingRunId, null);

      const worker = state.agents.find((a) => a.paneId === "wK:p4");
      assert.equal(worker.assignment.state, "stopped");
      assert.equal(worker.assignment.active, false);

      const closedOrchRun = state.runs.find((r) => r.runId === "sf-closed-orch");
      assert.equal(closedOrchRun.state, "stopped");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("identifies the orchestrator pane from run.orchestrator and links subagents under it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-orch-"));
    try {
      const specJournal = createRunJournal({
        runId: "sf-spec-run",
        base: { project: "examde", mode: "fix", orchestrator: { paneId: "wK:p5", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await specJournal.emit({
        stage: "review",
        state: "waiting_human",
        spec: { number: 460, title: "Fix: Restore tests", url: "http://gh/460" },
        opKey: "OP#46",
      });

      const archJournal = createRunJournal({
        runId: "sf-arch-run",
        base: { project: "examde", orchestrator: { paneId: "wK:p5", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:05:00.000Z"),
      });
      await archJournal.emit({
        stage: "architecture",
        state: "running",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        detail: "Auditor pane assigned for architecture",
      });
      await archJournal.emit({
        stage: "architecture",
        state: "running",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        agentReleased: true,
        detail: "1 finding reported",
      });
      await archJournal.emit({
        stage: "architecture",
        task: { issueNumber: 467, title: "Collapse workflow", url: "http://gh/467", opKey: "OP#53" },
        state: "running",
        agent: { paneId: "wK:p3", harness: "opencode", model: null },
        detail: "Fixer agent is working on the finding",
      });

      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      { pane_id: "wK:p5", agent: "opencode", agent_status: "idle", workspace_id: "wK", terminal_title_stripped: "OC | Resume #460" },
                      { pane_id: "wK:p4", agent: "opencode", agent_status: "idle", workspace_id: "wK" },
                      { pane_id: "wK:p3", agent: "opencode", agent_status: "working", workspace_id: "wK" },
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                  },
                },
              }),
            };
          }
          if (args[0] === "agent" && args[1] === "read") {
            return { exitCode: 0, stderr: "", stdout: "  Build · deepseek-v4.1-flash\n" };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: true,
      });

      const orch = state.agents.find((a) => a.paneId === "wK:p5");
      assert.equal(orch.role, "orchestrator");
      assert.equal(orch.orchestratingRunId, "sf-arch-run");

      const worker = state.agents.find((a) => a.paneId === "wK:p3");
      assert.equal(worker.assignment.task.issueNumber, 467);
      assert.equal(worker.assignment.runId, "sf-arch-run");

      const archRun = state.runs.find((r) => r.runId === "sf-arch-run");
      assert.equal(archRun.orchestrator.paneId, "wK:p5");
      assert.equal(archRun.spec.number, 460);
      assert.equal(archRun.opKey, "OP#46");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("clears stale task assignments from previous runs on an active orchestrator pane and shows the orchestrated spec in HTML", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-stale-orch-"));
    let server;
    try {
      const oldJournal = createRunJournal({
        runId: "sf-old-arch",
        base: { project: "examde", orchestrator: { paneId: "wK:p1" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      // Old run ended with a task event (no agentReleased flag)
      await oldJournal.emit({
        stage: "architecture",
        task: { issueNumber: 471, title: "Pass-through barrels", url: "http://gh/471", opKey: "OP#57" },
        state: "done",
        agent: { paneId: "wK:p1", harness: "opencode", model: null },
        detail: "Finding fixed",
      });

      const newJournal = createRunJournal({
        runId: "sf-new-resume",
        base: { project: "examde", mode: "fix", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T01:00:00.000Z"),
      });
      await newJournal.emit({
        stage: "review",
        state: "running",
        spec: { number: 460, title: "Fix: Restore 14 local tests", url: "http://gh/460" },
        opKey: "OP#46",
      });
      await newJournal.emit({
        stage: "review",
        state: "running",
        spec: { number: 460, title: "Fix: Restore 14 local tests", url: "http://gh/460" },
        opKey: "OP#46",
        agent: { paneId: "wK:p3", harness: "opencode", model: null },
        detail: "Auditor pane assigned for review",
      });

      server = await startLiveServer({
        port: 0,
        stateDir: dir,
        env: {},
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      {
                        pane_id: "wK:p1",
                        agent: "opencode",
                        agent_status: "working",
                        workspace_id: "wK",
                        terminal_title_stripped: "OC | Resume factory issue #460",
                      },
                      {
                        pane_id: "wK:p3",
                        agent: "opencode",
                        agent_status: "working",
                        workspace_id: "wK",
                      },
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                  },
                },
              }),
            };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: false,
      });

      const state = await fetch(`${server.url}/api/state`).then((r) => r.json());
      const orch = state.agents.find((a) => a.paneId === "wK:p1");
      assert.equal(orch.role, "orchestrator");
      assert.equal(orch.orchestratingRunId, "sf-new-resume");
      assert.equal(orch.assignment, null);

      const html = await fetch(`${server.url}/`).then((r) => r.text());
      assert.match(html, /orchestratingRunId/);
    } finally {
      if (server) await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collects GitHub repository stats per project from run/workpackage URLs and git remotes", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-ghstats-"));
    try {
      const journal = createRunJournal({
        runId: "sf-gh-stats",
        base: { project: "examde", repo: "Gefolgwar/ExamDE", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "execute",
        state: "running",
        spec: { number: 460, title: "Restore", url: "https://github.com/Gefolgwar/ExamDE/issues/460" },
      });
      await seedActiveOrchestratorRun(dir);

      const base = "http://op.local";
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({ result: { snapshot: { agents: [activeOrchestratorAgent()], workspaces: [] } } }),
            };
          }
          if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                data: {
                  repository: {
                    nameWithOwner: "Gefolgwar/ExamDE",
                    url: "https://github.com/Gefolgwar/ExamDE",
                    openIssues: { totalCount: 7 },
                    closedIssues: { totalCount: 415 },
                    openPrs: { totalCount: 1 },
                    mergedPrs: { totalCount: 44 },
                  },
                },
              }),
            };
          }
          throw new Error(`Unexpected exec: ${cmd} ${args.join(" ")}`);
        },
        fetch: async (url) => {
          if (String(url).includes("/api/v3/projects?pageSize=100")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ _embedded: { elements: [{ id: 4, identifier: "examde", name: "ExamDE" }] } }),
            };
          }
          return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
        },
        detectModels: false,
      });

      assert.deepEqual(state.projects[0].github, {
        repo: "Gefolgwar/ExamDE",
        url: "https://github.com/Gefolgwar/ExamDE",
        openIssues: 7,
        closedIssues: 415,
        openPrs: 1,
        mergedPrs: 44,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("nests child work packages under their parent and keeps orphans at root", () => {
    const tree = nestWorkPackages([
      { key: "OP#46", parentKey: null, subject: "Feature" },
      { key: "OP#47", parentKey: "OP#46", subject: "Backup" },
      { key: "OP#48", parentKey: "OP#46", subject: "Acceptance" },
      { key: "OP#49", parentKey: "OP#99", subject: "Orphan" },
    ]);
    assert.deepEqual(tree.map((wp) => wp.key), ["OP#46", "OP#49"]);
    assert.deepEqual(tree[0].children.map((wp) => wp.key), ["OP#47", "OP#48"]);
    assert.deepEqual(tree[1].children, []);
    assert.deepEqual(
      nestWorkPackages([
        { key: "OP#1", parentKey: "OP#2" },
        { key: "OP#2", parentKey: "OP#1" },
        { key: "OP#3", parentKey: "OP#3" },
      ]).map((wp) => wp.key),
      ["OP#1", "OP#2", "OP#3"]
    );
  });

  it("returns nested work packages from the live state", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-nested-"));
    try {
      await seedJournal(dir);
      const base = "http://op.local";
      const responses = new Map([
        [
          `${base}/api/v3/projects?pageSize=100`,
          { _embedded: { elements: [{ id: 3, identifier: "demo", name: "Demo Project" }] } },
        ],
        [
          `${base}/api/v3/projects/3/work_packages?pageSize=100`,
          {
            _embedded: {
              elements: [
                {
                  id: 46,
                  subject: "Spec feature",
                  _links: { type: { title: "Feature" }, status: { title: "New" } },
                },
                {
                  id: 47,
                  subject: "Child task",
                  _links: {
                    type: { title: "Task" },
                    status: { title: "New" },
                    parent: { href: `${base}/work_packages/46` },
                  },
                },
              ],
            },
          },
        ],
        [
          `${base}/api/v3/work_packages/46/activities`,
          {
            _embedded: {
              elements: [
                {
                  comment: {
                    raw: "GitHub: [GitHub Spec #460: Fix: Restore tests](https://github.com/Gefolgwar/ExamDE/issues/460)",
                  },
                },
              ],
            },
          },
        ],
      ]);
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: createHerdrExec(),
        fetch: async (url) => {
          const data = responses.get(String(url));
          if (!data) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => data };
        },
        detectModels: false,
      });
      const workPackages = state.projects[0].workPackages;
      assert.equal(workPackages.length, 1);
      assert.equal(workPackages[0].key, "OP#46");
      assert.deepEqual(workPackages[0].ghIssue, {
        number: 460,
        url: "https://github.com/Gefolgwar/ExamDE/issues/460",
      });
      assert.equal(workPackages[0].children.length, 1);
      assert.equal(workPackages[0].children[0].key, "OP#47");
      assert.equal(workPackages[0].children[0].parentKey, "OP#46");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("attaches GitHub issue numbers and the spec mode to work packages", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-gh-"));
    try {
      const journal = createRunJournal({
        runId: "sf-live-gh",
        base: { project: "demo", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "plan",
        state: "done",
        spec: { number: 45, title: "Restore tests", url: "http://gh/45" },
        opKey: "OP#46",
      });
      await journal.emit({
        stage: "execute",
        state: "running",
        spec: { number: 45, title: "Restore tests", url: "http://gh/45" },
        task: { issueNumber: 46, title: "Backup", url: "http://gh/46", opKey: "OP#47" },
      });
      await seedActiveOrchestratorRun(dir, { paneId: "wX:p1", workspaceId: "wX" });

      const base = "http://op.local";
      const responses = new Map([
        [
          `${base}/api/v3/projects?pageSize=100`,
          { _embedded: { elements: [{ id: 3, identifier: "demo", name: "Demo Project" }] } },
        ],
        [
          `${base}/api/v3/projects/3/work_packages?pageSize=100`,
          {
            _embedded: {
              elements: [
                {
                  id: 46,
                  subject: "Fix: Restore 14 local tests",
                  _links: { type: { title: "Feature" }, status: { title: "New" } },
                },
                {
                  id: 47,
                  subject: "Backup and merge",
                  _links: {
                    type: { title: "Task" },
                    status: { title: "New" },
                    parent: { href: `${base}/work_packages/46` },
                  },
                },
              ],
            },
          },
        ],
      ]);
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: createHerdrExec(),
        fetch: async (url) => {
          const data = responses.get(String(url));
          if (!data) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => data };
        },
        detectModels: false,
      });

      const spec = state.projects[0].workPackages[0];
      assert.equal(spec.key, "OP#46");
      assert.equal(spec.mode, "fix");
      assert.deepEqual(spec.ghIssue, { number: 45, url: "http://gh/45" });
      assert.equal(spec.live, null);

      const child = spec.children[0];
      assert.equal(child.key, "OP#47");
      assert.equal(child.mode, "fix");
      assert.deepEqual(child.ghIssue, { number: 46, url: "http://gh/46" });
      assert.equal(child.live.state, "running");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns journal runs and visible warnings when Herdr and OpenProject are unavailable", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-partial-"));
    try {
      await seedJournal(dir);
      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: async () => {
          throw new Error("herdr not running");
        },
        fetch: async () => {
          throw new Error("offline");
        },
        detectModels: false,
      });

      assert.equal(state.ok, true);
      assert.equal(state.active, false);
      assert.equal(state.runs.length, 1);
      assert.equal(state.projects.length, 0);
      assert.equal(state.agents.length, 0);
      assert.ok(state.warnings.some((warning) => /^Herdr: /.test(warning)));
      assert.ok(state.warnings.some((warning) => /^OpenProject: /.test(warning)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns live agents and projects before /factory while activating for /factory in any Herdr space", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-idle-"));
    const homeDir = mkdtempSync(path.join(tmpdir(), "sf-live-idle-home-"));
    const mainRepo = path.join(homeDir, "software-factory");
    const visRepo = path.join(homeDir, "software-factory-visualisation");
    try {
      mkdirSync(mainRepo, { recursive: true });
      mkdirSync(visRepo, { recursive: true });
      const staleJournal = createRunJournal({
        runId: "sf-stale-running",
        base: { project: "examde", mode: "fix" },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await staleJournal.emit({
        stage: "resume",
        state: "running",
        spec: { number: 482, title: "Old closed spec", url: "http://gh/482" },
        opKey: "OP#66",
      });

      const profileDir = path.join(homeDir, ".claude");
      const sessionsDir = path.join(profileDir, "sessions");
      const slug = (cwd) => cwd.replace(/[^a-zA-Z0-9-]/g, "-");
      const mainProjectDir = path.join(profileDir, "projects", slug(mainRepo));
      const visProjectDir = path.join(profileDir, "projects", slug(visRepo));
      mkdirSync(sessionsDir, { recursive: true });
      mkdirSync(mainProjectDir, { recursive: true });
      mkdirSync(visProjectDir, { recursive: true });
      writeFileSync(
        path.join(sessionsDir, "senior.json"),
        JSON.stringify({ pid: process.pid, sessionId: "sess-senior", cwd: mainRepo, name: "Senior", updatedAt: Date.now() })
      );
      writeFileSync(
        path.join(sessionsDir, "visualisation.json"),
        JSON.stringify({ pid: process.pid, sessionId: "sess-vis", cwd: visRepo, name: "Visualisation", updatedAt: Date.now() })
      );
      const factoryLine = JSON.stringify({
        type: "user",
        message: { content: "<command-name>/factory</command-name>" },
      });
      // Neither pane has run /factory yet.
      writeFileSync(path.join(mainProjectDir, "sess-senior.jsonl"), "");
      writeFileSync(path.join(visProjectDir, "sess-vis.jsonl"), "");

      const makeExec = () => async (cmd, args) => {
        if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
        if (args[0] === "api" && args[1] === "snapshot") {
          return {
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify({
              result: {
                snapshot: {
                  agents: [
                    {
                      pane_id: "wX:p7",
                      agent: "claude",
                      agent_status: "working",
                      workspace_id: "wX",
                      cwd: mainRepo,
                      terminal_title_stripped: "Senior",
                      focused: false,
                    },
                    {
                      pane_id: "w0:p1",
                      agent: "claude",
                      agent_status: "idle",
                      workspace_id: "w0",
                      cwd: visRepo,
                      terminal_title_stripped: "Visualisation",
                      focused: false,
                    },
                  ],
                  workspaces: [
                    { workspace_id: "wX", label: "software-factory" },
                    { workspace_id: "w0", label: "software-factory-visualisation" },
                  ],
                },
              },
            }),
          };
        }
        if (args[0] === "agent" && args[1] === "read") {
          return { exitCode: 0, stderr: "", stdout: "" };
        }
        throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
      };
      const fetchFn = async (url) => {
        if (String(url).includes("/api/v3/projects?pageSize=100")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ _embedded: { elements: [{ id: 1, identifier: "examde", name: "ExamDE" }] } }),
          };
        }
        if (String(url).includes("/work_packages?pageSize=100")) {
          return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      const build = () =>
        buildLiveState({
          env: { USERPROFILE: homeDir, HOME: homeDir, OPENPROJECT_BASE_URL: "http://op.local", OPENPROJECT_API_TOKEN: "tok" },
          stateDir: dir,
          exec: makeExec(),
          fetch: fetchFn,
          detectModels: false,
        });

      const idle = await build();
      assert.equal(idle.active, false);
      assert.equal(idle.agents.length, 2);
      assert.equal(idle.runs.length, 1);
      assert.equal(idle.projects.length, 1);
      assert.equal(idle.specPipelines.length, 1);
      assert.deepEqual(idle.warnings, []);
      const idleSenior = idle.agents.find((a) => a.paneId === "wX:p7");
      assert.equal(idleSenior.workspaceLabel, "software-factory");
      assert.equal(idleSenior.factorySkillUsed, false);
      const visualisation = idle.agents.find((a) => a.paneId === "w0:p1");
      assert.equal(visualisation.workspaceLabel, "software-factory-visualisation");
      assert.equal(visualisation.factorySkillUsed, false);

      writeFileSync(path.join(mainProjectDir, "sess-senior.jsonl"), `${factoryLine}\n`);
      const active = await build();
      assert.equal(active.active, true);
      assert.equal(active.agents.length, 2);
      assert.equal(active.runs.length, 1);
      assert.equal(active.projects.length, 1);
      assert.equal(active.agents.find((a) => a.paneId === "wX:p7").factorySkillUsed, true);

      // /factory in any pane of any Herdr space also makes that pane a Senior.
      writeFileSync(path.join(mainProjectDir, "sess-senior.jsonl"), "");
      writeFileSync(path.join(visProjectDir, "sess-vis.jsonl"), `${factoryLine}\n`);
      const otherSpaceSenior = await build();
      assert.equal(otherSpaceSenior.active, true);
      assert.equal(otherSpaceSenior.agents.find((a) => a.paneId === "w0:p1").factorySkillUsed, true);
      assert.deepEqual(otherSpaceSenior.warnings, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("serves the dashboard HTML, JSON state, health check, and SSE stream", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-server-"));
    let server;
    try {
      await seedJournal(dir);
      server = await startLiveServer({
        port: 0,
        stateDir: dir,
        env: {},
        exec: createHerdrExec(),
        fetch: createOpenProjectFetch(),
        detectModels: false,
        pollIntervalMs: 1000,
      });

      assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/);

      const health = await fetch(`${server.url}/health`).then((r) => r.json());
      assert.equal(health.ok, true);

      const state = await fetch(`${server.url}/api/state`).then((r) => r.json());
      assert.equal(state.ok, true);
      assert.equal(state.runs.length, 1);
      assert.equal(state.liveUrl, server.url);

      const html = await fetch(`${server.url}/`).then((r) => r.text());
      assert.match(html, /<html lang="en">/);
      assert.match(html, /Software Factory/);
      assert.match(html, /OpenProject boards/);
      assert.match(html, /OpenProject projects/);
      assert.doesNotMatch(html, /[А-Яа-яІіЇїЄєҐґ]/);
      assert.match(html, /EventSource/);
      assert.match(html, /renderBoards/);
      assert.match(html, /renderWpRows/);
      assert.match(html, /toggleWp/);
      assert.match(html, /<a href="\/docs">Docs<\/a>/);
      assert.match(html, /id="orbital-canvas"/);
      assert.match(html, /id="inspector"/);
      assert.match(html, /drawOrbital/);
      assert.match(html, /renderInspector/);
      assert.match(html, /selectSpec/);
      assert.match(html, /visibleRuns/);
      assert.doesNotMatch(html, /id="run-projects"/);
      assert.doesNotMatch(html, /id="run-agents"/);
      assert.doesNotMatch(html, /id="agents"/);
      assert.doesNotMatch(html, /id="spec-pipeline"/);
      assert.match(html, /agentPaneHtml/);
      assert.match(html, /projectGithubMetaHtml/);
      assert.doesNotMatch(html, /<span class="badge b-neutral">project<\/span>/);
      assert.doesNotMatch(html, /<th>Task<\/th>/);

      const docsResponse = await fetch(`${server.url}/docs`);
      assert.equal(docsResponse.status, 200);
      assert.match(docsResponse.headers.get("content-type"), /text\/html/);
      const docs = await docsResponse.text();
      assert.match(docs, /<html lang="en">/);
      assert.match(docs, /Software Factory <span class="muted">Docs<\/span>/);
      assert.match(docs, /gh api repos\/\{owner\}\/\{repo\}\/issues\/&lt;parent&gt;\/sub_issues/);
      assert.doesNotMatch(docs, /factory-cli/);
      assert.match(docs, /\/factory --resume/);
      assert.match(docs, /<a class="active" href="\/docs">Docs<\/a>/);
      assert.doesNotMatch(docs, /[А-Яа-яІіЇїЄєҐґ]/);

      const controller = new AbortController();
      const response = await fetch(`${server.url}/events`, { signal: controller.signal });
      assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
      const reader = response.body.getReader();
      let text = "";
      for (let i = 0; i < 3 && !text.includes("data: {"); i += 1) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
      assert.match(text, /data: \{/);
      controller.abort();
    } finally {
      if (server) await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads OpenProject boards and columns with work packages per project", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-boards-"));
    try {
      const base = "http://op.local";
      const wpFilters = encodeURIComponent(JSON.stringify([{ status: { operator: "*", values: [] } }]));
      const wpSort = encodeURIComponent(JSON.stringify([["id", "desc"]]));
      const responses = new Map([
        [
          `${base}/api/v3/projects?pageSize=100`,
          { _embedded: { elements: [{ id: 4, identifier: "examde", name: "ExamDE" }] } },
        ],
        [
          `${base}/api/v3/grids?pageSize=100`,
          {
            _embedded: {
              elements: [
                {
                  id: 11,
                  name: "ExamDE Board",
                  _links: { scope: { href: "/projects/examde/boards" } },
                  widgets: [
                    {
                      id: 47,
                      identifier: "work_package_query",
                      startRow: 1,
                      startColumn: 2,
                      options: { queryId: 33, filters: [{ status: { operator: "=", values: ["7"] } }] },
                    },
                    {
                      id: 46,
                      identifier: "work_package_query",
                      startRow: 1,
                      startColumn: 1,
                      options: { queryId: 32, filters: [{ status: { operator: "=", values: ["1"] } }] },
                    },
                  ],
                },
              ],
            },
          },
        ],
        [
          `${base}/api/v3/statuses`,
          {
            _embedded: {
              elements: [
                { id: 1, name: "New", isClosed: false, color: "#1098AD" },
                { id: 7, name: "In progress", isClosed: false, color: "#CC5DE8" },
              ],
            },
          },
        ],
        [
          `${base}/api/v3/queries/32?pageSize=100`,
          {
            id: 32,
            name: "To Do (New)",
            _embedded: {
              results: {
                total: 1,
                _embedded: {
                  elements: [
                    {
                      id: 62,
                      subject: "Review finding",
                      _links: {
                        status: { title: "New" },
                        type: { title: "Task" },
                        parent: { href: "/api/v3/work_packages/46", title: "Spec #460" },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
        [
          `${base}/api/v3/queries/33?pageSize=100`,
          {
            id: 33,
            name: "In Progress",
            _embedded: {
              results: {
                total: 1,
                _embedded: {
                  elements: [
                    {
                      id: 46,
                      subject: "Spec #460",
                      _links: { status: { title: "In progress" }, type: { title: "Feature" } },
                    },
                  ],
                },
              },
            },
          },
        ],
        [
          `${base}/api/v3/projects/4/work_packages?pageSize=100&filters=${wpFilters}&sortBy=${wpSort}`,
          {
            _embedded: {
              elements: [
                {
                  id: 46,
                  subject: "Spec #460",
                  _links: { status: { title: "In progress" }, type: { title: "Feature" } },
                },
                {
                  id: 62,
                  subject: "Review finding",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/477" },
                  _links: {
                    status: { title: "New" },
                    type: { title: "Task" },
                    parent: { href: "/api/v3/work_packages/46" },
                  },
                },
              ],
            },
          },
        ],
      ]);

      await seedActiveOrchestratorRun(dir);
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({ result: { snapshot: { agents: [activeOrchestratorAgent()], workspaces: [] } } }),
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url) => {
          const data = responses.get(String(url));
          if (!data) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => data };
        },
        detectModels: false,
      });

      assert.equal(state.openproject.ok, true);
      assert.equal(state.projects[0].boards.length, 1);
      const board = state.projects[0].boards[0];
      assert.equal(board.id, "11");
      assert.equal(board.name, "ExamDE Board");
      assert.equal(board.url, "http://op.local/projects/examde/boards/11");
      assert.deepEqual(
        board.columns.map((c) => [c.column, c.name, c.statusColor, c.total]),
        [
          [1, "To Do (New)", "#1098AD", 1],
          [2, "In Progress", "#CC5DE8", 1],
        ]
      );
      assert.equal(board.columns[0].items[0].key, "OP#62");
      assert.equal(board.columns[0].items[0].parentKey, "OP#46");
      assert.equal(state.projects[0].workPackages[0].children[0].ghIssue.number, 477);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refreshes process OpenProject credentials from Windows User env on HTTP 401", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-401-refresh-"));
    const prevToken = process.env.OPENPROJECT_API_TOKEN;
    const prevUrl = process.env.OPENPROJECT_BASE_URL;
    try {
      process.env.OPENPROJECT_BASE_URL = "http://op.local";
      process.env.OPENPROJECT_API_TOKEN = "stale-token";

      let calls = 0;
      const state = await buildLiveState({
        env: process.env,
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return { exitCode: 0, stderr: "", stdout: JSON.stringify({ result: { snapshot: { agents: [], workspaces: [] } } }) };
          }
          if (cmd === "reg" && args.includes("OPENPROJECT_API_TOKEN")) {
            return {
              exitCode: 0,
              stderr: "",
              stdout: "HKEY_CURRENT_USER\\Environment\r\n    OPENPROJECT_API_TOKEN    REG_SZ    fresh-token\r\n",
            };
          }
          if (cmd === "reg" && args.includes("OPENPROJECT_BASE_URL")) {
            return {
              exitCode: 0,
              stderr: "",
              stdout: "HKEY_CURRENT_USER\\Environment\r\n    OPENPROJECT_BASE_URL    REG_SZ    http://op.local\r\n",
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url, options = {}) => {
          calls += 1;
          const auth = options?.headers?.Authorization;
          const freshHeader = `Basic ${Buffer.from("apikey:fresh-token").toString("base64")}`;
          if (auth !== freshHeader) {
            return { ok: false, status: 401, json: async () => ({}) };
          }
          if (String(url).includes("/api/v3/projects?pageSize=100")) {
            return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
        detectModels: false,
      });

      if (process.platform === "win32") {
        assert.equal(state.openproject.ok, true);
        assert.equal(process.env.OPENPROJECT_API_TOKEN, "fresh-token");
        assert.ok(calls >= 2);
      }
    } finally {
      if (prevToken === undefined) delete process.env.OPENPROJECT_API_TOKEN;
      else process.env.OPENPROJECT_API_TOKEN = prevToken;
      if (prevUrl === undefined) delete process.env.OPENPROJECT_BASE_URL;
      else process.env.OPENPROJECT_BASE_URL = prevUrl;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renders only currently executing work in the spec inspector with executor role, tab, and pane", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-run-projects-"));
    try {
      const journal = createRunJournal({
        runId: "sf-projects-view",
        base: { project: "examde", mode: "fix", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "review",
        state: "running",
        spec: { number: 460, title: "Fix: Restore tests", url: "http://gh/460" },
        opKey: "OP#46",
        detail: "8 finding(s) reported; starting findings engine",
      });
      await journal.emit({
        stage: "review",
        task: { issueNumber: 476, title: "Stale released task", url: "http://gh/476", opKey: "OP#61" },
        state: "running",
        agent: { paneId: "wK:p4", harness: "opencode", model: null },
        agentReleased: true,
        detail: "Agent finished; running verification checks",
      });
      await journal.emit({
        stage: "review",
        task: { issueNumber: 477, title: "Active finding task", url: "http://gh/477", opKey: "OP#62" },
        state: "running",
        agent: { paneId: "wK:p3", harness: "opencode", model: null },
        detail: "Fixer agent is working on the finding",
      });

      const state = await buildLiveState({
        env: {},
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      {
                        pane_id: "wK:p1",
                        tab_id: "wK:t1",
                        agent: "opencode",
                        agent_status: "working",
                        workspace_id: "wK",
                        terminal_title_stripped: "OC | Resume factory spec #460",
                      },
                      {
                        pane_id: "wK:p3",
                        tab_id: "wK:t3",
                        agent: "opencode",
                        agent_status: "working",
                        workspace_id: "wK",
                        terminal_title_stripped: "OpenCode",
                      },
                      {
                        pane_id: "wK:p4",
                        tab_id: "wK:t4",
                        agent: "opencode",
                        agent_status: "idle",
                        workspace_id: "wK",
                        terminal_title_stripped: "OpenCode",
                      },
                    ],
                    tabs: [
                      { tab_id: "wK:t1", workspace_id: "wK", label: "1o" },
                      { tab_id: "wK:t3", workspace_id: "wK", label: "2o" },
                      { tab_id: "wK:t4", workspace_id: "wK", label: "3o" },
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                  },
                },
              }),
            };
          }
          if (args[0] === "agent" && args[1] === "read") {
            return { exitCode: 0, stderr: "", stdout: "  Build · deepseek-v4.1-flash\n" };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: true,
      });

      assert.equal(state.runs[0].orchestrator.tabLabel, "1o");
      assert.equal(state.runs[0].orchestrator.harness, "opencode");

      const html = renderDashboardHtml();
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const sandbox = {
        document: { getElementById: getEl },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);
      sandbox.selectSpec("gh:460");
      sandbox.render(state);

      const rendered = getEl("inspector").innerHTML;
      assert.match(rendered, /Spec #460/);
      assert.match(rendered, /Fix: Restore tests/);
      assert.match(rendered, /orchestrator/);
      assert.match(rendered, /1o/);
      assert.match(rendered, /wK:p1/);
      assert.match(rendered, /#477/);
      assert.match(rendered, /Active finding task/);
      assert.match(rendered, /worker/);
      assert.match(rendered, /2o/);
      assert.match(rendered, /wK:p3/);
      assert.match(rendered, /opencode \| deepseek-v4\.1-flash/);
      assert.doesNotMatch(rendered, /#476 Stale released task/);
      assert.doesNotMatch(rendered, /wK:p4/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("applies GitHub-first filtering on boards closed column, open-only project tasks, and unified #N + OP#K formatting across all views", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-gh-first-"));
    try {
      const journal = createRunJournal({
        runId: "sf-gh-first",
        base: { project: "examde", repo: "Gefolgwar/ExamDE", mode: "feat", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "execute",
        state: "running",
        spec: { number: 500, title: "Feat: New tracker view", url: "https://github.com/Gefolgwar/ExamDE/issues/500" },
        opKey: "OP#70",
      });
      await journal.emit({
        stage: "execute",
        task: { issueNumber: 501, title: "Build open-only table", url: "https://github.com/Gefolgwar/ExamDE/issues/501", opKey: "OP#71" },
        state: "running",
        agent: { paneId: "wK:p2", harness: "opencode", model: null },
        detail: "Implementing slice",
      });

      const base = "http://op.local";
      const wpFilters = encodeURIComponent(JSON.stringify([{ status: { operator: "*", values: [] } }]));
      const wpSort = encodeURIComponent(JSON.stringify([["id", "desc"]]));
      const responses = new Map([
        [
          `${base}/api/v3/projects?pageSize=100`,
          { _embedded: { elements: [{ id: 4, identifier: "examde", name: "ExamDE" }] } },
        ],
        [
          `${base}/api/v3/grids?pageSize=100`,
          {
            _embedded: {
              elements: [
                {
                  id: 11,
                  name: "ExamDE Board",
                  _links: { scope: { href: "/projects/examde/boards" } },
                  widgets: [
                    {
                      id: 1,
                      identifier: "work_package_query",
                      startRow: 1,
                      startColumn: 1,
                      options: { queryId: 31, filters: [{ status: { operator: "=", values: ["7"] } }] },
                    },
                    {
                      id: 2,
                      identifier: "work_package_query",
                      startRow: 1,
                      startColumn: 2,
                      options: { queryId: 32, filters: [{ status: { operator: "=", values: ["12"] } }] },
                    },
                  ],
                },
              ],
            },
          },
        ],
        [
          `${base}/api/v3/statuses`,
          {
            _embedded: {
              elements: [
                { id: 7, name: "in-progress", isClosed: false, color: "#CC5DE8" },
                { id: 12, name: "closed", isClosed: true, color: "#43D19E" },
              ],
            },
          },
        ],
        [
          `${base}/api/v3/queries/31?pageSize=100`,
          {
            id: 31,
            name: "in-progress",
            _embedded: {
              results: {
                total: 1,
                _embedded: {
                  elements: [
                    {
                      id: 71,
                      subject: "[#501] Build open-only table",
                      _links: {
                        status: { title: "in-progress" },
                        type: { title: "Task" },
                        parent: { href: "/api/v3/work_packages/70", title: "[#500] Feat: New tracker view" },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
        [
          `${base}/api/v3/queries/32?pageSize=100`,
          {
            id: 32,
            name: "closed",
            _embedded: {
              results: {
                total: 4,
                _embedded: {
                  elements: [
                    // Closed subtask of OPEN spec #500 -> MUST STAY VISIBLE
                    {
                      id: 72,
                      subject: "[#502] Finished slice under open spec",
                      _links: {
                        status: { title: "closed" },
                        type: { title: "Task" },
                        parent: { href: "/api/v3/work_packages/70" },
                      },
                    },
                    // Closed subtask of CLOSED spec #460 -> MUST BE HIDDEN
                    {
                      id: 58,
                      subject: "[#473] Finished slice under closed spec",
                      _links: {
                        status: { title: "closed" },
                        type: { title: "Task" },
                        parent: { href: "/api/v3/work_packages/46" },
                      },
                    },
                    // Closed spec itself #460 -> MUST BE HIDDEN
                    {
                      id: 46,
                      subject: "[#460] Closed spec",
                      _links: { status: { title: "closed" }, type: { title: "Feature" } },
                    },
                    // Standalone closed task -> MUST BE HIDDEN
                    {
                      id: 90,
                      subject: "Standalone closed task",
                      _links: { status: { title: "closed" }, type: { title: "Task" } },
                    },
                  ],
                },
              },
            },
          },
        ],
        [
          `${base}/api/v3/projects/4/work_packages?pageSize=100&filters=${wpFilters}&sortBy=${wpSort}`,
          {
            _embedded: {
              elements: [
                {
                  id: 70,
                  subject: "[#500] Feat: New tracker view",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/500" },
                  _links: { status: { title: "in-progress" }, type: { title: "Feature" } },
                },
                {
                  id: 71,
                  subject: "[#501] Build open-only table",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/501" },
                  _links: { status: { title: "in-progress" }, type: { title: "Task" }, parent: { href: "/api/v3/work_packages/70" } },
                },
                {
                  id: 72,
                  subject: "[#502] Finished slice under open spec",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/502" },
                  _links: { status: { title: "closed" }, type: { title: "Task" }, parent: { href: "/api/v3/work_packages/70" } },
                },
                // Stale WP still open in OpenProject even though closed on GitHub (#473) -> MUST NOT appear in openTasks
                {
                  id: 58,
                  subject: "[#473] Finished slice under closed spec",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/473" },
                  _links: { status: { title: "in-progress" }, type: { title: "Task" }, parent: { href: "/api/v3/work_packages/46" } },
                },
                {
                  id: 46,
                  subject: "[#460] Closed spec",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/460" },
                  _links: { status: { title: "closed" }, type: { title: "Feature" } },
                },
                // Open unlinked OP work package -> MUST appear with unlinkedOp flag
                {
                  id: 99,
                  subject: "Manual OpenProject task",
                  _links: { status: { title: "open" }, type: { title: "Task" } },
                },
              ],
            },
          },
        ],
      ]);

      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      { pane_id: "wK:p1", tab_id: "wK:t1", agent: "opencode", agent_status: "working", workspace_id: "wK" },
                      { pane_id: "wK:p2", tab_id: "wK:t2", agent: "opencode", agent_status: "working", workspace_id: "wK" },
                    ],
                    tabs: [
                      { tab_id: "wK:t1", workspace_id: "wK", label: "1o" },
                      { tab_id: "wK:t2", workspace_id: "wK", label: "2o" },
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                  },
                },
              }),
            };
          }
          if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                data: {
                  repository: {
                    nameWithOwner: "Gefolgwar/ExamDE",
                    url: "https://github.com/Gefolgwar/ExamDE",
                    openIssues: {
                      totalCount: 3,
                      nodes: [
                        {
                          number: 500,
                          title: "Feat: New tracker view",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/500",
                          body: "- Mode: `feat`",
                          labels: { nodes: [{ name: "spec" }, { name: "feat" }] },
                          parent: null,
                          blockedBy: { nodes: [] },
                        },
                        {
                          number: 501,
                          title: "Build open-only table",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/501",
                          body: "",
                          labels: { nodes: [{ name: "task" }, { name: "in-progress" }] },
                          parent: { number: 500, title: "Feat: New tracker view", state: "OPEN", url: "https://github.com/Gefolgwar/ExamDE/issues/500" },
                          blockedBy: { nodes: [] },
                        },
                        {
                          number: 505,
                          title: "Ad-hoc open GitHub issue without OP",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/505",
                          body: "",
                          labels: { nodes: [{ name: "bug" }, { name: "ready-for-human" }] },
                          parent: null,
                          blockedBy: { nodes: [] },
                        },
                      ],
                    },
                    closedIssues: { totalCount: 10 },
                    openPrs: { totalCount: 0 },
                    mergedPrs: { totalCount: 2 },
                    i502: {
                      number: 502,
                      title: "Finished slice under open spec",
                      state: "CLOSED",
                      url: "https://github.com/Gefolgwar/ExamDE/issues/502",
                      body: "",
                      labels: { nodes: [{ name: "factory:review" }] },
                      parent: { number: 500, title: "Feat: New tracker view", state: "OPEN", url: "https://github.com/Gefolgwar/ExamDE/issues/500" },
                      blockedBy: { nodes: [] },
                    },
                    i473: {
                      number: 473,
                      title: "Finished slice under closed spec",
                      state: "CLOSED",
                      url: "https://github.com/Gefolgwar/ExamDE/issues/473",
                      body: "",
                      labels: { nodes: [{ name: "factory:review" }] },
                      parent: { number: 460, title: "Closed spec", state: "CLOSED", url: "https://github.com/Gefolgwar/ExamDE/issues/460" },
                      blockedBy: { nodes: [] },
                    },
                    i460: {
                      number: 460,
                      title: "Closed spec",
                      state: "CLOSED",
                      url: "https://github.com/Gefolgwar/ExamDE/issues/460",
                      body: "- Mode: `fix`",
                      labels: { nodes: [{ name: "spec" }] },
                      parent: null,
                      blockedBy: { nodes: [] },
                    },
                  },
                },
              }),
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url) => {
          const data = responses.get(String(url));
          if (!data) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => data };
        },
        detectModels: false,
      });

      const proj = state.projects[0];
      const closedCol = proj.boards[0].columns[1];
      assert.equal(closedCol.total, 1);
      assert.deepEqual(closedCol.items.map((i) => i.key), ["OP#72"]);
      assert.equal(closedCol.items[0].ghIssue.number, 502);
      assert.equal(closedCol.items[0].ghType, "review");
      assert.equal(closedCol.items[0].parentGhIssue.number, 500);

      // openTasks: #500 (with child #501), #505 (unlinked GH), OP#99 (unlinked OP); excludes #502, #473, #460
      assert.deepEqual(
        proj.openTasks.map((t) => (t.ghIssue ? `#${t.ghIssue.number}` : t.key)),
        ["#500", "#505", "OP#99"]
      );
      assert.equal(proj.openTasks[0].type, "feat");
      assert.equal(proj.openTasks[0].children.length, 1);
      assert.equal(proj.openTasks[0].children[0].ghIssue.number, 501);
      assert.equal(proj.openTasks[0].children[0].state, "in-progress");
      assert.equal(proj.openTasks[1].type, "bug");
      assert.equal(proj.openTasks[1].state, "blocked");
      assert.equal(proj.openTasks[1].readyForHuman, true);
      assert.equal(proj.openTasks[2].unlinkedOp, true);

      // Render all dashboard sections in vm and verify unified #N + OP#K formatting
      const html = renderDashboardHtml();
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const sandbox = {
        document: { getElementById: getEl },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);
      sandbox.render(state);

      sandbox.selectSpec("gh:500");
      sandbox.render(state);
      const agentsHtml = getEl("inspector").innerHTML;
      assert.match(agentsHtml, /#501/);
      assert.match(agentsHtml, /Build open-only table/);

      sandbox.selectIssue(501, "gh:500");
      sandbox.render(state);
      const ticketHtml = getEl("inspector").innerHTML;
      assert.match(ticketHtml, /OP#71/);
      assert.match(ticketHtml, /<a class="wp-link" href="https:\/\/github\.com\/Gefolgwar\/ExamDE\/issues\/501" target="_blank" rel="noreferrer">#501 Build open-only table<\/a>/);
      assert.match(ticketHtml, /<dt>Spec<\/dt><dd><a class="wp-link" href="https:\/\/github\.com\/Gefolgwar\/ExamDE\/issues\/500" target="_blank" rel="noreferrer">#500 Feat: New tracker view<\/a><\/dd>/);
      assert.doesNotMatch(ticketHtml, /&lt;a /);

      const boardsHtml = getEl("boards").innerHTML;
      assert.match(boardsHtml, /#502 Finished slice under open spec/);
      assert.match(boardsHtml, /parent <a[^>]*>#500<\/a>.*OP#70/);
      assert.match(boardsHtml, />review</);
      assert.doesNotMatch(boardsHtml, /#473/);
      assert.doesNotMatch(boardsHtml, /Standalone closed task/);
      assert.doesNotMatch(boardsHtml, /GH#502/);

      const projectsHtml = getEl("projects").innerHTML;
      assert.match(projectsHtml, /#500 Feat: New tracker view/);
      assert.match(projectsHtml, />feat</);
      assert.match(projectsHtml, /#505 Ad-hoc open GitHub issue without OP/);
      assert.match(projectsHtml, /ready-for-human/);
      assert.match(projectsHtml, /Manual OpenProject task/);
      assert.match(projectsHtml, /no GitHub link/);
      assert.doesNotMatch(projectsHtml, /Finished slice under closed spec/);
      assert.doesNotMatch(projectsHtml, /Closed spec/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detects /factory skill invocations in Claude session JSONL and resets on /clear", () => {
    const withCommand = [
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "<command-message>factory</command-message>\n<command-name>/factory</command-name>\n<command-args>fix login</command-args>" },
      }),
    ].join("\n");
    assert.equal(detectFactorySkillInSessionJsonl(withCommand), true);

    const withSkillTool = [
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", name: "Skill", input: { skill: "factory", args: "spec" } }],
        },
      }),
    ].join("\n");
    assert.equal(detectFactorySkillInSessionJsonl(withSkillTool), true);

    const clearedAfterFactory = [
      withCommand,
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "<command-name>/clear</command-name>\n<command-message>clear</command-message>" },
      }),
    ].join("\n");
    assert.equal(detectFactorySkillInSessionJsonl(clearedAfterFactory), false);

    const plainMention = [
      JSON.stringify({
        type: "user",
        message: { role: "user", content: "How does /factory work in src/live.mjs?" },
      }),
      JSON.stringify({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: "Let's inspect /factory and orchestrator code." }] },
      }),
    ].join("\n");
    assert.equal(detectFactorySkillInSessionJsonl(plainMention), false);
  });

  it("marks only agents using /factory (or active run orchestrator) as orchestrator and all others as worker, ignoring title keywords", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-factory-role-"));
    const homeDir = mkdtempSync(path.join(tmpdir(), "sf-live-claude-home-"));
    const repoCwd = path.join(dir, "software-factory");
    mkdirSync(repoCwd, { recursive: true });
    try {
      const profileDir = path.join(homeDir, ".claude");
      const sessionsDir = path.join(profileDir, "sessions");
      const projectSlug = repoCwd.replace(/[^a-zA-Z0-9-]/g, "-");
      const projectsDir = path.join(profileDir, "projects", projectSlug);
      mkdirSync(sessionsDir, { recursive: true });
      mkdirSync(projectsDir, { recursive: true });

      // Session 1: invoked /factory
      writeFileSync(
        path.join(sessionsDir, "1001.json"),
        JSON.stringify({
          pid: process.pid,
          sessionId: "sess-orch",
          cwd: repoCwd,
          name: "My chat title",
          updatedAt: Date.now(),
        })
      );
      writeFileSync(
        path.join(projectsDir, "sess-orch.jsonl"),
        `${JSON.stringify({
          type: "user",
          message: { role: "user", content: "<command-name>/factory</command-name>\n<command-args>build feature</command-args>" },
        })}\n`
      );

      // Session 2: regular chat whose title mentions "factory" and "resume" — must stay worker
      writeFileSync(
        path.join(sessionsDir, "1002.json"),
        JSON.stringify({
          pid: process.pid,
          sessionId: "sess-worker",
          cwd: repoCwd,
          name: "Resume factory orchestrator bug",
          updatedAt: Date.now(),
        })
      );
      writeFileSync(
        path.join(projectsDir, "sess-worker.jsonl"),
        `${JSON.stringify({
          type: "user",
          message: { role: "user", content: "Discuss the factory orchestrator code" },
        })}\n`
      );

      const state = await buildLiveState({
        env: { USERPROFILE: homeDir, HOME: homeDir },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      {
                        pane_id: "wX:p1",
                        agent: "claude",
                        agent_status: "idle",
                        workspace_id: "wX",
                        cwd: repoCwd,
                        terminal_title_stripped: "My chat title",
                      },
                      {
                        pane_id: "wX:p2",
                        agent: "claude",
                        agent_status: "working",
                        workspace_id: "wX",
                        cwd: repoCwd,
                        terminal_title_stripped: "Resume factory orchestrator bug",
                      },
                      {
                        pane_id: "wX:p3",
                        agent: "opencode",
                        agent_status: "idle",
                        workspace_id: "wX",
                        cwd: repoCwd,
                        terminal_title_stripped: "OC | Resume factory spec #460",
                      },
                    ],
                    workspaces: [{ workspace_id: "wX", label: "software-factory" }],
                  },
                },
              }),
            };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: false,
      });

      assert.equal(state.agents.find((a) => a.paneId === "wX:p1").role, "orchestrator");
      assert.equal(state.agents.find((a) => a.paneId === "wX:p2").role, "worker");
      assert.equal(state.agents.find((a) => a.paneId === "wX:p3").role, "worker");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("merges all OpenProject boards into one unified board with canonical column order, project badges, active-project filter, and empty-board handling", async () => {
    const html = renderDashboardHtml();
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch);
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
      return elements.get(id);
    };
    const sandbox = {
      document: { getElementById: getEl },
      setInterval: () => {},
      fetch: async () => ({ json: async () => ({}) }),
      Date,
    };
    vm.runInNewContext(scriptMatch[1], sandbox);

    const state = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      openproject: { ok: true, baseUrl: "http://op.local", error: null },
      runs: [],
      agents: [],
      warnings: [],
      projects: [
        {
          id: "4",
          identifier: "examde",
          name: "ExamDE",
          url: "http://op.local/projects/examde",
          boards: [
            {
              id: "11",
              name: "ExamDE Board",
              url: "http://op.local/projects/examde/boards/11",
              columns: [
                {
                  name: "open",
                  statusId: "1",
                  statusColor: "#1098AD",
                  isClosed: false,
                  items: [
                    {
                      id: "61",
                      key: "OP#61",
                      subject: "ExamDE open task",
                      type: "task",
                      ghType: "task",
                      ghState: "open",
                      updatedAt: "2026-01-01T01:00:00.000Z",
                      url: "http://op.local/work_packages/61",
                      ghIssue: { number: 101, url: "https://github.com/Gefolgwar/ExamDE/issues/101" },
                      project: { id: "4", identifier: "examde", name: "ExamDE", url: "http://op.local/projects/examde" },
                    },
                  ],
                },
                {
                  name: "blocked",
                  statusId: "13",
                  statusColor: "#FFC078",
                  isClosed: false,
                  items: [],
                },
                {
                  name: "in-review",
                  statusId: "9",
                  statusColor: "#22B8CF",
                  isClosed: false,
                  items: [],
                },
                {
                  name: "closed",
                  statusId: "12",
                  statusColor: "#DEE2E6",
                  isClosed: true,
                  items: [],
                },
                {
                  name: "in-progress",
                  statusId: "7",
                  statusColor: "#CC5DE8",
                  isClosed: false,
                  items: [
                    {
                      id: "62",
                      key: "OP#62",
                      subject: "ExamDE active task",
                      type: "task",
                      ghType: "task",
                      ghState: "in-progress",
                      updatedAt: "2026-01-01T02:00:00.000Z",
                      url: "http://op.local/work_packages/62",
                      project: { id: "4", identifier: "examde", name: "ExamDE", url: "http://op.local/projects/examde" },
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: "3",
          identifier: "software-factory",
          name: "Software Factory",
          url: "http://op.local/projects/software-factory",
          boards: [
            {
              id: "10",
              name: "Software Factory Board",
              url: "http://op.local/projects/software-factory/boards/10",
              columns: [
                {
                  name: "open",
                  statusId: "1",
                  statusColor: "#1098AD",
                  isClosed: false,
                  items: [
                    {
                      id: "80",
                      key: "OP#80",
                      subject: "SF newer open task",
                      type: "feat",
                      ghType: "feat",
                      ghState: "open",
                      updatedAt: "2026-01-01T03:00:00.000Z",
                      url: "http://op.local/work_packages/80",
                      project: { id: "3", identifier: "software-factory", name: "Software Factory", url: "http://op.local/projects/software-factory" },
                    },
                    // Duplicate card on another column/board simulation shouldn't duplicate within same column
                  ],
                },
                {
                  name: "blocked",
                  statusId: "13",
                  statusColor: "#FFC078",
                  isClosed: false,
                  items: [],
                },
              ],
            },
          ],
        },
        {
          id: "9",
          identifier: "finished-proj",
          name: "Finished Project",
          url: "http://op.local/projects/finished-proj",
          boards: [
            {
              id: "19",
              name: "Finished Board",
              url: "http://op.local/projects/finished-proj/boards/19",
              columns: [
                { name: "open", statusId: "1", isClosed: false, items: [] },
                { name: "closed", statusId: "12", isClosed: true, items: [] },
              ],
            },
          ],
        },
      ],
    };

    sandbox.render(state);
    const boardsHtml = getEl("boards").innerHTML;

    // Single merged board card with source links
    assert.match(boardsHtml, /All OpenProject Boards/);
    assert.match(boardsHtml, /ExamDE Board/);
    assert.match(boardsHtml, /Software Factory Board/);

    // Canonical column order: open -> in-progress -> blocked -> in-review -> closed
    const colTitles = [...boardsHtml.matchAll(/class="board-col-title">([^<]+)</g)].map((m) => m[1]);
    assert.deepEqual(colTitles, ["open", "in-progress", "blocked", "in-review", "closed"]);

    // Filter shows All and only projects with visible board tasks (excludes Finished Project)
    assert.match(boardsHtml, />All \(3\)</);
    assert.match(boardsHtml, />ExamDE \(2\)</);
    assert.match(boardsHtml, />Software Factory \(1\)</);
    assert.doesNotMatch(boardsHtml, /Finished Project \(/);

    // Each card shows its project badge, and open column sorts newer updatedAt first (#80 before #101)
    assert.match(boardsHtml, /class="board-proj"[^>]*href="http:\/\/op\.local\/projects\/examde"[^>]*>ExamDE</);
    assert.match(boardsHtml, /class="board-proj"[^>]*href="http:\/\/op\.local\/projects\/software-factory"[^>]*>Software Factory</);
    assert.ok(boardsHtml.indexOf("SF newer open task") < boardsHtml.indexOf("ExamDE open task"));

    // Filtering by ExamDE hides Software Factory tasks and updates column counts
    sandbox.selectBoardProject("examde");
    const filteredHtml = getEl("boards").innerHTML;
    assert.match(filteredHtml, /ExamDE open task/);
    assert.match(filteredHtml, /ExamDE active task/);
    assert.doesNotMatch(filteredHtml, /SF newer open task/);

    // Empty boards still show the merged column grid without project filter pills
    sandbox.render({
      ...state,
      projects: [
        {
          id: "4",
          identifier: "examde",
          name: "ExamDE",
          url: "http://op.local/projects/examde",
          boards: [
            {
              id: "11",
              name: "ExamDE Board",
              url: "http://op.local/projects/examde/boards/11",
              columns: [
                { name: "open", statusId: "1", isClosed: false, items: [] },
                { name: "in-progress", statusId: "7", isClosed: false, items: [] },
              ],
            },
          ],
        },
      ],
    });
    const emptyBoardsHtml = getEl("boards").innerHTML;
    assert.match(emptyBoardsHtml, /All OpenProject Boards/);
    assert.match(emptyBoardsHtml, /board-col-title">open</);
    assert.doesNotMatch(emptyBoardsHtml, /class="board-filters"/);
  });

  it("includes current OpenProject user in live state and renders it next to the OpenProject header link", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-live-op-user-"));
    try {
      const base = "http://op.local";
      const fetchFn = async (url) => {
        if (url === `${base}/api/v3/users/me`) {
          return {
            ok: true,
            status: 200,
            async json() {
              return { id: 5, login: "gefolgwar", name: "gefolgwar" };
            },
          };
        }
        if (url === `${base}/api/v3/projects?pageSize=100`) {
          return { ok: true, status: 200, async json() { return { _embedded: { elements: [] } }; } };
        }
        return { ok: false, status: 404, async json() { return {}; } };
      };

      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "secret" },
        stateDir: dir,
        fetch: fetchFn,
        exec: async () => ({ exitCode: 1, stdout: "", stderr: "unavailable" }),
        detectModels: false,
      });

      assert.deepEqual(state.openproject.user, {
        id: "5",
        login: "gefolgwar",
        name: "gefolgwar",
      });

      const html = renderDashboardHtml();
      assert.match(html, /id="op-user"[^>]*><\/span>\s*<a id="op-link"/);

      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const sandbox = {
        document: { getElementById: getEl },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);

      sandbox.render(state);
      assert.equal(getEl("op-user").textContent, "OpenProject user:gefolgwar");

      sandbox.render({
        ...state,
        openproject: { ok: false, baseUrl: base, user: null, error: "offline" },
      });
      assert.equal(getEl("op-user").textContent, "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renders all panels continuously and always lists potential Seniors in any Herdr space with models and status", () => {
    const html = renderDashboardHtml();
    assert.doesNotMatch(html, /id="empty-state"/);
    assert.match(html, /id="live-content">/);
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch);
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) {
        elements.set(id, { innerHTML: "", textContent: "", className: "", href: "", hidden: false });
      }
      return elements.get(id);
    };
    const sandbox = {
      document: { getElementById: getEl },
      setInterval: () => {},
      fetch: async () => ({ json: async () => ({}) }),
      Date,
    };
    vm.runInNewContext(scriptMatch[1], sandbox);
    const state = {
      active: false,
      generatedAt: "2026-01-01T00:00:00.000Z",
      openproject: { ok: true, baseUrl: "http://op.local", user: null, error: null },
      runs: [],
      agents: [
        {
          paneId: "wX:p2",
          tabLabel: "Claude Code",
          harness: "claude",
          model: "claude-sonnet-4",
          status: "idle",
          workspaceLabel: "software-factory",
          factorySkillUsed: false,
          providerPause: null,
          assignment: null,
        },
        {
          paneId: "wX:p7",
          tabLabel: "OC | Senior",
          harness: "opencode",
          model: "deepseek-v4.1-flash",
          status: "working",
          workspaceLabel: "software-factory",
          factorySkillUsed: true,
          providerPause: null,
          assignment: null,
        },
        {
          paneId: "w0:p1",
          tabLabel: "Visualisation",
          harness: "claude",
          model: "aistudio/gemini-4-hydrogen",
          status: "working",
          workspaceLabel: "software-factory-visualisation",
          factorySkillUsed: true,
          providerPause: null,
          assignment: null,
        },
      ],
      projects: [
        {
          identifier: "examde",
          name: "ExamDE",
          url: "http://op.local/projects/examde",
          boards: [],
          workPackages: [],
          openTasks: [],
          runs: [],
        },
      ],
      specPipelines: [],
      warnings: [],
    };
    sandbox.render(state);

    assert.match(getEl("summary").innerHTML, /Specs/);
    assert.match(getEl("boards").innerHTML, /No OpenProject boards\./);
    assert.match(getEl("projects").innerHTML, /ExamDE/);
    assert.match(getEl("projects").innerHTML, /No open tasks/);
    const inspector = getEl("inspector").innerHTML;
    assert.match(inspector, /SENIOR/);
    assert.match(inspector, /Agents in any Herdr space/);
    assert.match(inspector, /Senior is running in software-factory\./);
    assert.match(inspector, /Senior is running in software-factory-visualisation\./);
    assert.match(inspector, /2 active Senior\(s\)/);
    assert.match(inspector, /wX:p7/);
    assert.match(inspector, /deepseek-v4\.1-flash/);
    assert.match(inspector, /active Senior/);
    assert.match(inspector, /wX:p2/);
    assert.match(inspector, /claude-sonnet-4/);
    assert.match(inspector, /potential Senior/);
    assert.match(inspector, />running</);
    assert.match(inspector, />idle</);
    assert.match(inspector, /w0:p1/);
    assert.match(inspector, /gemini-4-hydrogen/);

    // Each active Senior owns its own universe (one black hole per Senior tab).
    const universes = sandbox.seniorUniverses(state);
    assert.equal(universes.length, 2);
    assert.deepEqual(universes.map((u) => u.senior.paneId), ["wX:p7", "w0:p1"]);
    sandbox.selectSenior("w0:p1");
    sandbox.render(state);
    const selectedInspector = getEl("inspector").innerHTML;
    assert.match(selectedInspector, /SENIOR · w0:p1/);
    assert.doesNotMatch(selectedInspector, /SENIOR · wX:p7/);
    sandbox.selectSenior(null);

    sandbox.render({ ...state, agents: [], projects: [], warnings: ["Offline warning"] });
    assert.match(getEl("warnings").innerHTML, /Offline warning/);
    assert.match(getEl("boards").innerHTML, /No OpenProject boards\./);
    assert.match(getEl("projects").innerHTML, /No OpenProject projects\./);
    const emptyInspector = getEl("inspector").innerHTML;
    assert.match(emptyInspector, /SENIOR/);
    assert.match(emptyInspector, /No Senior is running\. Write \/factory in any pane of any Herdr space/);
    assert.match(emptyInspector, /No agents in any Herdr space/);
  });

  it("detects /factory skill invocations in OpenCode session parts", () => {
    assert.equal(
      detectFactorySkillInOpenCodeParts([
        {
          type: "tool",
          data: JSON.stringify({
            type: "tool",
            name: "skill",
            state: { status: "completed", input: { id: "factory" } },
          }),
        },
      ]),
      true
    );
    assert.equal(
      detectFactorySkillInOpenCodeParts([
        {
          type: "tool",
          data: JSON.stringify({
            type: "tool",
            name: "skill",
            state: { status: "completed", input: { name: "software-factory:factory" } },
          }),
        },
      ]),
      true
    );
    assert.equal(
      detectFactorySkillInOpenCodeParts([
        {
          type: "tool",
          data: JSON.stringify({
            type: "tool",
            name: "shell",
            state: { status: "completed", input: { command: "echo /factory" } },
          }),
        },
      ]),
      false
    );
  });

  it("detects OpenCode orchestrator from opencode.db, reconciles active publish-plan runs, and excludes finished runs from active executors", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-oc-orch-"));
    const homeDir = mkdtempSync(path.join(tmpdir(), "sf-live-oc-home-"));
    const repoCwd = path.join(dir, "ExamDE");
    mkdirSync(repoCwd, { recursive: true });
    try {
      const ocDataDir = path.join(homeDir, ".local", "share", "opencode");
      mkdirSync(ocDataDir, { recursive: true });
      const db = new DatabaseSync(path.join(ocDataDir, "opencode.db"));
      db.exec(`
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_updated INTEGER);
        CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT, time_created INTEGER);
      `);
      db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)").run(
        "ses-orch",
        repoCwd.replace(/\\/g, "/"),
        "Manual apply button for audio results",
        2000
      );
      db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)").run(
        "m1",
        "ses-orch",
        0,
        "tool",
        JSON.stringify({
          type: "tool",
          name: "skill",
          state: { status: "completed", input: { id: "factory" } },
        }),
        2000
      );
      db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?)").run(
        "ses-worker",
        repoCwd.replace(/\\/g, "/"),
        "Implement ticket #484",
        2100
      );
      db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)").run(
        "m2",
        "ses-worker",
        0,
        "tool",
        JSON.stringify({
          type: "tool",
          name: "shell",
          state: { status: "completed", input: { command: "gh issue view 484" } },
        }),
        2100
      );
      db.close();

      // Historical finished run on the same orchestrator pane (OP#46 -> #460)
      const oldRun = createRunJournal({
        runId: "sf-old-done",
        base: { project: "examde", mode: "fix", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await oldRun.emit({
        stage: "review",
        state: "done",
        spec: { number: 460, title: "Old closed fix", url: "http://gh/460" },
        opKey: "OP#46",
      });
      const oldFinalize = createRunJournal({
        runId: "sf-old-finalize",
        base: { project: "examde", mode: "fix", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T01:00:00.000Z"),
      });
      await oldFinalize.emit({
        stage: "done",
        state: "done",
        opKey: "OP#46",
        detail: "Spec closed and OpenProject marked done",
      });

      // Current active run published via publish-plan (stage: "plan", state: "done" with open tasks)
      const activeRun = createRunJournal({
        runId: "sf-active-plan",
        base: { project: "examde", mode: "feat", orchestrator: { paneId: "wK:p1", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T02:00:00.000Z"),
      });
      await activeRun.emit({
        stage: "plan",
        state: "done",
        spec: { number: 482, title: "Manual apply action", url: "http://gh/482" },
        opKey: "OP#66",
        detail: "Published spec and 1 ticket(s)",
      });
      await activeRun.emit({
        stage: "plan",
        spec: { number: 482, title: "Manual apply action", url: "http://gh/482" },
        task: { id: "apply-btn", issueNumber: 484, title: "Add apply button", url: "http://gh/484", opKey: "OP#68" },
        state: "queued",
        detail: "Ticket is ready in the frontier",
      });

      const state = await buildLiveState({
        env: { USERPROFILE: homeDir, HOME: homeDir },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd !== "herdr") throw new Error(`Unexpected command: ${cmd}`);
          if (args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      {
                        pane_id: "wK:p1",
                        tab_id: "wK:t1",
                        agent: "opencode",
                        agent_status: "working",
                        workspace_id: "wK",
                        cwd: repoCwd,
                        terminal_title_stripped: "OC | Manual apply button for au…",
                      },
                      {
                        pane_id: "wK:p3",
                        tab_id: "wK:t3",
                        agent: "opencode",
                        agent_status: "working",
                        workspace_id: "wK",
                        cwd: repoCwd,
                        terminal_title_stripped: "OC | Implement ticket #484",
                      },
                      {
                        pane_id: "wK:p4",
                        tab_id: "wK:t4",
                        agent: "opencode",
                        agent_status: "idle",
                        workspace_id: "wK",
                        cwd: repoCwd,
                        terminal_title_stripped: "OpenCode",
                      },
                    ],
                    workspaces: [{ workspace_id: "wK", label: "ExamDE" }],
                    tabs: [
                      { tab_id: "wK:t1", label: "1o" },
                      { tab_id: "wK:t3", label: "2o" },
                      { tab_id: "wK:t4", label: "3o" },
                    ],
                  },
                },
              }),
            };
          }
          throw new Error(`Unexpected herdr args: ${args.join(" ")}`);
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
        detectModels: false,
      });

      const orch = state.agents.find((a) => a.paneId === "wK:p1");
      const worker = state.agents.find((a) => a.paneId === "wK:p3");
      const resetPane = state.agents.find((a) => a.paneId === "wK:p4");
      assert.equal(orch.factorySkillUsed, true);
      assert.equal(orch.role, "orchestrator");
      assert.equal(orch.orchestratingRunId, "sf-active-plan");
      assert.equal(worker.factorySkillUsed, false);
      assert.equal(worker.role, "worker");
      assert.equal(resetPane.factorySkillUsed, false);
      assert.equal(resetPane.role, "worker");

      const planRun = state.runs.find((r) => r.runId === "sf-active-plan");
      const finalizeRun = state.runs.find((r) => r.runId === "sf-old-finalize");
      assert.equal(planRun.state, "running");
      assert.equal(finalizeRun.spec?.number, 460);

      // Verify dashboard rendering: wK:p1 is the orchestrator (sun) for #482 with
      // wK:p3 as its assigned worker, and finished #460 (OP#46) is not an active spec.
      const html = renderDashboardHtml();
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const sandbox = {
        document: { getElementById: getEl },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);
      sandbox.render(state);

      sandbox.selectSpec("gh:482");
      const agentsHtml = getEl("inspector").innerHTML;
      assert.match(agentsHtml, /Spec #482/);
      assert.match(agentsHtml, /Manual apply action/);
      assert.match(agentsHtml, /orchestrator/);
      assert.match(agentsHtml, /#484/);
      assert.doesNotMatch(agentsHtml, /Old closed fix/);
      assert.doesNotMatch(agentsHtml, /OP#46/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it("resolves spec pipeline stages accurately across explore, grilling, spec, to-tickets, implement, verify, review, docs, finalize, and done", () => {
    const baseSpec = { number: 482, title: "Manual apply action", url: "https://github.com/org/examde/issues/482", labels: ["spec", "feat"], closed: false };

    assert.deepEqual(
      PIPELINE_STAGES.map((s) => s.label),
      [
        "explore",
        "grilling",
        "spec",
        "to-tickets",
        "implement",
        "verify",
        "review",
        "docs",
        "finalize + graphify . update",
        "done",
      ]
    );
    assert.deepEqual(
      PIPELINE_STAGES.find((s) => s.id === "review").subStages.map((s) => s.id),
      ["code-review", "improve-codebase-architecture", "security"]
    );

    const explore = resolveSpecPipeline({ spec: baseSpec, children: [], run: { stage: "explore", state: "running" } });
    assert.equal(explore.currentStage, "explore");
    assert.equal(explore.stages.length, PIPELINE_STAGES.length);

    const exploreLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "explore", "ready-for-agent"] },
      children: [],
    });
    assert.equal(exploreLabelOnly.currentStage, "explore");

    const grillingLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "grilling", "ready-for-agent"] },
      children: [],
    });
    assert.equal(grillingLabelOnly.currentStage, "grilling");
    assert.equal(grillingLabelOnly.stages.find((s) => s.id === "explore").status, "done");

    const specReadyLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "spec-ready", "ready-for-agent"] },
      children: [],
    });
    assert.equal(specReadyLabelOnly.currentStage, "spec");
    assert.equal(specReadyLabelOnly.stages.find((s) => s.id === "grilling").status, "done");

    const reviewLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "approved", "review"] },
      children: [{ number: 483, title: "Slice 1", isOpen: false, labels: ["task"] }],
    });
    assert.equal(reviewLabelOnly.currentStage, "review");

    const docsLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "approved", "docs"] },
      children: [{ number: 483, title: "Slice 1", isOpen: false, labels: ["task"] }],
    });
    assert.equal(docsLabelOnly.currentStage, "docs");

    const finalizeLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "approved", "finalize"] },
      children: [{ number: 483, title: "Slice 1", isOpen: false, labels: ["task"] }],
    });
    assert.equal(finalizeLabelOnly.currentStage, "finalize");

    const grilling = resolveSpecPipeline({ spec: baseSpec, children: [], run: { stage: "grilling", state: "running" } });
    assert.equal(grilling.currentStage, "grilling");
    assert.equal(grilling.stages.find((s) => s.id === "explore").status, "done");

    const specStage = resolveSpecPipeline({ spec: baseSpec, children: [], run: { stage: "spec", state: "running" } });
    assert.equal(specStage.currentStage, "spec");

    const toTickets = resolveSpecPipeline({ spec: baseSpec, children: [] });
    assert.equal(toTickets.currentStage, "to-tickets");

    const toTicketsLabelOnly = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "to-tickets", "ready-for-agent"] },
      children: [],
    });
    assert.equal(toTicketsLabelOnly.currentStage, "to-tickets");

    const legacyDecomposeLabel = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "decompose", "ready-for-agent"] },
      children: [],
    });
    assert.equal(legacyDecomposeLabel.currentStage, "to-tickets");

    const implement = resolveSpecPipeline({
      spec: { ...baseSpec, labels: ["spec", "feat", "approved"] },
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 484, title: "Slice 2", isOpen: true, labels: ["task"] },
      ],
    });
    assert.equal(implement.currentStage, "implement");
    assert.equal(implement.stages.find((s) => s.id === "implement").meta, "1/2");

    const verify = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 484, title: "Slice 2", isOpen: false, labels: ["task"] },
      ],
    });
    assert.equal(verify.currentStage, "verify");
    assert.equal(verify.stages.find((s) => s.id === "implement").status, "done");
    assert.equal(verify.stages.find((s) => s.id === "verify").status, "current");

    const review = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 484, title: "Slice 2", isOpen: false, labels: ["task"] },
        { number: 488, title: "Review finding: handle null", isOpen: true, labels: ["factory:review"] },
      ],
    });
    assert.equal(review.currentStage, "review");
    assert.equal(review.stages.find((s) => s.id === "implement").status, "done");
    assert.equal(review.stages.find((s) => s.id === "implement").meta, "2/2");
    assert.equal(review.stages.find((s) => s.id === "verify").status, "done");
    assert.equal(review.stages.find((s) => s.id === "review").status, "current");
    assert.equal(review.stages.find((s) => s.id === "review").meta, "code-review: 1 open");
    assert.equal(review.stages.find((s) => s.id === "docs").status, "pending");
    assert.equal(review.activeFindings.length, 1);
    assert.equal(review.activeFindings[0].number, 488);

    const afterCodeReview = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 488, title: "Review finding: handle null", isOpen: false, labels: ["factory:review"] },
      ],
    });
    assert.equal(afterCodeReview.currentStage, "review");
    assert.equal(afterCodeReview.stages.find((s) => s.id === "review").status, "current");
    assert.equal(afterCodeReview.stages.find((s) => s.id === "review").meta, "1 fixed");

    const openLoopSpecParent = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        {
          number: 490,
          title: "loop-spec: Deepen live state aggregator",
          isOpen: true,
          labels: ["spec", "loop-spec", "factory:architecture"],
        },
      ],
    });
    assert.equal(openLoopSpecParent.currentStage, "review");
    assert.equal(openLoopSpecParent.counts.loopSpecOpen, 1);
    assert.equal(openLoopSpecParent.stages.find((s) => s.id === "review").meta, "loop-spec: 1 open");
    assert.equal(openLoopSpecParent.activeFindings[0].number, 490);
    assert.equal(openLoopSpecParent.activeFindings[0].kind, "loop-spec");
    assert.equal(openLoopSpecParent.branch.direction, "loop");
    assert.equal(openLoopSpecParent.branch.loopStatus, "active");
    assert.equal(openLoopSpecParent.branch.forwardStatus, "paused");
    assert.equal(openLoopSpecParent.branch.activeLoopSpecs[0].number, 490);
    assert.deepEqual(
      openLoopSpecParent.stages.find((s) => s.id === "review").subStages.map((s) => [s.id, s.status]),
      [
        ["code-review", "done"],
        ["improve-codebase-architecture", "current"],
        ["security", "pending"],
      ]
    );

    const loopedThenStraight = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 490, title: "loop-spec: Deepen live state aggregator", isOpen: false, labels: ["spec", "loop-spec", "factory:architecture"] },
        { number: 489, title: "Security finding: sanitize", isOpen: false, labels: ["factory:security"] },
      ],
    });
    assert.equal(loopedThenStraight.currentStage, "docs");
    assert.equal(loopedThenStraight.branch.direction, "straight");
    assert.equal(loopedThenStraight.branch.loopStatus, "done");
    assert.equal(loopedThenStraight.branch.forwardStatus, "taken");
    assert.equal(loopedThenStraight.branch.closedLoopCount, 1);

    const straightWithoutLoop = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 489, title: "Security finding: sanitize", isOpen: false, labels: ["factory:security"] },
      ],
    });
    assert.equal(straightWithoutLoop.currentStage, "docs");
    assert.equal(straightWithoutLoop.branch.direction, "straight");
    assert.equal(straightWithoutLoop.branch.loopStatus, "skipped");
    assert.equal(straightWithoutLoop.branch.forwardStatus, "taken");

    const loopSpecOwn = resolveSpecPipeline({
      spec: {
        number: 490,
        title: "loop-spec: Deepen live state aggregator",
        labels: ["spec", "loop-spec", "factory:architecture"],
        isLoopSpec: true,
        loopParentNumber: 482,
        loopDepth: 1,
        closed: false,
      },
      children: [],
      run: { stage: "grilling", state: "running" },
    });
    assert.equal(loopSpecOwn.spec.isLoopSpec, true);
    assert.equal(loopSpecOwn.spec.loopParentNumber, 482);
    assert.equal(loopSpecOwn.spec.loopDepth, 1);
    assert.equal(loopSpecOwn.currentStage, "grilling");

    const securityBlocked = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 489, title: "Security finding: sanitize", isOpen: true, labels: ["factory:security"], readyForHuman: true },
      ],
    });
    assert.equal(securityBlocked.currentStage, "review");
    assert.equal(securityBlocked.blocked, true);
    assert.equal(securityBlocked.stages.find((s) => s.id === "review").status, "blocked");
    assert.equal(securityBlocked.stages.find((s) => s.id === "review").meta, "sec: 1 open");

    const docs = resolveSpecPipeline({
      spec: baseSpec,
      children: [
        { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
        { number: 489, title: "Security finding: sanitize", isOpen: false, labels: ["factory:security"] },
      ],
    });
    assert.equal(docs.currentStage, "docs");
    assert.equal(docs.stages.find((s) => s.id === "review").status, "done");
    assert.equal(docs.stages.find((s) => s.id === "docs").status, "current");

    const finalize = resolveSpecPipeline({
      spec: baseSpec,
      children: [{ number: 483, title: "Slice 1", isOpen: false, labels: ["task"] }],
      run: { stage: "finalize", state: "running", detail: "Finalizing & graphify update" },
    });
    assert.equal(finalize.currentStage, "finalize");
    assert.equal(finalize.stages.find((s) => s.id === "docs").status, "done");

    const done = resolveSpecPipeline({
      spec: { ...baseSpec, closed: true },
      children: [{ number: 483, title: "Slice 1", isOpen: false, labels: ["task"] }],
    });
    assert.equal(done.currentStage, "done");
    assert.ok(done.stages.every((s) => s.status === "done"));
  });

  it("aggregates spec pipelines in buildLiveState and renders the planetary inspector above OpenProject boards", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-spec-pipeline-"));
    try {
      const base = "http://op.local";
      const wpFilters = encodeURIComponent(JSON.stringify([{ status: { operator: "*", values: [] } }]));
      const wpSort = encodeURIComponent(JSON.stringify([["id", "desc"]]));
      const responses = new Map([
        [`${base}/api/v3/projects?pageSize=100`, { _embedded: { elements: [{ id: 1, identifier: "examde", name: "ExamDE" }] } }],
        [`${base}/api/v3/users/me`, { id: 1, login: "gefolgwar", name: "Gefolgwar" }],
        [`${base}/api/v3/grids?pageSize=100`, { _embedded: { elements: [] } }],
        [`${base}/api/v3/statuses`, { _embedded: { elements: [] } }],
        [
          `${base}/api/v3/projects/1/work_packages?pageSize=100&filters=${wpFilters}&sortBy=${wpSort}`,
          {
            _embedded: {
              elements: [
                {
                  id: 66,
                  subject: "[#482] Manual apply action",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/482" },
                  _links: { status: { title: "In progress" }, type: { title: "Feature" } },
                },
                {
                  id: 67,
                  subject: "[#483] Implement backend handler",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/483" },
                  _links: {
                    status: { title: "Closed" },
                    type: { title: "Task" },
                    parent: { href: "/api/v3/work_packages/66" },
                  },
                },
                {
                  id: 68,
                  subject: "[#484] Implement UI button",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/484" },
                  _links: {
                    status: { title: "Closed" },
                    type: { title: "Task" },
                    parent: { href: "/api/v3/work_packages/66" },
                  },
                },
                {
                  id: 70,
                  subject: "[#488] Fix edge case from code review",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/ExamDE/issues/488" },
                  _links: {
                    status: { title: "New" },
                    type: { title: "Task" },
                    parent: { href: "/api/v3/work_packages/66" },
                  },
                },
              ],
            },
          },
        ],
      ]);

      await seedActiveOrchestratorRun(dir);
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "tok" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({ result: { snapshot: { agents: [activeOrchestratorAgent()], workspaces: [] } } }),
            };
          }
          if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                data: {
                  repository: {
                    nameWithOwner: "Gefolgwar/ExamDE",
                    url: "https://github.com/Gefolgwar/ExamDE",
                    openIssues: {
                      totalCount: 2,
                      nodes: [
                        {
                          number: 482,
                          title: "Manual apply action",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/482",
                          body: "- Mode: `feat`",
                          labels: { nodes: [{ name: "spec" }, { name: "feat" }, { name: "approved" }] },
                          parent: null,
                          blockedBy: { nodes: [] },
                        },
                        {
                          number: 488,
                          title: "Fix edge case from code review",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/488",
                          body: "",
                          labels: { nodes: [{ name: "factory:review" }, { name: "ready-for-agent" }] },
                          parent: { number: 482, title: "Manual apply action", state: "OPEN", url: "https://github.com/Gefolgwar/ExamDE/issues/482" },
                          blockedBy: { nodes: [] },
                        },
                      ],
                    },
                    closedIssues: { totalCount: 2 },
                    openPrs: { totalCount: 0 },
                    mergedPrs: { totalCount: 0 },
                    i483: {
                      number: 483,
                      title: "Implement backend handler",
                      state: "CLOSED",
                      url: "https://github.com/Gefolgwar/ExamDE/issues/483",
                      body: "",
                      labels: { nodes: [{ name: "task" }] },
                      parent: { number: 482, title: "Manual apply action", state: "OPEN", url: "https://github.com/Gefolgwar/ExamDE/issues/482" },
                      blockedBy: { nodes: [] },
                    },
                    i484: {
                      number: 484,
                      title: "Implement UI button",
                      state: "CLOSED",
                      url: "https://github.com/Gefolgwar/ExamDE/issues/484",
                      body: "",
                      labels: { nodes: [{ name: "task" }] },
                      parent: { number: 482, title: "Manual apply action", state: "OPEN", url: "https://github.com/Gefolgwar/ExamDE/issues/482" },
                      blockedBy: { nodes: [] },
                    },
                  },
                },
              }),
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url) => {
          const data = responses.get(String(url));
          if (!data) return { ok: false, status: 404, json: async () => ({}) };
          return { ok: true, status: 200, json: async () => data };
        },
        detectModels: false,
      });

      assert.equal(state.pipelineStages.length, PIPELINE_STAGES.length);
      assert.equal(state.specPipelines.length, 1);
      const item = state.specPipelines[0];
      assert.equal(item.spec.number, 482);
      assert.equal(item.spec.opKey, "OP#66");
      assert.equal(item.currentStage, "review");
      assert.equal(item.counts.implTotal, 2);
      assert.equal(item.counts.implClosed, 2);
      assert.equal(item.counts.reviewOpen, 1);
      assert.equal(item.activeFindings[0].number, 488);

      const html = renderDashboardHtml();
      const inspectorIdx = html.indexOf('id="inspector"');
      const boardsIdx = html.indexOf('id="boards"');
      assert.ok(inspectorIdx > 0 && boardsIdx > inspectorIdx, "Planetary inspector must appear above OpenProject boards");
      assert.doesNotMatch(html, /id="spec-pipeline"/);

      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const sandbox = {
        document: { getElementById: getEl },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);
      sandbox.render(state);
      sandbox.selectSpec("gh:482");
      sandbox.render(state);

      const pipelineHtml = getEl("inspector").innerHTML;
      assert.match(pipelineHtml, /Spec #482/);
      assert.match(pipelineHtml, /Manual apply action/);
      assert.match(pipelineHtml, /<a class="wp-link" href="https:\/\/github\.com\/Gefolgwar\/ExamDE\/issues\/482" target="_blank" rel="noreferrer">#482 Manual apply action<\/a>/);
      assert.match(pipelineHtml, /OP#66/);
      assert.match(pipelineHtml, /data-stage="explore" data-status="done"/);
      assert.match(pipelineHtml, /data-stage="grilling" data-status="done"/);
      assert.match(pipelineHtml, /data-stage="spec" data-status="done"/);
      assert.match(pipelineHtml, /data-stage="to-tickets" data-status="done"/);
      assert.match(pipelineHtml, /data-stage="implement" data-status="done"/);
      assert.match(pipelineHtml, /data-stage="verify" data-status="done"/);
      assert.match(pipelineHtml, /data-stage="review" data-status="current"/);
      assert.match(pipelineHtml, /data-stage="docs" data-status="pending"/);
      assert.match(pipelineHtml, /data-stage="finalize" data-status="pending"/);
      assert.match(pipelineHtml, /#488/);

      // Render a spec currently branched into a loop-spec and verify the inspector
      // still shows the parent stage while the loop-spec planet exists in state.
      sandbox.render({
        ...state,
        specPipelines: [
          resolveSpecPipeline({
            project: { id: 1, identifier: "examde", name: "examde", url: "https://op.example.test/projects/examde" },
            spec: { number: 482, title: "Manual apply action", labels: ["spec", "feat"], closed: false },
            children: [
              { number: 483, title: "Slice 1", isOpen: false, labels: ["task"] },
              { number: 490, title: "loop-spec: Deepen module", isOpen: true, labels: ["spec", "loop-spec", "factory:architecture"] },
            ],
          }),
        ],
      });
      const loopHtml = getEl("inspector").innerHTML;
      assert.match(loopHtml, /Manual apply action/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows orbital herdr space boxes only for specs with a dispatched Orchestrator", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-orbital-orch-"));
    try {
      const base = "http://op.local";
      const journal = createRunJournal({
        runId: "sf-orbital-orch",
        base: { project: "examde", repo: "Gefolgwar/ExamDE", mode: "fix", orchestrator: { paneId: "wK:p5", workspaceId: "wK" } },
        dir,
        now: () => new Date("2026-01-01T00:00:00.000Z"),
      });
      await journal.emit({
        stage: "review",
        state: "running",
        spec: { number: 460, title: "Fix: Restore tests", url: "https://github.com/Gefolgwar/ExamDE/issues/460" },
      });

      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "tok" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      { pane_id: "wK:p5", tab_id: "wK:t5", agent: "opencode", agent_status: "working", workspace_id: "wK", terminal_title_stripped: "OC | Resume #460" },
                      { pane_id: "w11:p1", tab_id: "w11:t1", agent: "opencode", agent_status: "idle", workspace_id: "w11", terminal_title_stripped: "OC | Senior" },
                    ],
                    tabs: [
                      { tab_id: "wK:t5", workspace_id: "wK", label: "orchestrator-spec-460" },
                      { tab_id: "w11:t1", workspace_id: "w11", label: "1" },
                    ],
                    workspaces: [
                      { workspace_id: "wK", label: "ExamDE" },
                      { workspace_id: "w11", label: "sf-tests" },
                    ],
                  },
                },
              }),
            };
          }
          if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                data: {
                  repository: {
                    nameWithOwner: "Gefolgwar/ExamDE",
                    url: "https://github.com/Gefolgwar/ExamDE",
                    openIssues: {
                      totalCount: 2,
                      nodes: [
                        {
                          number: 460,
                          title: "Fix: Restore tests",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/460",
                          body: "- Mode: `fix`",
                          labels: { nodes: [{ name: "spec" }, { name: "fix" }, { name: "review" }] },
                          parent: null,
                          blockedBy: { nodes: [] },
                        },
                        {
                          number: 670,
                          title: "Drafted spec without an Orchestrator",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/ExamDE/issues/670",
                          body: "- Mode: `feat`",
                          labels: { nodes: [{ name: "spec" }, { name: "feat" }, { name: "explore" }] },
                          parent: null,
                          blockedBy: { nodes: [] },
                        },
                      ],
                    },
                    closedIssues: { totalCount: 0 },
                    openPrs: { totalCount: 0 },
                    mergedPrs: { totalCount: 0 },
                  },
                },
              }),
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url) => {
          if (String(url).includes("/api/v3/projects?pageSize=100")) {
            return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [{ id: 4, identifier: "examde", name: "ExamDE" }] } }) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
        detectModels: false,
      });

      const spec460 = state.specPipelines.find((p) => p.spec.number === 460);
      const spec670 = state.specPipelines.find((p) => p.spec.number === 670);
      assert.ok(spec460, "expected spec #460 in specPipelines");
      assert.ok(spec670, "expected open spec #670 in specPipelines");
      assert.equal(spec460.orchestrator.paneId, "wK:p5");
      assert.equal(spec670.orchestrator, null);

      const html = renderDashboardHtml();
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const sandbox = {
        document: { getElementById: getEl },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);

      const roots = sandbox.rootRuns(state);
      assert.equal(roots.length, 1);
      assert.equal(roots[0].number, 460);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("normalizes a loop-spec parent issue to a numeric loopParentNumber", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-loop-parent-"));
    try {
      const base = "http://op.local";
      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "tok" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({ result: { snapshot: { agents: [], workspaces: [] } } }),
            };
          }
          if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                data: {
                  repository: {
                    nameWithOwner: "Gefolgwar/sf-tests",
                    url: "https://github.com/Gefolgwar/sf-tests",
                    openIssues: {
                      totalCount: 2,
                      nodes: [
                        {
                          number: 700,
                          title: "Parent spec",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/sf-tests/issues/700",
                          body: "",
                          labels: { nodes: [{ name: "spec" }, { name: "feat" }, { name: "review" }] },
                          parent: null,
                          blockedBy: { nodes: [] },
                        },
                        {
                          number: 701,
                          title: "loop-spec: Nested architecture loop",
                          state: "OPEN",
                          url: "https://github.com/Gefolgwar/sf-tests/issues/701",
                          body: "",
                          labels: {
                            nodes: [
                              { name: "spec" },
                              { name: "loop-spec" },
                              { name: "factory:architecture" },
                              { name: "explore" },
                            ],
                          },
                          parent: {
                            number: 700,
                            title: "Parent spec",
                            state: "OPEN",
                            url: "https://github.com/Gefolgwar/sf-tests/issues/700",
                          },
                          blockedBy: { nodes: [] },
                        },
                      ],
                    },
                    closedIssues: { totalCount: 0 },
                    openPrs: { totalCount: 0 },
                    mergedPrs: { totalCount: 0 },
                  },
                },
              }),
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url) => {
          const u = String(url);
          if (u.includes("/api/v3/projects?pageSize=100")) {
            return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [{ id: 5, identifier: "sf-tests", name: "SF Tests" }] } }) };
          }
          if (u.includes("/api/v3/users/me")) return { ok: true, status: 200, json: async () => ({ id: 5, login: "tester" }) };
          if (u.includes("/api/v3/grids?pageSize=100")) return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
          if (u.includes("/api/v3/statuses")) return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
          if (u.includes("/work_packages?pageSize=100&filters=")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                _embedded: {
                  elements: [
                    {
                      id: 254,
                      subject: "[#3] Existing spec",
                      description: { raw: "GitHub: https://github.com/Gefolgwar/sf-tests/issues/3" },
                      _links: { status: { title: "Closed" }, type: { title: "Feature" } },
                    },
                  ],
                },
              }),
            };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
        detectModels: false,
      });

      const parent = state.specPipelines.find((p) => p.spec.number === 700);
      const loop = state.specPipelines.find((p) => p.spec.number === 701);
      assert.ok(parent && loop, "expected parent spec and loop-spec pipelines");
      assert.equal(loop.spec.isLoopSpec, true);
      assert.equal(loop.spec.loopParentNumber, 700);
      assert.equal(loop.spec.loopDepth, 1);
      assert.equal(parent.counts.loopSpecOpen, 1);
      assert.equal(parent.branch.direction, "loop");
      assert.equal(loop.project.identifier, "sf-tests");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps closed loop-specs as persisted mini-planets with moon tasks", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-live-closed-loops-"));
    try {
      const base = "http://op.local";
      const issue = (number, title, state, labels, parent = null) => ({
        number,
        title,
        state,
        url: `https://github.com/Gefolgwar/sf-tests/issues/${number}`,
        body: "",
        labels: { nodes: labels.map((name) => ({ name })) },
        parent,
        blockedBy: { nodes: [] },
      });
      const parentIssue = issue(900, "Parent spec", "OPEN", ["spec", "feat", "review"]);
      const openLoop = issue(901, "loop-spec: Open architecture loop", "OPEN", ["spec", "loop-spec", "factory:architecture", "explore", "ready-for-agent"], {
        number: 900,
        title: "Parent spec",
        state: "OPEN",
        url: "https://github.com/Gefolgwar/sf-tests/issues/900",
      });
      const openLoopTaskClosed = issue(902, "Closed task under open loop", "CLOSED", ["task"]);
      const openLoopTaskOpen = issue(903, "Open task under open loop", "OPEN", ["task"], {
        number: 901,
        title: "loop-spec: Open architecture loop",
        state: "OPEN",
        url: "https://github.com/Gefolgwar/sf-tests/issues/901",
      });
      const closedLoop = issue(910, "loop-spec: Completed architecture loop", "CLOSED", ["spec", "loop-spec", "factory:architecture"], {
        number: 900,
        title: "Parent spec",
        state: "OPEN",
        url: "https://github.com/Gefolgwar/sf-tests/issues/900",
      });
      const closedMainTask = issue(904, "Closed ticket under parent spec", "CLOSED", ["task"], {
        number: 900,
        title: "Parent spec",
        state: "OPEN",
        url: "https://github.com/Gefolgwar/sf-tests/issues/900",
      });

      const state = await buildLiveState({
        env: { OPENPROJECT_BASE_URL: base, OPENPROJECT_API_TOKEN: "tok" },
        stateDir: dir,
        exec: async (cmd, args) => {
          if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                result: {
                  snapshot: {
                    agents: [
                      {
                        pane_id: "wK:p1",
                        tab_id: "wK:t1",
                        agent: "opencode",
                        agent_status: "idle",
                        workspace_id: "wK",
                        terminal_title_stripped: "OC | Orchestrator #900",
                      },
                    ],
                    tabs: [{ tab_id: "wK:t1", workspace_id: "wK", label: "orchestrator-spec-900" }],
                    workspaces: [{ workspace_id: "wK", label: "sf-tests" }],
                  },
                },
              }),
            };
          }
          if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
            return {
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                data: {
                  repository: {
                    nameWithOwner: "Gefolgwar/sf-tests",
                    url: "https://github.com/Gefolgwar/sf-tests",
                    openIssues: {
                      totalCount: 3,
                      nodes: [parentIssue, openLoop, openLoopTaskOpen],
                    },
                    openSpecs: {
                      nodes: [
                        {
                          ...parentIssue,
                          subIssues: { nodes: [closedMainTask, openLoop] },
                        },
                      ],
                    },
                    openLoopSpecs: {
                      nodes: [
                        {
                          ...openLoop,
                          subIssues: { nodes: [openLoopTaskClosed, openLoopTaskOpen] },
                        },
                      ],
                    },
                    closedIssues: { totalCount: 3 },
                    closedLoopSpecs: {
                      nodes: [
                        {
                          ...closedLoop,
                          subIssues: {
                            nodes: [
                              issue(912, "Closed task under closed loop", "CLOSED", ["task"]),
                              issue(913, "Another closed task", "CLOSED", ["task"], {
                                number: 910,
                                title: "loop-spec: Completed architecture loop",
                                state: "CLOSED",
                                url: "https://github.com/Gefolgwar/sf-tests/issues/910",
                              }),
                            ],
                          },
                        },
                      ],
                    },
                    openPrs: { totalCount: 0 },
                    mergedPrs: { totalCount: 0 },
                  },
                },
              }),
            };
          }
          return { exitCode: 1, stdout: "", stderr: "" };
        },
        fetch: async (url) => {
          const u = String(url);
          if (u.includes("/api/v3/projects?pageSize=100")) {
            return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [{ id: 5, identifier: "sf-tests", name: "SF Tests" }] } }) };
          }
          if (u.includes("/api/v3/users/me")) return { ok: true, status: 200, json: async () => ({ id: 5, login: "tester" }) };
          if (u.includes("/api/v3/grids?pageSize=100")) return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
          if (u.includes("/api/v3/statuses")) return { ok: true, status: 200, json: async () => ({ _embedded: { elements: [] } }) };
          if (u.includes("/work_packages?pageSize=100&filters=")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                _embedded: {
                  elements: [
                    {
                      id: 254,
                      subject: "[#3] Existing spec",
                      description: { raw: "GitHub: https://github.com/Gefolgwar/sf-tests/issues/3" },
                      _links: { status: { title: "Closed" }, type: { title: "Feature" } },
                    },
                  ],
                },
              }),
            };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
        detectModels: false,
      });

      const parent = state.specPipelines.find((p) => p.spec.number === 900);
      const openLoopPipeline = state.specPipelines.find((p) => p.spec.number === 901);
      const closedLoopPipeline = state.specPipelines.find((p) => p.spec.number === 910);
      assert.ok(parent && openLoopPipeline && closedLoopPipeline);
      assert.equal(state.specPipelines.length, 3);
      assert.equal(parent.counts.loopSpecOpen, 1);
      assert.equal(parent.counts.loopSpecClosed, 1);
      assert.equal(openLoopPipeline.spec.isLoopSpec, true);
      assert.equal(openLoopPipeline.spec.loopParentNumber, 900);
      assert.equal(openLoopPipeline.currentStage, "implement");
      assert.deepEqual(
        openLoopPipeline.children.map((c) => [c.number, c.isOpen]).sort((a, b) => a[0] - b[0]),
        [[902, false], [903, true]]
      );
      assert.equal(closedLoopPipeline.spec.isLoopSpec, true);
      assert.equal(closedLoopPipeline.spec.loopParentNumber, 900);
      assert.equal(closedLoopPipeline.spec.loopDepth, 1);
      assert.equal(closedLoopPipeline.spec.ghState, "closed");
      assert.equal(closedLoopPipeline.currentStage, "done");
      assert.equal(closedLoopPipeline.blocked, false);
      assert.ok(closedLoopPipeline.stages.every((stage) => stage.status === "done"));
      assert.deepEqual(
        closedLoopPipeline.children.map((c) => [c.number, c.isOpen]).sort((a, b) => a[0] - b[0]),
        [[912, false], [913, false]]
      );

      const html = renderDashboardHtml();
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch);
      const elements = new Map();
      const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
        return elements.get(id);
      };
      const recorded = { fills: [], strokes: [], texts: [] };
      const gradient = { addColorStop() {} };
      const ctx = {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "",
        font: "",
        textAlign: "",
        textBaseline: "",
        globalAlpha: 1,
        setTransform() {},
        clearRect() {},
        createRadialGradient() { return gradient; },
        createLinearGradient() { return gradient; },
        fillRect() {},
        beginPath() { this.path = []; },
        moveTo(x, y) { this.path.push(["move", x, y]); },
        lineTo(x, y) { this.path.push(["line", x, y]); },
        quadraticCurveTo() {},
        closePath() {},
        arc(x, y, r) { this.path.push(["arc", x, y, r]); },
        ellipse() {},
        rect() {},
        roundRect() {},
        stroke() { recorded.strokes.push({ path: this.path.slice(), style: this.strokeStyle, width: this.lineWidth }); },
        fill() { recorded.fills.push({ path: this.path.slice(), style: this.fillStyle }); },
        save() {},
        restore() {},
        translate() {},
        scale() {},
        rotate() {},
        strokeText() {},
        fillText(text) { recorded.texts.push(String(text)); },
        setLineDash() {},
      };
      const canvas = {
        clientWidth: 900,
        clientHeight: 520,
        width: 0,
        height: 0,
        parentElement: null,
        getContext: () => ctx,
      };
      const sandbox = {
        document: { getElementById: (id) => (id === "orbital-canvas" ? canvas : getEl(id)) },
        setInterval: () => {},
        fetch: async () => ({ json: async () => ({}) }),
        Date,
        Math,
      };
      vm.runInNewContext(scriptMatch[1], sandbox);

      const roots = [...sandbox.rootRuns(state)];
      assert.deepEqual(roots.map((r) => r.number), [900]);
      const loops = [...sandbox.loopRuns(state)];
      assert.deepEqual(
        loops.map((l) => [l.number, l.status]).sort((a, b) => a[0] - b[0]),
        [[901, "running"], [910, "done"]]
      );
      assert.equal(loops.find((l) => l.number === 910).color, "#34D399");
      const closedLoopEntry = loops.find((l) => l.number === 910);
      const openLoopEntry = loops.find((l) => l.number === 901);
      const closedMoonTasks = [...sandbox.taskListForRun(state, closedLoopEntry.run, closedLoopEntry.pipeline)];
      assert.deepEqual(closedMoonTasks.map((t) => [t.issueNumber, t.state, t.ghState]), [[912, "done", "closed"], [913, "done", "closed"]]);
      const openMoonTasks = [...sandbox.taskListForRun(state, openLoopEntry.run, openLoopEntry.pipeline)];
      assert.deepEqual(openMoonTasks.map((t) => [t.issueNumber, t.ghState]), [[902, "closed"], [903, "open"]]);
      const rootMoonTasks = [...sandbox.taskListForRun(state, roots[0].run, roots[0].pipeline)];
      assert.deepEqual(rootMoonTasks.map((t) => [t.issueNumber, t.state, t.ghState]), [[904, "done", "closed"]]);

      sandbox.drawOrbital(state);
      const greenMoonFills = recorded.fills.filter((f) => f.style === "#34D399" && f.path.some((p) => p[0] === "arc" && p[3] === 3.3));
      const greyMoonFills = recorded.fills.filter((f) => f.style === "#64748B" && f.path.some((p) => p[0] === "arc" && p[3] === 3.3));
      assert.equal(greenMoonFills.length, 3);
      assert.equal(greyMoonFills.length, 1);
      const greenLoopRings = recorded.strokes.filter((s) => s.style === "#34D399" && s.path.some((p) => p[0] === "arc" && p[3] === 15.5));
      const orangeLoopRings = recorded.strokes.filter((s) => s.style === "#FB923C" && s.path.some((p) => p[0] === "arc" && p[3] === 15.5));
      assert.equal(greenLoopRings.length, 1);
      assert.equal(orangeLoopRings.length, 1);
      assert.ok(recorded.texts.includes("ok"));
      assert.ok(recorded.texts.includes("loop"));
      const arcCenter = (entry, radius) => {
        const arc = entry.path.find((p) => p[0] === "arc" && p[3] === radius);
        return arc ? { x: arc[1], y: arc[2] } : null;
      };
      const loopPlanet = recorded.fills.map((f) => arcCenter(f, 12)).find(Boolean);
      const planet = recorded.fills.map((f) => arcCenter(f, 25)).find(Boolean);
      const sun = recorded.fills.map((f) => arcCenter(f, 11.5)).find(Boolean);
      assert.ok(loopPlanet && planet && sun);
      assert.ok((loopPlanet.x - planet.x) * (sun.x - planet.x) < 0, "loop planet should sit on the opposite side of the sun");
      const loopToSun = Math.hypot(loopPlanet.x - sun.x, loopPlanet.y - sun.y);
      assert.ok(loopToSun > 11.5 * 2.8 + 15.5, "loop planet should not overlap the sun halo");
      const mainMoon = recorded.fills.map((f) => arcCenter(f, 5.4)).find(Boolean);
      assert.ok(mainMoon);
      const mainMoonToPlanet = Math.hypot(mainMoon.x - planet.x, mainMoon.y - planet.y);
      const loopToPlanet = Math.hypot(loopPlanet.x - planet.x, loopPlanet.y - planet.y);
      assert.ok(mainMoonToPlanet > 25 + 7.5, "main moon should stay outside the planet ring");
      assert.ok(mainMoonToPlanet < loopToPlanet, "main moons should sit closer to the planet than loop-spec mini-planets");

      // Layout fits the auto-fit scene (all planets, moon columns and black hole) inside the canvas.
      const cam = sandbox.orbitalCam;
      assert.ok(cam && cam.scale > 0 && cam.scale <= 1);
      const screenOf = (p) => ({ x: p.x * cam.scale + cam.tx, y: p.y * cam.scale + cam.ty });
      const loopScreen = screenOf(loopPlanet);
      const planetScreen = screenOf(planet);
      const sunScreen = screenOf(sun);
      for (const p of [loopScreen, planetScreen, sunScreen]) {
        assert.ok(p.x > 0 && p.x < canvas.clientWidth, "planet/sun should fit horizontally inside the canvas");
        assert.ok(p.y > 0 && p.y < canvas.clientHeight, "planet/sun should fit vertically inside the canvas");
      }
      const loopPlanets = recorded.fills
        .filter((f) => f.path.some((p) => p[0] === "arc" && p[3] === 12))
        .map((f) => arcCenter(f, 12))
        .filter(Boolean);
      assert.equal(loopPlanets.length, 2);
      const [firstLoop, secondLoop] = loopPlanets;
      assert.ok(Math.hypot(firstLoop.x - secondLoop.x, firstLoop.y - secondLoop.y) > 2 * 15.5 + 8, "mini-planets must not overlap each other");
      assert.ok(Math.hypot(loopPlanet.x - planet.x, loopPlanet.y - planet.y) > 25 + 15.5, "mini-planet must not overlap the main planet");

      // Mouse wheel zooms in around the cursor; double-click reset restores the auto-fit view.
      const fitScale = sandbox.orbitalCam.scale;
      const camXBefore = sandbox.orbitalCam.tx;
      let prevented = false;
      sandbox.onCanvasWheel({
        deltaY: -320,
        clientX: 420,
        clientY: 240,
        preventDefault() { prevented = true; },
      });
      assert.equal(prevented, true);
      assert.ok(sandbox.orbitalCam.scale > fitScale, "wheel should zoom in");
      assert.notEqual(sandbox.orbitalCam.tx, camXBefore);
      sandbox.resetOrbitalZoom();
      assert.ok(Math.abs(sandbox.orbitalCam.scale - fitScale) < 1e-9, "reset should restore the fit scale");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
