import { tmpdir } from "node:os";
import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { createNullJournal, safeEmit } from "./journal.mjs";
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

function buildImplementerPrompt(issue, targetBranch, workPath, checks, selectedSkills = [], useWorktree = true, spec = null) {
  const skillBlock = formatSkillInstructions(selectedSkills);
  return [
    `Implement Ticket #${issue.number}: ${issue.title}`,
    "",
    "Instructions:",
    "- Follow the assigned TDD skill (red -> green vertical slices) and docs/constitution.md.",
    ...(skillBlock ? ["", skillBlock, ""] : []),
    spec && (spec.body || spec.title)
      ? `## Current Spec #${spec.number}: ${spec.title || ""}\n${spec.body || ""}\n\nIf the Spec was edited, follow the latest Spec text as authoritative over stale ticket wording.`
      : null,
    useWorktree
      ? `- Worktree Path: \`${workPath}\`. Work strictly inside this isolated worktree directory.`
      : `- Working directory: \`${workPath}\`. Target branch: \`${targetBranch}\`.`,
    useWorktree
      ? `- Target branch is \`${targetBranch}\`. Before running final checks, merge the latest \`${targetBranch}\` tip into your worktree branch (\`git merge ${targetBranch}\`) so integrated changes are verified.`
      : `- Work directly on branch \`${targetBranch}\`.`,
    "- Do NOT write factory Markdown, HTML reports, or scan directories inside the repo.",
    "- All code comments, documentation, commit messages, PR descriptions, and anything published to GitHub or OpenProject MUST be in English, regardless of the conversation language with the user.",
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
  journal,
} = {}) {
  if (!parentIssueNumber) {
    throw new Error("parentIssueNumber is required.");
  }

  const config = await loadConfig(cwd);
  const project = config.openproject.project;
  const live = journal || createNullJournal();
  const reportedTaskStates = new Map();
  async function emitTask(task, event) {
    if (!live.enabled) return;
    const key = String(task.opKey || task.issueNumber || task.id || task.title);
    const signature = JSON.stringify({
      state: event.state ?? null,
      agent: event.agent ?? null,
      detail: event.detail ?? "",
    });
    if (reportedTaskStates.get(key) === signature) return;
    reportedTaskStates.set(key, signature);
    await safeEmit(live, {
      project,
      mode,
      stage: "execute",
      task,
      ...event,
    });
  }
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
  const specIssue = await gh.getIssue(parentIssueNumber).catch(() => null);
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
    const task = {
      issueNumber: issue.number,
      title: fullIssue.title || issue.title || `Ticket #${issue.number}`,
      url: fullIssue.html_url || issue.url || null,
      opKey: openProjectKey,
    };
    let wt = null;
    let pane = null;
    let activeAgent = null;

    try {
      await emitTask(task, { state: "running", detail: "Ticket picked from the ready frontier" });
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

      await emitTask(task, {
        state: "waiting_agent",
        detail: "Waiting for a free Herdr pane",
      });
      pane = await coordinator.acquireClaudePane({
        name: `sf-ticket-${issue.number}`,
        cwd: workingDir,
        workspaceId: resolvedWorkspaceId,
        reuseIdle,
        poolOnly: resolvedPoolOnly,
        waitForIdleMs: resolvedPoolOnly ? timeoutMs : 0,
        excludePaneIds: () => [...inFlight.values()].map((entry) => entry.paneId).filter(Boolean),
      });
      activeAgent = {
        paneId: pane.paneId,
        harness: pane.agent ?? null,
        model: null,
        reused: Boolean(pane.reused),
      };
      await emitTask(task, {
        state: "running",
        agent: activeAgent,
        detail: "Agent is implementing the ticket",
      });
      if (inFlight.has(issue.number)) {
        inFlight.get(issue.number).paneId = pane.paneId;
      }

      const selectedSkills = selectRelevantSkills(skillsCatalog, {
        text: `${fullIssue.title}\n${fullIssue.body || ""}`,
        defaults: ["tdd"],
        explicit: config.skills || [],
      });
      const prompt = buildImplementerPrompt(fullIssue, targetBranch, workingDir, config.checks, selectedSkills, useWorktree, specIssue);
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
      await emitTask(task, {
        state: "done",
        agent: activeAgent,
        detail: `Integrated ${commitSha} into ${targetBranch}`,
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
      await emitTask(task, {
        state: "waiting_human",
        agent: activeAgent,
        detail: err.message,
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
      if (pane?.reused) {
        coordinator.releasePane?.(pane.paneId);
      }
      inFlight.delete(issue.number);
    }
  }

  async function loadFrontier() {
    const excludeLabels = ["in-progress", "ready-for-human"];
    if (!live.enabled) {
      return {
        frontier: await gh.getFrontier(parentIssueNumber, { excludeLabels }),
        blocked: [],
      };
    }
    const tree = await gh.getSpecTree(parentIssueNumber);
    const excluded = new Set(excludeLabels);
    return {
      frontier: tree.frontier.filter((issue) => !issue.labels.some((label) => excluded.has(label))),
      blocked: tree.subIssues.filter(
        (issue) =>
          issue.state === "open" &&
          issue.openBlockers.length > 0 &&
          !issue.labels.some((label) => excluded.has(label))
      ),
    };
  }

  try {
    while (true) {
      if (inFlight.size < concurrencyCap) {
        const { frontier, blocked } = await loadFrontier();
        for (const sub of blocked) {
          await emitTask(
            {
              issueNumber: sub.number,
              title: sub.title,
              url: sub.url,
              opKey: extractOpenProjectKey(sub),
            },
            {
              state: "waiting_dependency",
              detail: `Waiting for blocker(s): ${sub.openBlockers.map((n) => `#${n}`).join(", ")}`,
            }
          );
        }
        for (const candidate of frontier) {
          if (inFlight.size >= concurrencyCap) {
            await emitTask(
              {
                issueNumber: candidate.number,
                title: candidate.title,
                url: candidate.url,
                opKey: extractOpenProjectKey(candidate),
              },
              {
                state: "waiting_agent",
                detail: "All Herdr panes are busy; the ticket is queued",
              }
            );
            continue;
          }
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
