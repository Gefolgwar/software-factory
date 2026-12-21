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
  formatCommitMessage,
  mergeTicketWorktree,
  resolveTargetBranch,
} from "./worktree.mjs";

function buildImplementerPrompt(issue, targetBranch, workPath, checks, selectedSkills = [], useWorktree = true) {
  const skillBlock = formatSkillInstructions(selectedSkills);
  return [
    `Implement Ticket #${issue.number}: ${issue.title}`,
    "",
    "Instructions:",
    "- Follow /tdd (red -> green vertical slices) and docs/constitution.md.",
    ...(skillBlock ? ["", skillBlock, ""] : []),
    useWorktree
      ? `- Worktree Path: \`${workPath}\`. Work strictly inside this isolated worktree directory.`
      : `- Working directory: \`${workPath}\`. Target branch: \`${targetBranch}\`.`,
    useWorktree
      ? `- Target branch is \`${targetBranch}\`. Before running final checks, merge the latest \`${targetBranch}\` tip into your worktree branch (\`git merge ${targetBranch}\`) so integrated changes are verified.`
      : `- Work directly on branch \`${targetBranch}\`.`,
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
  worktree,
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
  const useWorktree = (worktree !== undefined ? Boolean(worktree) : config.worktree) ?? true;
  const resolvedPoolOnly = poolOnly ?? config.herdr?.poolOnly ?? false;
  const resolvedWorkspaceId = workspaceId || (resolvedPoolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);
  const skillsCatalog = await discoverSkills({
    projectName: config.openproject.project,
    cwd,
  }).catch(() => ({ all: [] }));
  const concurrencyCap = useWorktree ? (maxConcurrency ?? config.maxConcurrency ?? 3) : 1;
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

      if (useWorktree) {
        wt = await createTicketWorktree({
          cwd,
          targetBranch,
          issueNumber: issue.number,
          tempBase,
          ...(gitExec ? { exec: gitExec } : {}),
          env,
        });
      }

      const workingDir = useWorktree ? wt.worktreePath : cwd;

      pane = await coordinator.acquireClaudePane({
        name: `sf-ticket-${issue.number}`,
        cwd: workingDir,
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
      const prompt = buildImplementerPrompt(fullIssue, targetBranch, workingDir, config.checks, selectedSkills, useWorktree);
      await coordinator.sendPrompt(pane.paneId, prompt, { wait: true, timeoutMs });
      const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
      if (!waitRes.ok) {
        throw new Error(`Agent pane ${pane.paneId} stopped with ${waitRes.reason}`);
      }

      const checkRes = await runConfiguredChecks(config.checks, workingDir, env);
      if (!checkRes.ok) {
        const failedCheck = checkRes.results.find((r) => !r.ok);
        throw new Error(`Verification failed (${failedCheck.command}): ${failedCheck.output}`);
      }

      let commitSha;
      let checkSummary;

      if (useWorktree) {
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
        commitSha = merged.commitSha;
        checkSummary = merged.postMergeChecks.results
          .map((r) => `\`${r.command}\` (exit 0)`)
          .join(", ");
      } else {
        const statusRes = await resolvedGitExec("git", ["status", "--porcelain"], { cwd, env });
        if (statusRes.exitCode === 0 && statusRes.stdout.trim().length > 0) {
          await resolvedGitExec("git", ["add", "-A"], { cwd, env });
          const commitMsg = formatCommitMessage({
            title: fullIssue.title || `chore: integrate ticket #${issue.number}`,
            issueNumber: issue.number,
            openProjectKey,
          });
          const commitRes = await resolvedGitExec("git", ["commit", "-m", commitMsg], { cwd, env });
          if (commitRes.exitCode !== 0) {
            throw new Error((commitRes.stderr || commitRes.stdout || "git commit failed").trim());
          }
        }
        const headRes = await resolvedGitExec("git", ["rev-parse", "HEAD"], { cwd, env });
        commitSha = headRes.exitCode === 0 ? headRes.stdout.trim() : "HEAD";
        checkSummary = checkRes.results
          .map((r) => `\`${r.command}\` (exit 0)`)
          .join(", ");
      }
      const commentBody = [
        `Integrated commit ${commitSha} into \`${targetBranch}\`.`,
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
          comment: `Pane ${pane.paneId} merged commit ${commitSha} into ${targetBranch}. Checks: ${checkSummary}`,
        });
        await op.transitionWorkPackage(openProjectKey, "done");
      }

      completed.push({
        issueNumber: issue.number,
        openProjectKey,
        commitSha,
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
