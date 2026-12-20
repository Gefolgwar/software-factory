import { exec as shellExec } from "node:child_process";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";
import { createGitHubClient } from "./github.mjs";
import { createJiraClient } from "./jira.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import {
  cleanupTicketWorktree,
  createTicketWorktree,
  mergeTicketWorktree,
  resolveTargetBranch,
} from "./worktree.mjs";

function runShellCheck(command, cwd, env) {
  return new Promise((resolve) => {
    shellExec(command, { cwd, env, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({
          ok: false,
          command,
          exitCode: typeof err.code === "number" ? err.code : 1,
          output: (stderr || stdout || err.message).trim(),
        });
        return;
      }
      resolve({ ok: true, command, exitCode: 0, output: (stdout || "").trim() });
    });
  });
}

async function runConfiguredChecks(checks, cwd, env) {
  const commands = [checks.test, checks.lint, checks.typecheck].filter(Boolean);
  const results = [];
  for (const command of commands) {
    const res = await runShellCheck(command, cwd, env);
    results.push(res);
    if (!res.ok) {
      return { ok: false, results };
    }
  }
  return { ok: true, results };
}

function extractJiraKey(issue) {
  const text = `${issue.title || ""}\n${issue.body || ""}`;
  const match = text.match(/\b([A-Z][A-Z0-9_]+-\d+)\b/);
  return match ? match[1] : null;
}

function buildImplementerPrompt(issue, targetBranch, checks) {
  return [
    `Implement Ticket #${issue.number}: ${issue.title}`,
    "",
    "Instructions:",
    "- Follow /tdd (red -> green vertical slices) and docs/contribution.md.",
    `- Target branch is \`${targetBranch}\`. Work only inside this isolated worktree.`,
    "- Do NOT write factory Markdown, HTML reports, or scan directories inside the repo.",
    `- Before finishing, ensure checks pass: test (\`${checks.test}\`), lint (\`${checks.lint}\`).`,
    "",
    issue.body || "",
  ].join("\n");
}

async function loadConfig(cwd) {
  const raw = JSON.parse(await readFile(path.join(cwd, ".claude", "factory.json"), "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const msg = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${msg}`);
  }
  return validation.config;
}

export async function runFrontierExecutor({
  cwd = process.cwd(),
  parentIssueNumber,
  repo,
  mode = "feat",
  slug,
  jiraKeyMap = {},
  maxConcurrency,
  workspaceId,
  reuseIdle = false,
  timeoutMs = 120_000,
  tempBase = path.join(tmpdir(), "sf-worktrees"),
  pollIntervalMs = 500,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec,
} = {}) {
  if (!parentIssueNumber) {
    throw new Error("parentIssueNumber is required.");
  }

  const config = await loadConfig(cwd);
  const concurrencyCap = maxConcurrency ?? config.maxConcurrency ?? 3;

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const jira = createJiraClient({ env, config, fetch: fetchFn });
  const coordinator = createHerdrCoordinator({
    ...(exec ? { exec } : {}),
    env,
    tempDir: tempBase,
    pollIntervalMs,
  });

  const branchInfo = await resolveTargetBranch({
    cwd,
    mode,
    slug: slug || `spec-${parentIssueNumber}`,
    defaultBranch: config.git.defaultBranch,
    branchPattern: config.git.branchPattern,
    ...(gitExec ? { exec: gitExec } : {}),
    env,
  });

  const targetBranch = branchInfo.branch;
  const completed = [];
  const failed = [];
  const inFlight = new Map();
  const attempted = new Set();
  let mergeQueue = Promise.resolve();

  function enqueueMerge(fn) {
    const next = mergeQueue.then(fn, fn);
    mergeQueue = next.catch(() => {});
    return next;
  }

  async function processTicket(issue) {
    const fullIssue = await gh.getIssue(issue.number);
    const jiraKey = jiraKeyMap[issue.number] || extractJiraKey(fullIssue);
    let wt = null;
    let pane = null;

    try {
      await gh.addLabels(issue.number, ["in-progress"]);
      if (jiraKey) {
        await jira.transitionIssue(jiraKey, "inProgress").catch(() => {});
      }

      wt = await createTicketWorktree({
        cwd,
        targetBranch,
        issueNumber: issue.number,
        tempBase,
        ...(gitExec ? { exec: gitExec } : {}),
        env,
      });

      pane = await coordinator.acquireClaudePane({
        name: `sf-ticket-${issue.number}`,
        cwd: wt.worktreePath,
        workspaceId,
        reuseIdle,
        excludePaneIds: [...inFlight.values()].map((entry) => entry.paneId).filter(Boolean),
      });
      if (inFlight.has(issue.number)) {
        inFlight.get(issue.number).paneId = pane.paneId;
      }

      const prompt = buildImplementerPrompt(fullIssue, targetBranch, config.checks);
      await coordinator.sendPrompt(pane.paneId, prompt, { wait: true, timeoutMs });
      const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
      if (!waitRes.ok) {
        throw new Error(`Agent pane ${pane.paneId} stopped with ${waitRes.reason}`);
      }

      const checkRes = await runConfiguredChecks(config.checks, wt.worktreePath, env);
      if (!checkRes.ok) {
        const failedCheck = checkRes.results.find((r) => !r.ok);
        throw new Error(`Verification failed (${failedCheck.command}): ${failedCheck.output}`);
      }

      const merged = await enqueueMerge(() =>
        mergeTicketWorktree({
          cwd,
          targetBranch,
          worktreePath: wt.worktreePath,
          worktreeBranch: wt.branch,
          title: fullIssue.title,
          issueNumber: issue.number,
          jiraKey,
          ...(gitExec ? { exec: gitExec } : {}),
          env,
        })
      );

      if (!merged.ok) {
        throw new Error(
          merged.conflict
            ? `Merge conflict on ${merged.conflictFiles.join(", ") || "unknown files"}`
            : merged.error
        );
      }

      const checkSummary = checkRes.results.map((r) => `\`${r.command}\` (exit 0)`).join(", ");
      const commentBody = [
        `Integrated commit ${merged.commitSha} into \`${targetBranch}\`.`,
        `Verification: ${checkSummary}`,
        jiraKey ? `Jira: ${jiraKey}` : null,
      ]
        .filter(Boolean)
        .join("\n");

      await gh.closeIssue(issue.number, { comment: commentBody });

      if (jiraKey) {
        await jira.addWorklog(jiraKey, {
          timeSpent: "5m",
          comment: `Pane ${pane.paneId} merged commit ${merged.commitSha} into ${targetBranch}. Checks: ${checkSummary}`,
        });
        await jira.transitionIssue(jiraKey, "done");
      }

      completed.push({
        issueNumber: issue.number,
        jiraKey,
        commitSha: merged.commitSha,
        targetBranch,
      });
    } catch (err) {
      failed.push({
        issueNumber: issue.number,
        jiraKey,
        error: err.message,
      });
    } finally {
      if (pane && !pane.reused) {
        await coordinator.closePane(pane.paneId).catch(() => {});
      }
      if (wt) {
        await cleanupTicketWorktree({
          cwd,
          worktreePath: wt.worktreePath,
          worktreeBranch: wt.branch,
          ...(gitExec ? { exec: gitExec } : {}),
          env,
        }).catch(() => {});
      }
      inFlight.delete(issue.number);
    }
  }

  try {
    while (true) {
      if (inFlight.size < concurrencyCap) {
        const frontier = await gh.getFrontier(parentIssueNumber, {
          excludeLabels: ["in-progress", "ready-for-human"],
        });
        for (const candidate of frontier) {
          if (inFlight.size >= concurrencyCap) break;
          if (inFlight.has(candidate.number) || attempted.has(candidate.number)) continue;
          attempted.add(candidate.number);
          const entry = { paneId: null, promise: null };
          inFlight.set(candidate.number, entry);
          entry.promise = processTicket(candidate);
        }
      }

      if (inFlight.size === 0) {
        break;
      }

      await Promise.race([...inFlight.values()].map((e) => e.promise));
    }
  } finally {
    await coordinator.cleanup().catch(() => {});
  }

  return {
    ok: failed.length === 0,
    targetBranch,
    mode: branchInfo.mode,
    completed,
    failed,
  };
}
