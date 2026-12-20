import { tmpdir } from "node:os";
import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { discoverSkills, formatSkillInstructions, selectRelevantSkills } from "./skills.mjs";
import {
  defaultExec,
  extractOpenProjectKey,
  loadConfig,
  runConfiguredChecks,
} from "./shared.mjs";
import {
  cleanupTicketWorktree,
  createTicketWorktree,
  mergeTicketWorktree,
  resolveTargetBranch,
} from "./worktree.mjs";

function buildImplementerPrompt(issue, targetBranch, worktreePath, checks, selectedSkills = []) {
  const skillBlock = formatSkillInstructions(selectedSkills);
  return [
    `Implement Ticket #${issue.number}: ${issue.title}`,
    "",
    "Instructions:",
    "- Follow /tdd (red -> green vertical slices) and docs/constitution.md.",
    ...(skillBlock ? ["", skillBlock, ""] : []),
    `- Worktree Path: \`${worktreePath}\`. Work strictly inside this isolated worktree directory.`,
    `- Target branch is \`${targetBranch}\`. Before running final checks, merge the latest \`${targetBranch}\` tip into your worktree branch (\`git merge ${targetBranch}\`) so integrated changes are verified.`,
    "- Do NOT write factory Markdown, HTML reports, or scan directories inside the repo.",
    `- Before finishing, ensure checks pass: test (\`${checks.test}\`), lint (\`${checks.lint}\`).`,
    "",
    issue.body || "",
  ].join("\n");
}

export async function runFrontierExecutor({
  cwd = process.cwd(),
  parentIssueNumber,
  repo,
  mode = "feat",
  slug,
  maxConcurrency,
  workspaceId,
  reuseIdle = false,
  poolOnly,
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
  const resolvedPoolOnly = poolOnly ?? config.herdr?.poolOnly ?? false;
  const resolvedWorkspaceId = workspaceId || (resolvedPoolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);
  const skillsCatalog = await discoverSkills({
    projectName: config.openproject.project,
    cwd,
  }).catch(() => ({ all: [] }));
  const concurrencyCap = maxConcurrency ?? config.maxConcurrency ?? 3;
  const resolvedGitExec = gitExec || defaultExec;

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const op = createOpenProjectClient({ env, config, fetch: fetchFn });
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
    const openProjectKey = extractOpenProjectKey(fullIssue);
    let wt = null;
    let pane = null;

    try {
      await gh.addLabels(issue.number, ["in-progress"]);
      if (openProjectKey) {
        await op.transitionWorkPackage(openProjectKey, "inProgress").catch(() => {});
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
        workspaceId: resolvedWorkspaceId,
        reuseIdle,
        poolOnly: resolvedPoolOnly,
        waitForIdleMs: resolvedPoolOnly ? timeoutMs : 0,
        excludePaneIds: () => [...inFlight.values()].map((entry) => entry.paneId).filter(Boolean),
      });
      if (inFlight.has(issue.number)) {
        inFlight.get(issue.number).paneId = pane.paneId;
      }

      const selectedSkills = selectRelevantSkills(skillsCatalog, {
        text: `${fullIssue.title}\n${fullIssue.body || ""}`,
        defaults: ["tdd"],
        explicit: config.skills || [],
      });
      const prompt = buildImplementerPrompt(fullIssue, targetBranch, wt.worktreePath, config.checks, selectedSkills);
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

      const merged = await enqueueMerge(async () => {
        const preMergeRes = await resolvedGitExec("git", ["rev-parse", targetBranch], { cwd, env });
        const preMergeSha = preMergeRes.exitCode === 0 ? preMergeRes.stdout.trim() : null;

        const mergeRes = await mergeTicketWorktree({
          cwd,
          targetBranch,
          worktreePath: wt.worktreePath,
          worktreeBranch: wt.branch,
          title: fullIssue.title,
          issueNumber: issue.number,
          openProjectKey,
          ...(gitExec ? { exec: gitExec } : {}),
          env,
        });
        if (!mergeRes.ok) {
          return mergeRes;
        }

        const postMergeChecks = await runConfiguredChecks(config.checks, cwd, env);
        if (!postMergeChecks.ok) {
          if (preMergeSha) {
            await resolvedGitExec("git", ["reset", "--hard", preMergeSha], { cwd, env });
          }
          const failedCheck = postMergeChecks.results.find((r) => !r.ok);
          return {
            ok: false,
            conflict: false,
            error: `Post-merge verification failed (${failedCheck.command}): ${failedCheck.output}`,
          };
        }

        return { ...mergeRes, postMergeChecks };
      });

      if (!merged.ok) {
        throw new Error(
          merged.conflict
            ? `Merge conflict on ${merged.conflictFiles.join(", ") || "unknown files"}`
            : merged.error
        );
      }

      const checkSummary = merged.postMergeChecks.results
        .map((r) => `\`${r.command}\` (exit 0)`)
        .join(", ");
      const commentBody = [
        `Integrated commit ${merged.commitSha} into \`${targetBranch}\`.`,
        `Verification: ${checkSummary}`,
        openProjectKey ? `OpenProject: ${openProjectKey}` : null,
      ]
        .filter(Boolean)
        .join("\n");

      await gh.removeLabel(issue.number, "in-progress").catch(() => {});
      await gh.closeIssue(issue.number, { comment: commentBody });

      if (openProjectKey) {
        await op.addWorklog(openProjectKey, {
          timeSpent: "5m",
          comment: `Pane ${pane.paneId} merged commit ${merged.commitSha} into ${targetBranch}. Checks: ${checkSummary}`,
        });
        await op.transitionWorkPackage(openProjectKey, "done");
      }

      completed.push({
        issueNumber: issue.number,
        openProjectKey,
        commitSha: merged.commitSha,
        targetBranch,
        verification: checkSummary,
      });
    } catch (err) {
      await gh.removeLabel(issue.number, "in-progress").catch(() => {});
      await gh.addLabels(issue.number, ["ready-for-human"]).catch(() => {});
      await gh.addComment(issue.number, `Execution failed: ${err.message}`).catch(() => {});
      if (openProjectKey) {
        await op.transitionWorkPackage(openProjectKey, "blocked").catch(() => {});
      }
      failed.push({
        issueNumber: issue.number,
        openProjectKey,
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
