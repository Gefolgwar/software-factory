import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRunJournal } from "../src/journal.mjs";
import { buildLiveState, detectModelFromText, nestWorkPackages, startLiveServer } from "../src/live.mjs";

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
                  agent: "opencode",
                  agent_status: "working",
                  workspace_id: "wX",
                  cwd: "D:\\demo",
                  terminal_title_stripped: "Working on ticket",
                  focused: true,
                },
              ],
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

describe("live state aggregation", () => {
  it("detects known model names from pane buffer text", () => {
    assert.equal(detectModelFromText("model: claude-sonnet-4-20250514\n"), "claude-sonnet-4-20250514");
    assert.equal(detectModelFromText("running gpt-4o-mini now"), "gpt-4o-mini");
    assert.equal(detectModelFromText("no model mentioned"), null);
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

      assert.equal(state.agents.length, 1);
      assert.equal(state.agents[0].paneId, "wX:p1");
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

  it("keeps journal runs visible and reports warnings when Herdr and OpenProject are unavailable", async () => {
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
      assert.equal(state.runs.length, 1);
      assert.equal(state.projects.length, 0);
      assert.ok(state.warnings.some((w) => /Herdr/.test(w)));
      assert.ok(state.warnings.some((w) => /OpenProject/.test(w)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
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
      assert.match(html, /OpenProject projects/);
      assert.doesNotMatch(html, /[А-Яа-яІіЇїЄєҐґ]/);
      assert.match(html, /EventSource/);
      assert.match(html, /renderWpRows/);
      assert.match(html, /toggleWp/);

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
});
