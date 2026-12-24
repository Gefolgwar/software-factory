import { describe, it } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  PIPELINE_STAGES,
  buildLiveState,
  detectFactorySkillInSessionJsonl,
  detectModelFromText,
  detectProviderPause,
  nestWorkPackages,
  parseIssueMetadata,
  parseStageLabel,
  renderDashboardHtml,
  startLiveServer,
} from "../src/live.mjs";

function createMockExec({
  agents = [],
  workspaces = [],
  tabs = [],
  modelText = "  Build - deepseek-v4.1-flash OmniRoute\n",
  repository = null,
  gitRemotes = {},
} = {}) {
  return async (cmd, args, options = {}) => {
    if (cmd === "herdr" && args[0] === "api" && args[1] === "snapshot") {
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          result: { snapshot: { agents, workspaces, tabs } },
        }),
      };
    }
    if (cmd === "herdr" && args[0] === "agent" && args[1] === "read") {
      return { exitCode: 0, stderr: "", stdout: modelText };
    }
    if (cmd === "git" && args[0] === "remote" && args[1] === "get-url") {
      const url = gitRemotes[options.cwd];
      if (!url) return { exitCode: 1, stderr: "no remote", stdout: "" };
      return { exitCode: 0, stderr: "", stdout: `${url}\n` };
    }
    if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
      if (!repository) return { exitCode: 1, stderr: "no repo", stdout: "" };
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({ data: { repository } }),
      };
    }
    return { exitCode: 1, stderr: `unexpected command: ${cmd} ${args.join(" ")}`, stdout: "" };
  };
}

function createOpenProjectFetch() {
  const base = "http://op.local";
  const wpFilters = encodeURIComponent(JSON.stringify([{ status: { operator: "*", values: [] } }]));
  const wpSort = encodeURIComponent(JSON.stringify([["id", "desc"]]));
  const routes = new Map([
    [
      `${base}/api/v3/projects?pageSize=100`,
      { _embedded: { elements: [{ id: 3, identifier: "demo", name: "Demo Project" }] } },
    ],
    [
      `${base}/api/v3/users/me`,
      { id: 7, login: "factory-bot", name: "Factory Bot" },
    ],
    [
      `${base}/api/v3/projects/3/work_packages?pageSize=100&filters=${wpFilters}&sortBy=${wpSort}`,
      {
        _embedded: {
          elements: [
            {
              id: 46,
              subject: "[#11] GitHub-first Live View",
              description: { raw: "GitHub: https://github.com/acme/demo/issues/11" },
              updatedAt: "2026-01-02T00:00:00Z",
              _links: { status: { title: "In progress" }, type: { title: "Feature" } },
            },
            {
              id: 47,
              subject: "[#14] Remove journal",
              description: { raw: "GitHub: https://github.com/acme/demo/issues/14" },
              updatedAt: "2026-01-02T01:00:00Z",
              _links: {
                status: { title: "In progress" },
                type: { title: "Task" },
                parent: { href: `${base}/work_packages/46` },
              },
            },
          ],
        },
      },
    ],
  ]);
  return async (url) => {
    const data = routes.get(String(url));
    if (!data) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => data };
  };
}

function githubRepositoryFixture() {
  return {
    nameWithOwner: "acme/demo",
    url: "https://github.com/acme/demo",
    openIssues: {
      totalCount: 3,
      nodes: [
        {
          number: 11,
          title: "GitHub-first Live View",
          state: "OPEN",
          url: "https://github.com/acme/demo/issues/11",
          updatedAt: "2026-01-02T00:00:00Z",
          body: [
            "## Run metadata",
            "- **Mode**: `feat`",
            "- **OpenProject**: `OP#46`",
            "- **Branch**: `feat/github-first-live`",
            "- **Owner/Pane**: `wX:p1`",
            "- **Rework passes**: `1/2`",
          ].join("\n"),
          labels: { nodes: [{ name: "spec" }, { name: "stage:implement" }] },
          parent: null,
          blockedBy: { nodes: [] },
        },
        {
          number: 14,
          title: "Remove journal module",
          state: "OPEN",
          url: "https://github.com/acme/demo/issues/14",
          updatedAt: "2026-01-02T01:00:00Z",
          body: "Owner/Pane: wX:p2\nOpenProject: OP#47",
          labels: { nodes: [{ name: "task" }, { name: "in-progress" }] },
          parent: {
            number: 11,
            title: "GitHub-first Live View",
            state: "OPEN",
            url: "https://github.com/acme/demo/issues/11",
          },
          blockedBy: { nodes: [] },
        },
        {
          number: 20,
          title: "Finished pipeline item",
          state: "CLOSED",
          url: "https://github.com/acme/demo/issues/20",
          updatedAt: "2026-01-01T00:00:00Z",
          body: "- Mode: fix\n- Owner/Pane: -\n- Rework passes: 2/2",
          labels: { nodes: [{ name: "stage:done" }] },
          parent: null,
          blockedBy: { nodes: [] },
        },
      ],
    },
    closedIssues: { totalCount: 4 },
    openPrs: { totalCount: 1 },
    mergedPrs: { totalCount: 9 },
  };
}

function herdrFixture() {
  return {
    agents: [
      {
        pane_id: "wX:p1",
        tab_id: "wX:t1",
        agent: "opencode",
        agent_status: "working",
        workspace_id: "wX",
        cwd: "D:\\demo",
        terminal_title_stripped: "Factory #11",
      },
      {
        pane_id: "wX:p2",
        tab_id: "wX:t2",
        agent: "claude",
        agent_status: "working",
        workspace_id: "wX",
        cwd: "D:\\demo",
        terminal_title_stripped: "Worker #14",
      },
      {
        pane_id: "wX:p3",
        tab_id: "wX:t3",
        agent: "codex",
        agent_status: "idle",
        workspace_id: "wX",
        cwd: "D:\\other",
        terminal_title_stripped: "Idle",
      },
    ],
    tabs: [
      { tab_id: "wX:t1", workspace_id: "wX", label: "1o" },
      { tab_id: "wX:t2", workspace_id: "wX", label: "2o" },
      { tab_id: "wX:t3", workspace_id: "wX", label: "3o" },
    ],
    workspaces: [{ workspace_id: "wX", label: "demo" }],
  };
}

describe("GitHub-first pipeline contract", () => {
  it("exposes the sequential pipeline stages in order", () => {
    assert.deepEqual([...PIPELINE_STAGES], [
      "explore",
      "grilling",
      "spec",
      "decompose",
      "implement",
      "verify",
      "review",
      "docs",
      "finalize",
      "done",
    ]);
  });

  it("parses stage labels and structured issue body metadata", () => {
    assert.equal(parseStageLabel(["spec", "stage:review"]), "review");
    assert.equal(parseStageLabel([{ name: "stage:docs" }]), "docs");
    assert.equal(parseStageLabel(["stage:unknown"]), null);
    assert.equal(parseStageLabel(["spec"]), null);

    const metadata = parseIssueMetadata(
      [
        "## Metadata",
        "- **Mode**: `fix`",
        "- **OpenProject**: OP#42",
        "- **Branch**: fix/login",
        "- **Owner/Pane**: `wK:p3`",
        "- **Rework passes**: 1/2",
      ].join("\n")
    );
    assert.deepEqual(metadata, {
      mode: "fix",
      openProject: "OP#42",
      branch: "fix/login",
      ownerPane: "wK:p3",
      reworkPasses: "1/2",
    });

    const plain = parseIssueMetadata(
      "Mode: feat\nOpenProject: #9\nBranch: feat/x\nOwner/Pane: wX:p1\nRework passes: 0/2"
    );
    assert.equal(plain.mode, "feat");
    assert.equal(plain.openProject, "OP#9");
    assert.equal(plain.branch, "feat/x");
    assert.equal(plain.ownerPane, "wX:p1");
    assert.equal(plain.reworkPasses, "0/2");

    assert.deepEqual(parseIssueMetadata("no metadata here"), {
      mode: null,
      openProject: null,
      branch: null,
      ownerPane: null,
      reworkPasses: null,
    });

    const withBlock = parseIssueMetadata(
      [
        "<!-- factory:meta -->",
        "Mode: fix",
        "OpenProject: OP#42",
        "Branch: fix/login",
        "Owner/Pane: wK:p3",
        "Rework passes: 1/2",
        "<!-- /factory:meta -->",
        "",
        "## Spec",
        "Mode: feat",
        "OpenProject: OP#99",
        "Branch: feat/later-spec-text",
        "Owner/Pane: wZ:p9",
        "Rework passes: 2/2",
      ].join("\n")
    );
    assert.deepEqual(withBlock, {
      mode: "fix",
      openProject: "OP#42",
      branch: "fix/login",
      ownerPane: "wK:p3",
      reworkPasses: "1/2",
    });
  });
});

describe("live state aggregation from GitHub, OpenProject, and Herdr", () => {
  it("derives runs, stages, metadata, and pane assignments with zero journal files", async () => {
    const herdr = herdrFixture();
    const state = await buildLiveState({
      env: {
        OPENPROJECT_BASE_URL: "http://op.local",
        OPENPROJECT_API_TOKEN: "secret",
        GITHUB_REPOSITORY: "acme/demo",
      },
      exec: createMockExec({
        agents: herdr.agents,
        tabs: herdr.tabs,
        workspaces: herdr.workspaces,
        repository: githubRepositoryFixture(),
      }),
      fetch: createOpenProjectFetch(),
      detectModels: true,
      now: () => new Date("2026-01-02T02:00:00.000Z"),
    });

    assert.equal(state.ok, true);
    assert.deepEqual(state.pipeline, [...PIPELINE_STAGES]);
    assert.equal(state.runs.length, 2);

    const run = state.runs.find((r) => r.spec.number === 11);
    assert.ok(run, "expected GitHub issue #11 as a run");
    assert.equal(run.stage, "implement");
    assert.equal(run.stageIndex, PIPELINE_STAGES.indexOf("implement"));
    assert.equal(run.mode, "feat");
    assert.equal(run.opKey, "OP#46");
    assert.equal(run.branch, "feat/github-first-live");
    assert.equal(run.ownerPane, "wX:p1");
    assert.equal(run.reworkPasses, "1/2");
    assert.equal(run.project, "demo");
    assert.equal(run.state, "running");
    assert.equal(run.orchestrator.paneId, "wX:p1");
    assert.equal(run.orchestrator.tabLabel, "1o");
    assert.equal(run.orchestrator.model, "deepseek-v4.1-flash");
    assert.equal(run.metadata.openProject, "OP#46");

    const orchestrator = state.agents.find((a) => a.paneId === "wX:p1");
    assert.equal(orchestrator.role, "orchestrator");
    assert.equal(orchestrator.orchestratingRunId, run.runId);
    assert.equal(orchestrator.assignment.runId, run.runId);
    assert.equal(orchestrator.assignment.stage, "implement");
    assert.equal(orchestrator.assignment.task, null);

    const worker = state.agents.find((a) => a.paneId === "wX:p2");
    assert.equal(worker.role, "worker");
    assert.equal(worker.assignment.runId, run.runId);
    assert.equal(worker.assignment.task.issueNumber, 14);
    assert.equal(worker.assignment.task.opKey, "OP#47");
    assert.equal(worker.assignment.state, "running");

    assert.equal(run.tasks.length, 1);
    assert.equal(run.tasks[0].issueNumber, 14);
    assert.equal(run.tasks[0].state, "running");
    assert.equal(run.tasks[0].agent.paneId, "wX:p2");

    const doneRun = state.runs.find((r) => r.spec.number === 20);
    assert.equal(doneRun.stage, "done");
    assert.equal(doneRun.mode, "fix");
    assert.equal(doneRun.reworkPasses, "2/2");
    assert.equal(doneRun.state, "done");

    assert.equal(state.openproject.ok, true);
    const project = state.projects[0];
    assert.equal(project.identifier, "demo");
    assert.deepEqual(project.github, {
      repo: "acme/demo",
      url: "https://github.com/acme/demo",
      openIssues: 3,
      closedIssues: 4,
      openPrs: 1,
      mergedPrs: 9,
    });
    const specWp = project.workPackages.find((wp) => wp.key === "OP#46");
    assert.equal(specWp.mode, "feat");
    assert.equal(specWp.live.state, "running");
    assert.equal(specWp.live.stage, "implement");
    const taskWp = specWp.children.find((wp) => wp.key === "OP#47");
    assert.equal(taskWp.live.state, "running");
    assert.equal(taskWp.live.agent.paneId, "wX:p2");
  });

  it("discovers GitHub repositories from Herdr agent git remotes and matches panes by title signal", async () => {
    const repository = {
      nameWithOwner: "acme/remote",
      url: "https://github.com/acme/remote",
      openIssues: {
        totalCount: 1,
        nodes: [
          {
            number: 77,
            title: "Remote-only issue",
            state: "OPEN",
            url: "https://github.com/acme/remote/issues/77",
            body: "- Mode: feat\n- Branch: feat/remote",
            labels: { nodes: [{ name: "stage:verify" }] },
            parent: null,
            blockedBy: { nodes: [] },
          },
        ],
      },
      closedIssues: { totalCount: 0 },
      openPrs: { totalCount: 0 },
      mergedPrs: { totalCount: 0 },
    };
    const state = await buildLiveState({
      env: {},
      exec: createMockExec({
        agents: [
          {
            pane_id: "wR:p1",
            agent: "opencode",
            agent_status: "working",
            workspace_id: "wR",
            cwd: "D:\\remote",
            terminal_title_stripped: "Resume factory spec #77",
          },
        ],
        workspaces: [{ workspace_id: "wR", label: "remote" }],
        repository,
        gitRemotes: { "D:\\remote": "git@github.com:acme/remote.git" },
      }),
      fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
      detectModels: false,
    });

    assert.equal(state.runs.length, 1);
    const run = state.runs[0];
    assert.equal(run.stage, "verify");
    assert.equal(run.branch, "feat/remote");
    assert.equal(run.repo, "acme/remote");
    assert.equal(run.orchestrator.paneId, "wR:p1");
    assert.equal(run.state, "running");
    assert.equal(state.agents[0].role, "orchestrator");
  });

  it("does not attach a title-only pane whose workspace and cwd belong to another repo", async () => {
    const repository = {
      nameWithOwner: "acme/remote",
      url: "https://github.com/acme/remote",
      openIssues: {
        totalCount: 1,
        nodes: [
          {
            number: 77,
            title: "Remote-only issue",
            state: "OPEN",
            url: "https://github.com/acme/remote/issues/77",
            body: "- Mode: feat\n- Branch: feat/remote",
            labels: { nodes: [{ name: "stage:verify" }] },
            parent: null,
            blockedBy: { nodes: [] },
          },
        ],
      },
      closedIssues: { totalCount: 0 },
      openPrs: { totalCount: 0 },
      mergedPrs: { totalCount: 0 },
    };
    const state = await buildLiveState({
      env: {},
      exec: createMockExec({
        agents: [
          {
            pane_id: "wD:p1",
            agent: "opencode",
            agent_status: "working",
            workspace_id: "wD",
            cwd: "D:\\demo",
            terminal_title_stripped: "Factory #77",
          },
        ],
        workspaces: [{ workspace_id: "wD", label: "demo" }],
        repository,
        gitRemotes: { "D:\\demo": "git@github.com:acme/remote.git" },
      }),
      fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
      detectModels: false,
    });

    assert.equal(state.runs.length, 1);
    const run = state.runs[0];
    assert.equal(run.repo, "acme/remote");
    assert.equal(run.orchestrator, null);
    assert.equal(run.state, "waiting_agent");
  });

  it("ignores non-github.com issue URLs from OpenProject descriptions", async () => {
    const herdr = herdrFixture();
    const state = await buildLiveState({
      env: {
        OPENPROJECT_BASE_URL: "http://op.local",
        OPENPROJECT_API_TOKEN: "secret",
        GITHUB_REPOSITORY: "acme/demo",
      },
      exec: createMockExec({
        agents: herdr.agents,
        tabs: herdr.tabs,
        workspaces: herdr.workspaces,
        repository: githubRepositoryFixture(),
      }),
      fetch: async (url) => {
        const target = String(url);
        if (target === "http://op.local/api/v3/projects?pageSize=100") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              _embedded: { elements: [{ id: 3, identifier: "demo", name: "Demo Project" }] },
            }),
          };
        }
        if (target === "http://op.local/api/v3/users/me") {
          return { ok: true, status: 200, json: async () => ({ id: 7, login: "bot" }) };
        }
        if (target.startsWith("http://op.local/api/v3/projects/3/work_packages?")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              _embedded: {
                elements: [
                  {
                    id: 90,
                    subject: "Untrusted link",
                    description: { raw: "GitHub: https://evil.example/acme/demo/issues/90" },
                    _links: { status: { title: "New" }, type: { title: "Task" } },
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

    const wp = state.projects[0].workPackages.find((item) => item.key === "OP#90");
    assert.equal(wp.ghIssue, null);
  });

  it("keeps runs visible and reports warnings when Herdr and OpenProject are unavailable", async () => {
    const state = await buildLiveState({
      env: { GITHUB_REPOSITORY: "acme/demo" },
      exec: async (cmd, args) => {
        if (cmd === "herdr") throw new Error("herdr not running");
        if (cmd === "gh" && args[0] === "api" && args[1] === "graphql") {
          return {
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify({ data: { repository: githubRepositoryFixture() } }),
          };
        }
        return { exitCode: 1, stdout: "", stderr: "" };
      },
      fetch: async () => {
        throw new Error("offline");
      },
      detectModels: false,
    });

    assert.equal(state.ok, true);
    assert.equal(state.runs.length, 2);
    assert.equal(state.runs.find((r) => r.spec.number === 11).state, "waiting_agent");
    assert.ok(state.warnings.some((w) => /Herdr/.test(w)));
    assert.ok(state.warnings.some((w) => /OpenProject/.test(w)));
  });
});

describe("dashboard and docs reflect the new pipeline", () => {
  it("renders the stage chain, metadata, and orchestrator panes in the dashboard", async () => {
    const herdr = herdrFixture();
    const state = await buildLiveState({
      env: {
        OPENPROJECT_BASE_URL: "http://op.local",
        OPENPROJECT_API_TOKEN: "secret",
        GITHUB_REPOSITORY: "acme/demo",
      },
      exec: createMockExec({
        agents: herdr.agents,
        tabs: herdr.tabs,
        workspaces: herdr.workspaces,
        repository: githubRepositoryFixture(),
      }),
      fetch: createOpenProjectFetch(),
      detectModels: false,
    });

    const html = renderDashboardHtml();
    assert.match(html, /var pipelineStages = \["explore","grilling","spec","decompose","implement","verify","review","docs","finalize","done"\]/);
    for (const stage of PIPELINE_STAGES) {
      assert.match(html, new RegExp(`"${stage}"`));
    }

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch);
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) {
        elements.set(id, { innerHTML: "", textContent: "", className: "", href: "" });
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
    sandbox.render(state);

    const runProjectsHtml = getEl("run-projects").innerHTML;
    assert.match(runProjectsHtml, /#11 GitHub-first Live View/);
    assert.match(runProjectsHtml, /feat\/github-first-live/);
    assert.match(runProjectsHtml, /1\/2/);
    assert.match(runProjectsHtml, /stage-chain/);
    assert.match(runProjectsHtml, /orchestrator/);
    assert.match(runProjectsHtml, /pane wX:p1/);
    assert.match(runProjectsHtml, /#14 Remove journal module/);
    assert.match(runProjectsHtml, /worker/);
    assert.match(runProjectsHtml, /pane wX:p2/);
    assert.doesNotMatch(runProjectsHtml, /preflight/);
    assert.doesNotMatch(runProjectsHtml, /execute/);
  });

  it("serves /api/state, /, and /docs from live GitHub state with no journal references", async () => {
    const herdr = herdrFixture();
    let server;
    try {
      server = await startLiveServer({
        port: 0,
        env: {
          OPENPROJECT_BASE_URL: "http://op.local",
          OPENPROJECT_API_TOKEN: "secret",
          GITHUB_REPOSITORY: "acme/demo",
        },
        exec: createMockExec({
          agents: herdr.agents,
          tabs: herdr.tabs,
          workspaces: herdr.workspaces,
          repository: githubRepositoryFixture(),
        }),
        fetch: createOpenProjectFetch(),
        detectModels: false,
        pollIntervalMs: 1000,
      });

      const state = await fetch(`${server.url}/api/state`).then((r) => r.json());
      assert.equal(state.ok, true);
      assert.equal(state.runs.length, 2);
      assert.deepEqual(state.pipeline, [...PIPELINE_STAGES]);
      assert.equal(state.runs.find((r) => r.spec.number === 11).orchestrator.paneId, "wX:p1");

      const html = await fetch(`${server.url}/`).then((r) => r.text());
      assert.match(html, /<html lang="en">/);
      assert.match(html, /pipelineStages/);
      assert.match(html, /stage-chain/);
      assert.doesNotMatch(html, /journal/i);

      const docsResponse = await fetch(`${server.url}/docs`);
      assert.equal(docsResponse.status, 200);
      const docs = await docsResponse.text();
      assert.match(docs, /\/factory/);
      assert.match(docs, /\/factory --resume/);
      assert.match(docs, /\/factory --auto/);
      assert.match(docs, /factory-cli live/);
      assert.match(docs, /factory-cli op/);
      assert.match(docs, /\/docs/);
      assert.doesNotMatch(docs, /--state-dir/);
      assert.doesNotMatch(docs, /journal/i);
    } finally {
      if (server) await server.close();
    }
  });
});

describe("existing live helpers", () => {
  it("detects known model names from pane buffer text", () => {
    assert.equal(detectModelFromText("model: claude-sonnet-4-20250514\n"), "claude-sonnet-4-20250514");
    assert.equal(detectModelFromText("running gpt-4o-mini now"), "gpt-4o-mini");
    assert.equal(detectModelFromText("no model mentioned"), null);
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

  it("detects /factory skill invocations in Claude session JSONL and resets on /clear", () => {
    const withCommand = JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: "<command-name>/factory</command-name>\n<command-args>fix login</command-args>",
      },
    });
    assert.equal(detectFactorySkillInSessionJsonl(withCommand), true);
    const cleared = `${withCommand}\n${JSON.stringify({
      type: "user",
      message: { role: "user", content: "<command-name>/clear</command-name>" },
    })}`;
    assert.equal(detectFactorySkillInSessionJsonl(cleared), false);
  });

  it("nests child work packages under their parent and keeps orphans at root", () => {
    const tree = nestWorkPackages([
      { key: "OP#46", parentKey: null, subject: "Feature" },
      { key: "OP#47", parentKey: "OP#46", subject: "Backup" },
      { key: "OP#49", parentKey: "OP#99", subject: "Orphan" },
    ]);
    assert.deepEqual(tree.map((wp) => wp.key), ["OP#46", "OP#49"]);
    assert.deepEqual(tree[0].children.map((wp) => wp.key), ["OP#47"]);
  });
});
