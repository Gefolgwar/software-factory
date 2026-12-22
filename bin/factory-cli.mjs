#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createGitHubClient } from "../src/github.mjs";
import { createOpenProjectClient } from "../src/openproject.mjs";
import { runPreflight } from "../src/preflight.mjs";
import { createHerdrCoordinator } from "../src/herdr.mjs";
import { startGrillingSession } from "../src/grilling.mjs";
import {
  cleanupTicketWorktree,
  createTicketWorktree,
  mergeTicketWorktree,
  resolveTargetBranch,
} from "../src/worktree.mjs";
import { runFrontierExecutor } from "../src/executor.mjs";
import { runFindingsEngine } from "../src/findings.mjs";
import { runQualityLoop } from "../src/quality.mjs";
import { runFinalize } from "../src/finalize.mjs";
import { createNullJournal, createRunJournal, safeEmit } from "../src/journal.mjs";
import { startLiveServer } from "../src/live.mjs";
import { loadConfig } from "../src/shared.mjs";
import { discoverSkills, formatSkillCatalog, selectRelevantSkills } from "../src/skills.mjs";
import {
  checkSpecConsistency,
  classifyPrompt,
  publishPlan,
  reconstructResumeState,
  runFactoryPipeline,
} from "../src/pipeline.mjs";

function writeJson(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  process.exitCode = exitCode;
}

function splitCsv(value) {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function resolveOptionalFileText(inlineArg, fileArg) {
  if (fileArg) {
    return readFile(fileArg, "utf8");
  }
  return inlineArg ?? "";
}

function parseIntOpt(value) {
  return value ? Number.parseInt(value, 10) : undefined;
}

function createCliJournal(deps, base = {}) {
  if (deps?.journal) return deps.journal;
  if (!deps?.enableJournal) return createNullJournal();
  return createRunJournal({
    base,
    env: deps?.env || process.env,
  });
}

async function handlePreflight(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: { cwd: { type: "string" } },
    strict: true,
  });
  const result = await runPreflight({
    cwd: values.cwd || process.cwd(),
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.exec ? { exec: deps.exec } : {}),
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleOpenProject(rest, deps = {}) {
  const [action, ...flagArgs] = rest;
  const { values } = parseArgs({
    args: flagArgs,
    options: {
      cwd: { type: "string" },
      key: { type: "string" },
      "parent-key": { type: "string" },
      summary: { type: "string" },
      description: { type: "string" },
      status: { type: "string" },
      body: { type: "string" },
      "time-spent": { type: "string" },
      "spent-on": { type: "string" },
      url: { type: "string" },
      title: { type: "string" },
      to: { type: "string" },
      type: { type: "string" },
    },
    strict: true,
  });

  const supported = new Set([
    "create-parent",
    "create-subtask",
    "transition",
    "comment",
    "worklog",
    "link-github",
    "add-relation",
    "get",
  ]);
  if (!supported.has(action)) {
    throw new Error(`Unknown openproject action: ${action || "(missing)"}`);
  }

  const cwd = values.cwd || process.cwd();
  const config = await loadConfig(cwd);
  const op = createOpenProjectClient({
    config,
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });

  if (action === "create-parent") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.createParentWorkPackage({
          summary: values.summary,
          description: values.description || "",
        }),
      },
    };
  }
  if (action === "create-subtask") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.createSubTask({
          parentKey: values["parent-key"],
          summary: values.summary,
          description: values.description || "",
        }),
      },
    };
  }
  if (action === "transition") {
    return {
      exitCode: 0,
      payload: { ok: true, data: await op.transitionWorkPackage(values.key, values.status) },
    };
  }
  if (action === "comment") {
    return {
      exitCode: 0,
      payload: { ok: true, data: await op.addComment(values.key, values.body ?? "") },
    };
  }
  if (action === "worklog") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.addWorklog(values.key, {
          timeSpent: values["time-spent"] || "1m",
          comment: values.body || "",
          ...(values["spent-on"] ? { spentOn: values["spent-on"] } : {}),
        }),
      },
    };
  }
  if (action === "link-github") {
    return {
      exitCode: 0,
      payload: { ok: true, data: await op.linkGitHubUrl(values.key, { url: values.url, title: values.title }) },
    };
  }
  if (action === "add-relation") {
    return {
      exitCode: 0,
      payload: {
        ok: true,
        data: await op.addRelation(values.key, {
          toKeyOrId: values.to,
          type: values.type || "blocked",
          description: values.description,
        }),
      },
    };
  }
  return { exitCode: 0, payload: { ok: true, data: await op.getWorkPackage(values.key) } };
}

async function handleGitHub(rest, deps = {}) {
  const [action, ...flagArgs] = rest;
  const { values } = parseArgs({
    args: flagArgs,
    options: {
      cwd: { type: "string" },
      repo: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      labels: { type: "string" },
      parent: { type: "string" },
      issue: { type: "string" },
      "blocked-by": { type: "string" },
      "exclude-labels": { type: "string" },
      comment: { type: "string" },
    },
    strict: true,
  });

  const supported = new Set([
    "create-issue",
    "create-subissue",
    "add-blocker",
    "frontier",
    "tree",
    "add-labels",
    "comment",
    "close",
  ]);
  if (!supported.has(action)) {
    throw new Error(`Unknown github action: ${action || "(missing)"}`);
  }

  const gh = createGitHubClient({
    cwd: values.cwd || process.cwd(),
    ...(values.repo ? { repo: values.repo } : {}),
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.exec ? { exec: deps.exec } : {}),
  });

  let data;
  if (action === "create-issue") {
    data = await gh.createIssue({ title: values.title, body: values.body || "", labels: splitCsv(values.labels) });
  } else if (action === "create-subissue") {
    data = await gh.createSubIssue({
      parentNumber: Number(values.parent),
      title: values.title,
      body: values.body || "",
      labels: splitCsv(values.labels),
    });
  } else if (action === "add-blocker") {
    data = await gh.addBlockedBy(Number(values.issue), Number(values["blocked-by"]));
  } else if (action === "frontier") {
    const frontier = await gh.getFrontier(Number(values.parent), { excludeLabels: splitCsv(values["exclude-labels"]) });
    data = { parentNumber: Number(values.parent), frontier };
  } else if (action === "tree") {
    data = await gh.getSpecTree(Number(values.parent));
  } else if (action === "add-labels") {
    data = await gh.addLabels(Number(values.issue), splitCsv(values.labels));
  } else if (action === "comment") {
    data = await gh.addComment(Number(values.issue), values.body ?? "");
  } else {
    data = await gh.closeIssue(Number(values.issue), { comment: values.comment });
  }
  return { exitCode: 0, payload: { ok: true, data } };
}

async function handleHerdrSpawn(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      name: { type: "string" },
      direction: { type: "string" },
      workspace: { type: "string" },
      "reuse-idle": { type: "boolean" },
      "pool-only": { type: "boolean" },
    },
    strict: true,
  });
  const coordinator = createHerdrCoordinator(deps);
  const pane = await coordinator.acquireClaudePane({
    cwd: values.cwd || process.cwd(),
    name: values.name,
    direction: values.direction || "right",
    workspaceId: values.workspace,
    reuseIdle: Boolean(values["reuse-idle"]),
    poolOnly: Boolean(values["pool-only"]),
  });
  return { exitCode: 0, payload: { ok: true, ...pane } };
}

async function handleHerdrStatus(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: { pane: { type: "string" } },
    strict: true,
  });
  if (!values.pane) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
  }
  const coordinator = createHerdrCoordinator(deps);
  const status = await coordinator.getAgentStatus(values.pane);
  return { exitCode: status.ok ? 0 : 1, payload: status };
}

async function handleHerdrPrompt(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      pane: { type: "string" },
      prompt: { type: "string" },
      "prompt-file": { type: "string" },
      wait: { type: "boolean" },
      timeout: { type: "string" },
    },
    strict: true,
  });
  if (!values.pane) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
  }
  const promptText = await resolveOptionalFileText(values.prompt, values["prompt-file"]);
  if (!promptText) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --prompt or --prompt-file option." } };
  }
  const coordinator = createHerdrCoordinator(deps);
  const result = await coordinator.sendPrompt(values.pane, promptText, {
    wait: values.wait ?? true,
    timeoutMs: parseIntOpt(values.timeout),
  });
  return { exitCode: 0, payload: result };
}

async function handleHerdrRead(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      pane: { type: "string" },
      lines: { type: "string" },
      source: { type: "string" },
    },
    strict: true,
  });
  if (!values.pane) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
  }
  const coordinator = createHerdrCoordinator(deps);
  const result = await coordinator.readOutput(values.pane, {
    lines: parseIntOpt(values.lines) ?? 120,
    source: values.source || "recent-unwrapped",
  });
  return { exitCode: 0, payload: { ok: true, ...result } };
}

async function handleHerdrCleanup(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: { pane: { type: "string" } },
    strict: true,
  });
  if (!values.pane) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --pane option." } };
  }
  const coordinator = createHerdrCoordinator(deps);
  await coordinator.closePane(values.pane);
  return { exitCode: 0, payload: { ok: true, closed: values.pane } };
}

async function handleGrill(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      prompt: { type: "string" },
      "prompt-file": { type: "string" },
      timeout: { type: "string" },
      workspace: { type: "string" },
      "reuse-idle": { type: "boolean" },
      "pool-only": { type: "boolean" },
      direction: { type: "string" },
      lines: { type: "string" },
    },
    strict: true,
  });
  const promptText = await resolveOptionalFileText(values.prompt, values["prompt-file"]);
  const cwd = values.cwd || process.cwd();
  const journal = createCliJournal(deps, { cwd });
  const config = await loadConfig(cwd).catch(() => null);
  const result = await startGrillingSession({
    prompt: promptText,
    cwd,
    timeoutMs: parseIntOpt(values.timeout),
    workspaceId: values.workspace,
    reuseIdle: Boolean(values["reuse-idle"]),
    ...(values["pool-only"] !== undefined ? { poolOnly: Boolean(values["pool-only"]) } : {}),
    direction: values.direction || "right",
    lines: parseIntOpt(values.lines),
    journal,
    project: config?.openproject?.project ?? null,
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleWorktreeBranch(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      mode: { type: "string" },
      slug: { type: "string" },
      "default-branch": { type: "string" },
      "branch-pattern": { type: "string" },
    },
    strict: true,
  });
  const result = await resolveTargetBranch({
    cwd: values.cwd || process.cwd(),
    mode: values.mode || "feat",
    slug: values.slug,
    defaultBranch: values["default-branch"] || "main",
    branchPattern: values["branch-pattern"] || "feat/<slug>",
    ...(deps.exec ? { exec: deps.exec } : {}),
    ...(deps.env ? { env: deps.env } : {}),
  });
  return { exitCode: 0, payload: { ok: true, ...result } };
}

async function handleWorktreeCreate(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      "target-branch": { type: "string" },
      issue: { type: "string" },
      "temp-base": { type: "string" },
    },
    strict: true,
  });
  const result = await createTicketWorktree({
    cwd: values.cwd || process.cwd(),
    targetBranch: values["target-branch"],
    issueNumber: Number(values.issue),
    ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
    ...(deps.exec ? { exec: deps.exec } : {}),
    ...(deps.env ? { env: deps.env } : {}),
  });
  return { exitCode: 0, payload: { ok: true, ...result } };
}

async function handleWorktreeMerge(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      "target-branch": { type: "string" },
      worktree: { type: "string" },
      branch: { type: "string" },
      title: { type: "string" },
      issue: { type: "string" },
      "op-key": { type: "string" },
    },
    strict: true,
  });
  const result = await mergeTicketWorktree({
    cwd: values.cwd || process.cwd(),
    targetBranch: values["target-branch"],
    worktreePath: values.worktree,
    worktreeBranch: values.branch,
    title: values.title,
    issueNumber: values.issue ? Number(values.issue) : undefined,
    openProjectKey: values["op-key"],
    ...(deps.exec ? { exec: deps.exec } : {}),
    ...(deps.env ? { env: deps.env } : {}),
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleWorktreeCleanup(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      worktree: { type: "string" },
      branch: { type: "string" },
    },
    strict: true,
  });
  const result = await cleanupTicketWorktree({
    cwd: values.cwd || process.cwd(),
    worktreePath: values.worktree,
    worktreeBranch: values.branch,
    ...(deps.exec ? { exec: deps.exec } : {}),
    ...(deps.env ? { env: deps.env } : {}),
  });
  return { exitCode: 0, payload: result };
}

async function handleExecute(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      parent: { type: "string" },
      repo: { type: "string" },
      mode: { type: "string" },
      slug: { type: "string" },
      "max-concurrency": { type: "string" },
      workspace: { type: "string" },
      "reuse-idle": { type: "boolean" },
      "pool-only": { type: "boolean" },
      "no-worktree": { type: "boolean" },
      timeout: { type: "string" },
      "temp-base": { type: "string" },
    },
    strict: true,
  });
  const result = await runFrontierExecutor({
    cwd: values.cwd || process.cwd(),
    parentIssueNumber: Number(values.parent),
    repo: values.repo,
    mode: values.mode || "feat",
    slug: values.slug,
    maxConcurrency: parseIntOpt(values["max-concurrency"]),
    workspaceId: values.workspace,
    reuseIdle: Boolean(values["reuse-idle"]),
    ...(values["pool-only"] !== undefined ? { poolOnly: Boolean(values["pool-only"]) } : {}),
    ...(values["no-worktree"] ? { worktree: false } : {}),
    timeoutMs: parseIntOpt(values.timeout),
    ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
    journal: createCliJournal(deps, {
      cwd: values.cwd || process.cwd(),
      repo: values.repo || null,
      mode: values.mode || "feat",
    }),
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleFindingRun(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      parent: { type: "string" },
      "op-parent": { type: "string" },
      repo: { type: "string" },
      "target-branch": { type: "string" },
      stage: { type: "string" },
      "stage-pass": { type: "string" },
      "total-passes": { type: "string" },
      "findings-file": { type: "string" },
      findings: { type: "string" },
      workspace: { type: "string" },
      "reuse-idle": { type: "boolean" },
      "pool-only": { type: "boolean" },
      "no-worktree": { type: "boolean" },
      timeout: { type: "string" },
      "temp-base": { type: "string" },
    },
    strict: true,
  });
  const rawFindings = values["findings-file"]
    ? await readFile(values["findings-file"], "utf8")
    : values.findings || "[]";
  const result = await runFindingsEngine({
    cwd: values.cwd || process.cwd(),
    parentIssueNumber: Number(values.parent),
    opParentKey: values["op-parent"],
    repo: values.repo,
    targetBranch: values["target-branch"],
    stage: values.stage,
    findings: JSON.parse(rawFindings),
    stagePass: parseIntOpt(values["stage-pass"]) ?? 1,
    totalPasses: parseIntOpt(values["total-passes"]) ?? 1,
    workspaceId: values.workspace,
    reuseIdle: Boolean(values["reuse-idle"]),
    ...(values["pool-only"] !== undefined ? { poolOnly: Boolean(values["pool-only"]) } : {}),
    ...(values["no-worktree"] ? { worktree: false } : {}),
    timeoutMs: parseIntOpt(values.timeout),
    ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
    journal: createCliJournal(deps, {
      cwd: values.cwd || process.cwd(),
      repo: values.repo || null,
    }),
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleQualityLoop(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      parent: { type: "string" },
      "op-parent": { type: "string" },
      repo: { type: "string" },
      "target-branch": { type: "string" },
      "base-branch": { type: "string" },
      "start-stage": { type: "string" },
      "initial-passes": { type: "string" },
      "max-total-passes": { type: "string" },
      workspace: { type: "string" },
      "reuse-idle": { type: "boolean" },
      "pool-only": { type: "boolean" },
      timeout: { type: "string" },
      "temp-base": { type: "string" },
    },
    strict: true,
  });
  const result = await runQualityLoop({
    cwd: values.cwd || process.cwd(),
    parentIssueNumber: Number(values.parent),
    opParentKey: values["op-parent"],
    repo: values.repo,
    targetBranch: values["target-branch"],
    baseBranch: values["base-branch"],
    startStage: values["start-stage"] || "review",
    initialTotalPasses: parseIntOpt(values["initial-passes"]) ?? 0,
    maxTotalPasses: parseIntOpt(values["max-total-passes"]) ?? 3,
    workspaceId: values.workspace,
    reuseIdle: Boolean(values["reuse-idle"]),
    ...(values["pool-only"] !== undefined ? { poolOnly: Boolean(values["pool-only"]) } : {}),
    timeoutMs: parseIntOpt(values.timeout),
    ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
    journal: createCliJournal(deps, {
      cwd: values.cwd || process.cwd(),
      repo: values.repo || null,
    }),
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleFinalize(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      mode: { type: "string" },
      parent: { type: "string" },
      "op-parent": { type: "string" },
      repo: { type: "string" },
      "target-branch": { type: "string" },
      "base-branch": { type: "string" },
      "pr-title": { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      door: { type: "string" },
      "blast-radius": { type: "string" },
    },
    strict: true,
  });
  const result = await runFinalize({
    cwd: values.cwd || process.cwd(),
    mode: values.mode,
    parentIssueNumber: Number(values.parent),
    opParentKey: values["op-parent"],
    repo: values.repo,
    targetBranch: values["target-branch"],
    baseBranch: values["base-branch"],
    prTitle: values["pr-title"],
    beforeEvidence: values.before,
    afterEvidence: values.after,
    mergeDanger: {
      ...(values.door ? { door: values.door } : {}),
      ...(values["blast-radius"] ? { blastRadius: values["blast-radius"] } : {}),
    },
    journal: createCliJournal(deps, {
      cwd: values.cwd || process.cwd(),
      repo: values.repo || null,
      mode: values.mode,
    }),
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleClassify(rest) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      prompt: { type: "string" },
      "prompt-file": { type: "string" },
    },
    strict: true,
  });
  const promptText = await resolveOptionalFileText(values.prompt, values["prompt-file"]);
  const result = await classifyPrompt({ cwd: values.cwd || process.cwd(), prompt: promptText });
  return { exitCode: 0, payload: { ok: true, ...result } };
}

async function handleSpecCheck(rest) {
  const { values } = parseArgs({
    args: rest,
    options: { cwd: { type: "string" }, "plan-file": { type: "string" } },
    strict: true,
  });
  if (!values["plan-file"]) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --plan-file option." } };
  }
  const plan = JSON.parse(await readFile(values["plan-file"], "utf8"));
  const result = await checkSpecConsistency({ cwd: values.cwd || process.cwd(), spec: plan.spec, tickets: plan.tickets });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handlePublishPlan(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      repo: { type: "string" },
      mode: { type: "string" },
      "plan-file": { type: "string" },
    },
    strict: true,
  });
  if (!values["plan-file"]) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --plan-file option." } };
  }
  const plan = JSON.parse(await readFile(values["plan-file"], "utf8"));
  const cwd = values.cwd || process.cwd();
  const journal = createCliJournal(deps, { cwd, repo: values.repo || null });
  const result = await publishPlan({
    cwd,
    repo: values.repo,
    mode: values.mode || "feat",
    spec: plan.spec,
    tickets: plan.tickets,
    ...deps,
  });
  if (result.ok && journal.enabled) {
    const config = await loadConfig(cwd).catch(() => null);
    const specRef = {
      number: result.specIssue?.number ?? null,
      title: result.specIssue?.title ?? null,
      url: result.specIssue?.url ?? null,
    };
    await safeEmit(journal, {
      project: config?.openproject?.project ?? null,
      mode: values.mode || "feat",
      stage: "plan",
      state: "done",
      spec: specRef,
      opKey: result.opParent?.key ?? null,
      detail: `Published spec and ${result.tickets?.length ?? 0} ticket(s)`,
    });
    for (const ticket of result.tickets || []) {
      await safeEmit(journal, {
        project: config?.openproject?.project ?? null,
        mode: values.mode || "feat",
        spec: specRef,
        task: {
          id: ticket.id,
          issueNumber: ticket.issueNumber,
          title: ticket.title,
          url: ticket.url,
          opKey: ticket.openProjectKey,
          blockedBy: ticket.blockedBy || [],
        },
        stage: "plan",
        state: ticket.blockedBy?.length ? "waiting_dependency" : "queued",
        detail: ticket.blockedBy?.length
          ? `Waiting for blocker(s): ${ticket.blockedBy.join(", ")}`
          : "Ticket is ready in the frontier",
      });
    }
  }
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleResumeState(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: { cwd: { type: "string" }, repo: { type: "string" }, spec: { type: "string" } },
    strict: true,
  });
  if (!values.spec) {
    return { exitCode: 1, payload: { ok: false, error: "Missing required --spec option." } };
  }
  const result = await reconstructResumeState({
    cwd: values.cwd || process.cwd(),
    repo: values.repo,
    specIssueNumber: Number(String(values.spec).replace(/^#/, "")),
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleHerdrPool(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: { workspace: { type: "string" } },
    strict: true,
  });
  const coordinator = createHerdrCoordinator(deps);
  const panes = await coordinator.listAvailableSpacePanes(values.workspace);
  return {
    exitCode: 0,
    payload: {
      ok: true,
      workspaceId: values.workspace || deps.env?.HERDR_WORKSPACE_ID || process.env.HERDR_WORKSPACE_ID || null,
      panes,
    },
  };
}

async function handleSkillsList(rest) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      project: { type: "string" },
      query: { type: "string" },
    },
    strict: true,
  });
  const cwd = values.cwd || process.cwd();
  let projectName = values.project;
  if (!projectName) {
    try {
      const cfg = await loadConfig(cwd);
      projectName = cfg.openproject.project;
    } catch {
      projectName = path.basename(path.resolve(cwd));
    }
  }
  const catalog = await discoverSkills({ cwd, projectName });
  const skills = catalog.all;
  const matched = values.query ? selectRelevantSkills(catalog, { text: values.query }) : [];
  return {
    exitCode: 0,
    payload: {
      ok: true,
      projectName: catalog.projectName,
      total: skills.length,
      skills,
      ...(values.query ? { matched } : {}),
      catalogText: formatSkillCatalog(catalog),
    },
  };
}

async function handleRun(rest, deps) {
  const { values } = parseArgs({
    args: rest,
    options: {
      cwd: { type: "string" },
      repo: { type: "string" },
      prompt: { type: "string" },
      "prompt-file": { type: "string" },
      "plan-file": { type: "string" },
      mode: { type: "string" },
      slug: { type: "string" },
      auto: { type: "boolean" },
      approved: { type: "boolean" },
      resume: { type: "string" },
      workspace: { type: "string" },
      "reuse-idle": { type: "boolean" },
      "pool-only": { type: "boolean" },
      "no-worktree": { type: "boolean" },
      "max-concurrency": { type: "string" },
      timeout: { type: "string" },
      "temp-base": { type: "string" },
    },
    strict: true,
  });
  const promptText = values.prompt || values["prompt-file"]
    ? await resolveOptionalFileText(values.prompt, values["prompt-file"])
    : undefined;
  const plan = values["plan-file"]
    ? JSON.parse(await readFile(values["plan-file"], "utf8"))
    : undefined;
  const resumeSpecNumber = values.resume
    ? Number(String(values.resume).replace(/^#/, ""))
    : undefined;

  const result = await runFactoryPipeline({
    cwd: values.cwd || process.cwd(),
    repo: values.repo,
    prompt: promptText,
    plan,
    mode: values.mode,
    slug: values.slug,
    auto: values.auto,
    approved: Boolean(values.approved),
    resumeSpecNumber,
    workspaceId: values.workspace,
    reuseIdle: Boolean(values["reuse-idle"]),
    ...(values["pool-only"] !== undefined ? { poolOnly: Boolean(values["pool-only"]) } : {}),
    ...(values["no-worktree"] ? { worktree: false } : {}),
    maxConcurrency: parseIntOpt(values["max-concurrency"]),
    timeoutMs: parseIntOpt(values.timeout),
    ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
    journal: createCliJournal(deps, {
      cwd: values.cwd || process.cwd(),
      repo: values.repo || null,
      mode: values.mode || null,
    }),
    ...deps,
  });
  return { exitCode: result.ok ? 0 : 1, payload: result };
}

async function handleLive(rest, deps = {}) {
  const { values } = parseArgs({
    args: rest,
    options: {
      port: { type: "string" },
      host: { type: "string" },
      "state-dir": { type: "string" },
      interval: { type: "string" },
      "no-model-detect": { type: "boolean" },
    },
    strict: true,
  });
  const server = await startLiveServer({
    port: parseIntOpt(values.port) ?? Number(process.env.FACTORY_LIVE_PORT || 4173),
    ...(values.host ? { host: values.host } : {}),
    ...(values["state-dir"] ? { stateDir: values["state-dir"] } : {}),
    ...(values.interval ? { pollIntervalMs: parseIntOpt(values.interval) } : {}),
    ...(values["no-model-detect"] ? { detectModels: false } : {}),
    ...deps,
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        url: server.url,
        message: "Software Factory live panel is running. Press Ctrl+C to stop.",
      },
      null,
      2
    )}\n`
  );

  return new Promise((resolve) => {
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await server.close().catch(() => {});
      resolve({ exitCode: 0, payload: { ok: true, stopped: true } });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

const COMMAND_HANDLERS = {
  preflight: handlePreflight,
  openproject: handleOpenProject,
  github: handleGitHub,
  "herdr-spawn": handleHerdrSpawn,
  "herdr-status": handleHerdrStatus,
  "herdr-prompt": handleHerdrPrompt,
  "herdr-read": handleHerdrRead,
  "herdr-cleanup": handleHerdrCleanup,
  "herdr-pool": handleHerdrPool,
  "skills-list": handleSkillsList,
  grill: handleGrill,
  "worktree-branch": handleWorktreeBranch,
  "worktree-create": handleWorktreeCreate,
  "worktree-merge": handleWorktreeMerge,
  "worktree-cleanup": handleWorktreeCleanup,
  execute: handleExecute,
  "finding-run": handleFindingRun,
  "quality-loop": handleQualityLoop,
  finalize: handleFinalize,
  classify: handleClassify,
  "spec-check": handleSpecCheck,
  "publish-plan": handlePublishPlan,
  "resume-state": handleResumeState,
  run: handleRun,
  live: handleLive,
  dashboard: handleLive,
};

export async function runCliCommand(argv, deps = {}) {
  const [command, ...rest] = argv;
  const handler = COMMAND_HANDLERS[command];
  if (handler) {
    return handler(rest, deps);
  }
  return {
    exitCode: 1,
    payload: {
      ok: false,
      error: command
        ? `Unknown command: ${command}`
        : `Missing command. Expected: ${Object.keys(COMMAND_HANDLERS).join(" | ")}`,
    },
  };
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    const resolvedArg = realpathSync(path.resolve(process.argv[1]));
    const resolvedMeta = realpathSync(fileURLToPath(import.meta.url));
    return resolvedArg === resolvedMeta;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
})();

if (isEntrypoint) {
  runCliCommand(process.argv.slice(2), { enableJournal: true })
    .then(({ exitCode, payload }) => writeJson(payload, exitCode))
    .catch((err) => writeJson({ ok: false, error: err?.message ?? String(err) }, 1));
}
