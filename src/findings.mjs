import { tmpdir } from "node:os";
import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { safeEmit } from "./journal.mjs";
import { discoverSkills, formatSkillInstructions, selectRelevantSkills } from "./skills.mjs";
import {
  defaultExec,
  loadConfig,
  runConfiguredChecks,
  STAGE_LABELS,
} from "./shared.mjs";
import {
  cleanupTicketWorktree,
  createTicketWorktree,
  formatCommitMessage,
  mergeTicketWorktree,
} from "./worktree.mjs";

export { STAGE_LABELS };

export function mapStageToLabel(stage) {
  const key = String(stage ?? "").trim().toLowerCase();
  const label = STAGE_LABELS[key];
  if (!label) {
    throw new Error(`Invalid finding stage "${stage}". Expected review | architecture | security.`);
  }
  return label;
}

export function formatFixReport({ rootCause, changesMade, commitSha, verificationOutput } = {}) {
  const normalizedRootCause = String(rootCause ?? "").trim();
  const normalizedChanges = String(changesMade ?? "").trim();
  const sha = String(commitSha ?? "").trim();
  const normalizedVerification = String(verificationOutput ?? "").trim();
  if (!normalizedRootCause || !normalizedChanges || !sha || !normalizedVerification) {
    throw new Error("Fix Report requires rootCause, changesMade, commitSha, and verificationOutput.");
  }
  return [
    "## Fix Report",
    "",
    `- **Root Cause:** ${normalizedRootCause}`,
    `- **Changes Made:** ${normalizedChanges}`,
    `- **Commit SHA:** ${sha}`,
    `- **Verification Output:** ${normalizedVerification}`,
  ].join("\n");
}

function parseFixerOutput(text, fallbackTitle) {
  const raw = String(text ?? "");
  const rcMatch = raw.match(/ROOT_CAUSE:\s*(.+)/i);
  const cmMatch = raw.match(/CHANGES_MADE:\s*(.+)/i);
  return {
    rootCause: rcMatch ? rcMatch[1].trim() : `Identified in finding: ${fallbackTitle}`,
    changesMade: cmMatch ? cmMatch[1].trim() : `Resolved finding "${fallbackTitle}" in isolated worktree.`,
  };
}

function buildFixerPrompt(finding, issueNumber, stageLabel, targetBranch, workPath, checks, selectedSkills = [], useWorktree = true) {
  const skillBlock = formatSkillInstructions(selectedSkills);
  return [
    `Fix Finding #${issueNumber} [${stageLabel}]: ${finding.title}`,
    "",
    "Instructions:",
    "- Follow /tdd and docs/constitution.md." + (useWorktree ? " Work only inside this isolated worktree." : ""),
    ...(skillBlock ? ["", skillBlock, ""] : []),
    useWorktree
      ? `- Worktree Path: \`${workPath}\`.`
      : `- Working directory: \`${workPath}\`. Target branch: \`${targetBranch}\`.`,
    useWorktree
      ? `- Target branch is \`${targetBranch}\`. Merge the latest \`${targetBranch}\` tip (\`git merge ${targetBranch}\`) before running final checks.`
      : `- Work directly on branch \`${targetBranch}\`.`,
    "- Do NOT write factory Markdown, HTML reports, or scan directories inside the repo.",
    "- All code comments, documentation, commit messages, PR descriptions, and anything published to GitHub or OpenProject MUST be in English, regardless of the conversation language with the user.",
    `- Ensure checks pass: test (\`${checks.test}\`), lint (\`${checks.lint}\`).`,
    "- Output lines starting with `ROOT_CAUSE:` and `CHANGES_MADE:` before finishing.",
    "",
    finding.file ? `File: ${finding.file}` : null,
    finding.severity ? `Severity: ${finding.severity}` : null,
    finding.description || "",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

function buildFindingIssueBody(finding, stageLabel, openProjectKey) {
  return [
    `Stage: \`${stageLabel}\``,
    finding.severity ? `Severity: \`${finding.severity}\`` : null,
    finding.file ? `File: \`${finding.file}\`` : null,
    openProjectKey ? `OpenProject: ${openProjectKey}` : null,
    "",
    finding.description || finding.title,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export async function runFindingsEngine({
  cwd = process.cwd(),
  parentIssueNumber,
  opParentKey,
  repo,
  targetBranch,
  stage,
  findings = [],
  stagePass = 1,
  totalPasses = 1,
  maxTotalPasses = 3,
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
  if (!parentIssueNumber) throw new Error("parentIssueNumber is required.");
  if (!targetBranch) throw new Error("targetBranch is required.");

  const stageLabel = mapStageToLabel(stage);
  const config = await loadConfig(cwd);
  const project = config.openproject.project;
  const useWorktree = (worktree !== undefined ? Boolean(worktree) : config.worktree) ?? true;
  const resolvedPoolOnly = poolOnly ?? config.herdr?.poolOnly ?? false;
  const resolvedWorkspaceId = workspaceId || (resolvedPoolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);
  const skillsCatalog = await discoverSkills({
    projectName: config.openproject.project,
    cwd,
  }).catch(() => ({ all: [] }));
  const maxStagePasses = config.maxReworkPasses ?? 2;
  const resolvedGitExec = gitExec || defaultExec;

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const op = opParentKey ? createOpenProjectClient({ env, config, fetch: fetchFn }) : null;
  const coordinator = createHerdrCoordinator({
    ...(exec ? { exec } : {}),
    env,
    tempDir: tempBase,
    pollIntervalMs,
  });

  const resolved = [];
  const escalatedFindings = [];
  const createdRecords = [];

  for (const finding of findings) {
    const title = finding.title || `Finding (${stageLabel})`;
    let issueNumber = finding.issueNumber;
    let issueUrl = finding.issueUrl || null;
    let openProjectKey = finding.openProjectKey || null;
    let createdNewIssue = false;

    if (!issueNumber) {
      const created = await gh.createSubIssue({
        parentNumber: parentIssueNumber,
        title,
        body: buildFindingIssueBody(finding, stageLabel),
        labels: [stageLabel, "ready-for-agent"],
      });
      issueNumber = created.number;
      issueUrl = created.url;
      createdNewIssue = true;
    }

    if (op && !openProjectKey) {
      const subTask = await op.createSubTask({
        parentKey: opParentKey,
        summary: `[${stageLabel}] ${title}`,
        description: [finding.description || title, issueUrl ? `GitHub: ${issueUrl}` : null].filter(Boolean).join("\n"),
      });
      openProjectKey = subTask.key;
      if (issueUrl) {
        await op.linkGitHubUrl(openProjectKey, { url: issueUrl, title: `GH #${issueNumber}: ${title}` }).catch(() => {});
      }
      if (createdNewIssue) {
        await gh.updateIssue(issueNumber, {
          body: buildFindingIssueBody(finding, stageLabel, openProjectKey),
        }).catch(() => {});
      } else {
        await gh.addComment(issueNumber, `OpenProject: ${openProjectKey}`).catch(() => {});
      }
    }

    createdRecords.push({ finding, issueNumber, issueUrl, openProjectKey });
  }

  const capExceeded = stagePass > maxStagePasses || totalPasses > maxTotalPasses;
  if (capExceeded && createdRecords.length > 0) {
    for (const rec of createdRecords) {
      await gh.addLabels(rec.issueNumber, ["ready-for-human"]);
      await gh.addComment(
        rec.issueNumber,
        `Escalated to \`ready-for-human\`: rework cap exceeded (stage pass ${stagePass}/${maxStagePasses}, pipeline pass ${totalPasses}/${maxTotalPasses}).`
      );
      if (op && rec.openProjectKey) {
        await op.transitionWorkPackage(rec.openProjectKey, "blocked");
      }
      await safeEmit(journal, {
        project,
        stage,
        task: {
          issueNumber: rec.issueNumber,
          title: rec.finding.title || `Finding #${rec.issueNumber}`,
          url: rec.issueUrl,
          opKey: rec.openProjectKey,
        },
        state: "waiting_human",
        detail: `Rework cap exceeded (stage ${stagePass}/${maxStagePasses}, total ${totalPasses}/${maxTotalPasses})`,
      });
      escalatedFindings.push({
        issueNumber: rec.issueNumber,
        openProjectKey: rec.openProjectKey,
        stageLabel,
        reason: `Rework cap exceeded (stage ${stagePass}/${maxStagePasses}, total ${totalPasses}/${maxTotalPasses})`,
      });
    }
    return {
      ok: false,
      escalated: true,
      stage,
      stageLabel,
      resolved,
      escalatedFindings,
    };
  }

  try {
    for (const rec of createdRecords) {
      let wt = null;
      let pane = null;
      let activeAgent = null;
      const task = {
        issueNumber: rec.issueNumber,
        title: rec.finding.title || `Finding #${rec.issueNumber}`,
        url: rec.issueUrl,
        opKey: rec.openProjectKey,
      };
      try {
        await safeEmit(journal, {
          project,
          stage,
          task,
          state: "running",
          detail: `Fixing ${stageLabel} finding`,
        });
        await gh.addLabels(rec.issueNumber, ["in-progress"]);
        if (op && rec.openProjectKey) {
          await op.transitionWorkPackage(rec.openProjectKey, "inProgress").catch(() => {});
        }

        if (useWorktree) {
          wt = await createTicketWorktree({
            cwd,
            targetBranch,
            issueNumber: rec.issueNumber,
            tempBase,
            ...(gitExec ? { exec: gitExec } : {}),
            env,
          });
        }

        const workingDir = useWorktree ? wt.worktreePath : cwd;

        pane = await coordinator.acquireClaudePane({
          name: `sf-fix-${rec.issueNumber}`,
          cwd: workingDir,
          workspaceId: resolvedWorkspaceId,
          reuseIdle,
          poolOnly: resolvedPoolOnly,
          waitForIdleMs: resolvedPoolOnly ? timeoutMs : 0,
        });
        activeAgent = {
          paneId: pane.paneId,
          harness: pane.agent ?? null,
          model: null,
          reused: Boolean(pane.reused),
        };
        await safeEmit(journal, {
          project,
          stage,
          task,
          state: "running",
          agent: activeAgent,
          detail: "Fixer agent is working on the finding",
        });

        const selectedSkills = selectRelevantSkills(skillsCatalog, {
          text: `${rec.finding.title || ""}\n${rec.finding.file || ""}\n${rec.finding.description || ""}`,
          defaults: ["tdd"],
          explicit: config.skills || [],
        });
        const prompt = buildFixerPrompt(rec.finding, rec.issueNumber, stageLabel, targetBranch, workingDir, config.checks, selectedSkills, useWorktree);
        await coordinator.sendPrompt(pane.paneId, prompt, { wait: true, timeoutMs });
        const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
        if (!waitRes.ok) {
          throw new Error(`Fixer pane ${pane.paneId} stopped with ${waitRes.reason}`);
        }

        const readRes = await coordinator.readOutput(pane.paneId, { lines: 120, source: "recent-unwrapped" });
        const parsedReport = parseFixerOutput(readRes.text, rec.finding.title);

        const checkRes = await runConfiguredChecks(config.checks, workingDir, env);
        if (!checkRes.ok) {
          const failedCheck = checkRes.results.find((r) => !r.ok);
          throw new Error(`Verification failed (${failedCheck.command}): ${failedCheck.output}`);
        }

        let commitSha;
        let verificationOutput;

        if (useWorktree) {
          const preMergeRes = await resolvedGitExec("git", ["rev-parse", targetBranch], { cwd, env });
          const preMergeSha = preMergeRes.exitCode === 0 ? preMergeRes.stdout.trim() : null;

          const merged = await mergeTicketWorktree({
            cwd,
            targetBranch,
            worktreePath: wt.worktreePath,
            worktreeBranch: wt.branch,
            title: `fix(${stage}): ${rec.finding.title}`,
            issueNumber: rec.issueNumber,
            openProjectKey: rec.openProjectKey,
            ...(gitExec ? { exec: gitExec } : {}),
            env,
          });
          if (!merged.ok) {
            throw new Error(
              merged.conflict
                ? `Merge conflict on ${merged.conflictFiles.join(", ") || "unknown files"}`
                : merged.error
            );
          }

          const postMergeChecks = await runConfiguredChecks(config.checks, cwd, env);
          if (!postMergeChecks.ok) {
            if (preMergeSha) {
              await resolvedGitExec("git", ["reset", "--hard", preMergeSha], { cwd, env });
            }
            const failedCheck = postMergeChecks.results.find((r) => !r.ok);
            throw new Error(`Post-merge verification failed (${failedCheck.command}): ${failedCheck.output}`);
          }

          commitSha = merged.commitSha;
          verificationOutput = postMergeChecks.results.map((r) => `\`${r.command}\` (exit 0)`).join(", ");
        } else {
          const statusRes = await resolvedGitExec("git", ["status", "--porcelain"], { cwd, env });
          if (statusRes.exitCode === 0 && statusRes.stdout.trim().length > 0) {
            await resolvedGitExec("git", ["add", "-A"], { cwd, env });
            const commitMsg = formatCommitMessage({
              title: `fix(${stage}): ${rec.finding.title}`,
              issueNumber: rec.issueNumber,
              openProjectKey: rec.openProjectKey,
            });
            const commitRes = await resolvedGitExec("git", ["commit", "-m", commitMsg], { cwd, env });
            if (commitRes.exitCode !== 0) {
              throw new Error((commitRes.stderr || commitRes.stdout || "git commit failed").trim());
            }
          }
          const headRes = await resolvedGitExec("git", ["rev-parse", "HEAD"], { cwd, env });
          commitSha = headRes.exitCode === 0 ? headRes.stdout.trim() : "HEAD";
          verificationOutput = checkRes.results.map((r) => `\`${r.command}\` (exit 0)`).join(", ");
        }

        const fixReportBody = formatFixReport({
          rootCause: parsedReport.rootCause,
          changesMade: parsedReport.changesMade,
          commitSha,
          verificationOutput,
        });

        await gh.removeLabel(rec.issueNumber, "in-progress").catch(() => {});
        await gh.addComment(rec.issueNumber, fixReportBody);
        await gh.closeIssue(rec.issueNumber);

        if (op && rec.openProjectKey) {
          await op.addWorklog(rec.openProjectKey, {
            timeSpent: "3m",
            comment: `Pane ${pane.paneId} resolved ${stageLabel} #${rec.issueNumber} at commit ${commitSha}. Verification: ${verificationOutput}`,
          });
          await op.transitionWorkPackage(rec.openProjectKey, "done");
        }

        resolved.push({
          issueNumber: rec.issueNumber,
          issueUrl: rec.issueUrl,
          openProjectKey: rec.openProjectKey,
          stageLabel,
          commitSha,
          fixReport: fixReportBody,
        });
        await safeEmit(journal, {
          project,
          stage,
          task,
          state: "done",
          agent: activeAgent,
          detail: `Finding fixed at commit ${commitSha}`,
        });
      } catch (err) {
        await gh.removeLabel(rec.issueNumber, "in-progress").catch(() => {});
        await gh.addLabels(rec.issueNumber, ["ready-for-human"]).catch(() => {});
        await gh.addComment(rec.issueNumber, `Escalated to \`ready-for-human\`: ${err.message}`).catch(() => {});
        if (op && rec.openProjectKey) {
          await op.transitionWorkPackage(rec.openProjectKey, "blocked").catch(() => {});
        }
        escalatedFindings.push({
          issueNumber: rec.issueNumber,
          openProjectKey: rec.openProjectKey,
          stageLabel,
          reason: err.message,
        });
        await safeEmit(journal, {
          project,
          stage,
          task,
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
      }
    }
  } finally {
    await coordinator.cleanup().catch(() => {});
  }

  return {
    ok: escalatedFindings.length === 0,
    escalated: escalatedFindings.length > 0,
    stage,
    stageLabel,
    resolved,
    escalatedFindings,
  };
}
