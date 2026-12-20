#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { validateFactoryConfig } from "../src/config.mjs";
import { createGitHubClient } from "../src/github.mjs";
import { createJiraClient } from "../src/jira.mjs";
import { runPreflight } from "../src/preflight.mjs";
import { createHerdrCoordinator } from "../src/herdr.mjs";
import { runGrillingLoop } from "../src/grilling.mjs";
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

async function loadValidatedConfig(cwd) {
  const configPath = path.join(cwd, ".claude", "factory.json");
  const raw = JSON.parse(await readFile(configPath, "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const details = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${details}`);
  }
  return validation.config;
}

function splitCsv(value) {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function handleJira(rest) {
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
      url: { type: "string" },
      title: { type: "string" },
      labels: { type: "string" },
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
    "get",
  ]);
  if (!supported.has(action)) {
    throw new Error(`Unknown jira action: ${action || "(missing)"}`);
  }

  const cwd = values.cwd || process.cwd();
  const config = await loadValidatedConfig(cwd);
  const jira = createJiraClient({ config });

  if (action === "create-parent") {
    return jira.createParentIssue({
      summary: values.summary,
      description: values.description || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "create-subtask") {
    return jira.createSubTask({
      parentKey: values["parent-key"],
      summary: values.summary,
      description: values.description || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "transition") {
    return jira.transitionIssue(values.key, values.status);
  }
  if (action === "comment") {
    return jira.addComment(values.key, values.body ?? "");
  }
  if (action === "worklog") {
    return jira.addWorklog(values.key, {
      timeSpent: values["time-spent"] || "1m",
      comment: values.body || "",
    });
  }
  if (action === "link-github") {
    return jira.linkGitHubUrl(values.key, { url: values.url, title: values.title });
  }
  return jira.getIssue(values.key);
}

async function handleGitHub(rest) {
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
  });

  if (action === "create-issue") {
    return gh.createIssue({
      title: values.title,
      body: values.body || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "create-subissue") {
    return gh.createSubIssue({
      parentNumber: Number(values.parent),
      title: values.title,
      body: values.body || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "add-blocker") {
    return gh.addBlockedBy(Number(values.issue), Number(values["blocked-by"]));
  }
  if (action === "frontier") {
    const frontier = await gh.getFrontier(Number(values.parent), {
      excludeLabels: splitCsv(values["exclude-labels"]),
    });
    return { parentNumber: Number(values.parent), frontier };
  }
  if (action === "tree") {
    return gh.getSpecTree(Number(values.parent));
  }
  if (action === "add-labels") {
    return gh.addLabels(Number(values.issue), splitCsv(values.labels));
  }
  if (action === "comment") {
    return gh.addComment(Number(values.issue), values.body ?? "");
  }
  return gh.closeIssue(Number(values.issue), { comment: values.comment });
}

async function resolvePromptText(promptArg, promptFileArg) {
  if (promptFileArg) {
    return readFile(promptFileArg, "utf8");
  }
  return promptArg ?? "";
}

export async function runCliCommand(argv, deps = {}) {
  const [command, ...rest] = argv;

  if (command === "preflight") {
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

  if (command === "jira") {
    const data = await handleJira(rest);
    return { exitCode: 0, payload: { ok: true, data } };
  }

  if (command === "github") {
    const data = await handleGitHub(rest);
    return { exitCode: 0, payload: { ok: true, data } };
  }

  if (command === "herdr-spawn") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        name: { type: "string" },
        direction: { type: "string" },
        workspace: { type: "string" },
        "reuse-idle": { type: "boolean" },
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
    });
    return { exitCode: 0, payload: { ok: true, ...pane } };
  }

  if (command === "herdr-status") {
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

  if (command === "herdr-prompt") {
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
    const promptText = await resolvePromptText(values.prompt, values["prompt-file"]);
    if (!promptText) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --prompt or --prompt-file option." } };
    }
    const coordinator = createHerdrCoordinator(deps);
    const timeoutMs = values.timeout ? Number.parseInt(values.timeout, 10) : undefined;
    const result = await coordinator.sendPrompt(values.pane, promptText, {
      wait: values.wait ?? true,
      timeoutMs,
    });
    return { exitCode: 0, payload: result };
  }

  if (command === "herdr-read") {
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
    const lines = values.lines ? Number.parseInt(values.lines, 10) : 120;
    const result = await coordinator.readOutput(values.pane, {
      lines,
      source: values.source || "recent-unwrapped",
    });
    return { exitCode: 0, payload: { ok: true, ...result } };
  }

  if (command === "herdr-cleanup") {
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

  if (command === "grill") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        prompt: { type: "string" },
        "prompt-file": { type: "string" },
        "max-rounds": { type: "string" },
        timeout: { type: "string" },
        workspace: { type: "string" },
        "reuse-idle": { type: "boolean" },
      },
      strict: true,
    });
    const promptText = await resolvePromptText(values.prompt, values["prompt-file"]);
    const result = await runGrillingLoop({
      prompt: promptText,
      cwd: values.cwd || process.cwd(),
      maxRounds: values["max-rounds"] ? Number.parseInt(values["max-rounds"], 10) : undefined,
      timeoutMs: values.timeout ? Number.parseInt(values.timeout, 10) : undefined,
      workspaceId: values.workspace,
      reuseIdle: Boolean(values["reuse-idle"]),
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "worktree-branch") {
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

  if (command === "worktree-create") {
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

  if (command === "worktree-merge") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        "target-branch": { type: "string" },
        worktree: { type: "string" },
        branch: { type: "string" },
        title: { type: "string" },
        issue: { type: "string" },
        "jira-key": { type: "string" },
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
      jiraKey: values["jira-key"],
      ...(deps.exec ? { exec: deps.exec } : {}),
      ...(deps.env ? { env: deps.env } : {}),
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "worktree-cleanup") {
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

  if (command === "execute") {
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
      maxConcurrency: values["max-concurrency"] ? Number.parseInt(values["max-concurrency"], 10) : undefined,
      workspaceId: values.workspace,
      reuseIdle: Boolean(values["reuse-idle"]),
      timeoutMs: values.timeout ? Number.parseInt(values.timeout, 10) : undefined,
      ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "finding-run") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        parent: { type: "string" },
        "jira-parent": { type: "string" },
        repo: { type: "string" },
        "target-branch": { type: "string" },
        stage: { type: "string" },
        "stage-pass": { type: "string" },
        "total-passes": { type: "string" },
        "findings-file": { type: "string" },
        findings: { type: "string" },
        workspace: { type: "string" },
        "reuse-idle": { type: "boolean" },
        timeout: { type: "string" },
        "temp-base": { type: "string" },
      },
      strict: true,
    });
    const rawFindings = values["findings-file"]
      ? await readFile(values["findings-file"], "utf8")
      : values.findings || "[]";
    const findings = JSON.parse(rawFindings);
    const result = await runFindingsEngine({
      cwd: values.cwd || process.cwd(),
      parentIssueNumber: Number(values.parent),
      jiraParentKey: values["jira-parent"],
      repo: values.repo,
      targetBranch: values["target-branch"],
      stage: values.stage,
      findings,
      stagePass: values["stage-pass"] ? Number.parseInt(values["stage-pass"], 10) : 1,
      totalPasses: values["total-passes"] ? Number.parseInt(values["total-passes"], 10) : 1,
      workspaceId: values.workspace,
      reuseIdle: Boolean(values["reuse-idle"]),
      timeoutMs: values.timeout ? Number.parseInt(values.timeout, 10) : undefined,
      ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "quality-loop") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        parent: { type: "string" },
        "jira-parent": { type: "string" },
        repo: { type: "string" },
        "target-branch": { type: "string" },
        "base-branch": { type: "string" },
        "start-stage": { type: "string" },
        "max-total-passes": { type: "string" },
        workspace: { type: "string" },
        "reuse-idle": { type: "boolean" },
        timeout: { type: "string" },
        "temp-base": { type: "string" },
      },
      strict: true,
    });
    const result = await runQualityLoop({
      cwd: values.cwd || process.cwd(),
      parentIssueNumber: Number(values.parent),
      jiraParentKey: values["jira-parent"],
      repo: values.repo,
      targetBranch: values["target-branch"],
      baseBranch: values["base-branch"],
      startStage: values["start-stage"] || "review",
      maxTotalPasses: values["max-total-passes"] ? Number.parseInt(values["max-total-passes"], 10) : 3,
      workspaceId: values.workspace,
      reuseIdle: Boolean(values["reuse-idle"]),
      timeoutMs: values.timeout ? Number.parseInt(values.timeout, 10) : undefined,
      ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "finalize") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        mode: { type: "string" },
        parent: { type: "string" },
        "jira-parent": { type: "string" },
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
      jiraParentKey: values["jira-parent"],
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
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "classify") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        prompt: { type: "string" },
        "prompt-file": { type: "string" },
      },
      strict: true,
    });
    const promptText = await resolvePromptText(values.prompt, values["prompt-file"]);
    const result = await classifyPrompt({
      cwd: values.cwd || process.cwd(),
      prompt: promptText,
    });
    return { exitCode: 0, payload: { ok: true, ...result } };
  }

  if (command === "spec-check") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        "plan-file": { type: "string" },
      },
      strict: true,
    });
    if (!values["plan-file"]) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --plan-file option." } };
    }
    const plan = JSON.parse(await readFile(values["plan-file"], "utf8"));
    const result = await checkSpecConsistency({
      cwd: values.cwd || process.cwd(),
      spec: plan.spec,
      tickets: plan.tickets,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "publish-plan") {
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
    const result = await publishPlan({
      cwd: values.cwd || process.cwd(),
      repo: values.repo,
      mode: values.mode || "feat",
      spec: plan.spec,
      tickets: plan.tickets,
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "resume-state") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
        repo: { type: "string" },
        spec: { type: "string" },
      },
      strict: true,
    });
    if (!values.spec) {
      return { exitCode: 1, payload: { ok: false, error: "Missing required --spec option." } };
    }
    const specNum = Number(String(values.spec).replace(/^#/, ""));
    const result = await reconstructResumeState({
      cwd: values.cwd || process.cwd(),
      repo: values.repo,
      specIssueNumber: specNum,
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  if (command === "run") {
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
        "max-concurrency": { type: "string" },
        timeout: { type: "string" },
        "temp-base": { type: "string" },
      },
      strict: true,
    });
    const promptText = values.prompt || values["prompt-file"]
      ? await resolvePromptText(values.prompt, values["prompt-file"])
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
      maxConcurrency: values["max-concurrency"] ? Number.parseInt(values["max-concurrency"], 10) : undefined,
      timeoutMs: values.timeout ? Number.parseInt(values.timeout, 10) : undefined,
      ...(values["temp-base"] ? { tempBase: values["temp-base"] } : {}),
      ...deps,
    });
    return { exitCode: result.ok ? 0 : 1, payload: result };
  }

  return {
    exitCode: 1,
    payload: {
      ok: false,
      error: command
        ? `Unknown command: ${command}`
        : "Missing command. Expected: preflight | jira | github | herdr-spawn | herdr-status | herdr-prompt | herdr-read | herdr-cleanup | grill | worktree-branch | worktree-create | worktree-merge | worktree-cleanup | execute | finding-run | quality-loop | finalize | classify | spec-check | publish-plan | resume-state | run",
    },
  };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  runCliCommand(process.argv.slice(2))
    .then(({ exitCode, payload }) => writeJson(payload, exitCode))
    .catch((err) => writeJson({ ok: false, error: err?.message ?? String(err) }, 1));
}
