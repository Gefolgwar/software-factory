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
} from "./worktree.mjs";

export const STAGE_LABELS = {
  review: "factory:review",
  architecture: "factory:architecture",
  security: "factory:security",
};

export function mapStageToLabel(stage) {
  const key = String(stage ?? "").trim().toLowerCase();
  const label = STAGE_LABELS[key];
  if (!label) {
    throw new Error(`Invalid finding stage "${stage}". Expected review | architecture | security.`);
  }
  return label;
}

export function formatFixReport({ rootCause, changesMade, commitSha, verificationOutput } = {}) {
  const rc = String(rootCause ?? "").trim();
  const cm = String(changesMade ?? "").trim();
  const sha = String(commitSha ?? "").trim();
  const vo = String(verificationOutput ?? "").trim();
  if (!rc || !cm || !sha || !vo) {
    throw new Error("Fix Report requires rootCause, changesMade, commitSha, and verificationOutput.");
  }
  return [
    "## Fix Report",
    "",
    `- **Root Cause:** ${rc}`,
    `- **Changes Made:** ${cm}`,
    `- **Commit SHA:** ${sha}`,
    `- **Verification Output:** ${vo}`,
  ].join("\n");
}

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

async function loadConfig(cwd) {
  const raw = JSON.parse(await readFile(path.join(cwd, ".claude", "factory.json"), "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const msg = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${msg}`);
  }
  return validation.config;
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

function buildFixerPrompt(finding, issueNumber, stageLabel, targetBranch, checks) {
  return [
    `Fix Finding #${issueNumber} [${stageLabel}]: ${finding.title}`,
    "",
    "Instructions:",
    "- Follow /tdd and docs/contribution.md. Work only inside this isolated worktree.",
    `- Target branch is \`${targetBranch}\`.`,
    "- Do NOT write factory Markdown, HTML reports, or scan directories inside the repo.",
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

function buildFindingIssueBody(finding, stageLabel, jiraKey) {
  return [
    `Stage: \`${stageLabel}\``,
    finding.severity ? `Severity: \`${finding.severity}\`` : null,
    finding.file ? `File: \`${finding.file}\`` : null,
    jiraKey ? `Jira: ${jiraKey}` : null,
    "",
    finding.description || finding.title,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export async function runFindingsEngine({
  cwd = process.cwd(),
  parentIssueNumber,
  jiraParentKey,
  repo,
  targetBranch,
  stage,
  findings = [],
  stagePass = 1,
  totalPasses = 1,
  maxTotalPasses = 3,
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
  if (!parentIssueNumber) throw new Error("parentIssueNumber is required.");
  if (!targetBranch) throw new Error("targetBranch is required.");

  const stageLabel = mapStageToLabel(stage);
  const config = await loadConfig(cwd);
  const maxStagePasses = config.maxReworkPasses ?? 2;

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const jira = jiraParentKey ? createJiraClient({ env, config, fetch: fetchFn }) : null;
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
    let jiraKey = finding.jiraKey || null;

    if (!issueNumber) {
      const created = await gh.createSubIssue({
        parentNumber: parentIssueNumber,
        title,
        body: buildFindingIssueBody(finding, stageLabel),
        labels: [stageLabel, "ready-for-agent"],
      });
      issueNumber = created.number;
      issueUrl = created.url;
    }

    if (jira && !jiraKey) {
      const subTask = await jira.createSubTask({
        parentKey: jiraParentKey,
        summary: `[${stageLabel}] ${title}`,
        description: [finding.description || title, issueUrl ? `GitHub: ${issueUrl}` : null].filter(Boolean).join("\n"),
        labels: [stageLabel.replace(":", "-")],
      });
      jiraKey = subTask.key;
      if (issueUrl) {
        await jira.linkGitHubUrl(jiraKey, { url: issueUrl, title: `GH #${issueNumber}: ${title}` }).catch(() => {});
      }
    }

    createdRecords.push({ finding, issueNumber, issueUrl, jiraKey });
  }

  const capExceeded = stagePass > maxStagePasses || totalPasses > maxTotalPasses;
  if (capExceeded && createdRecords.length > 0) {
    for (const rec of createdRecords) {
      await gh.addLabels(rec.issueNumber, ["ready-for-human"]);
      await gh.addComment(
        rec.issueNumber,
        `Escalated to \`ready-for-human\`: rework cap exceeded (stage pass ${stagePass}/${maxStagePasses}, pipeline pass ${totalPasses}/${maxTotalPasses}).`
      );
      if (jira && rec.jiraKey) {
        await jira.transitionIssue(rec.jiraKey, "blocked");
      }
      escalatedFindings.push({
        issueNumber: rec.issueNumber,
        jiraKey: rec.jiraKey,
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
      try {
        await gh.addLabels(rec.issueNumber, ["in-progress"]);
        if (jira && rec.jiraKey) {
          await jira.transitionIssue(rec.jiraKey, "inProgress").catch(() => {});
        }

        wt = await createTicketWorktree({
          cwd,
          targetBranch,
          issueNumber: rec.issueNumber,
          tempBase,
          ...(gitExec ? { exec: gitExec } : {}),
          env,
        });

        pane = await coordinator.acquireClaudePane({
          name: `sf-fix-${rec.issueNumber}`,
          cwd: wt.worktreePath,
          workspaceId,
          reuseIdle,
        });

        const prompt = buildFixerPrompt(rec.finding, rec.issueNumber, stageLabel, targetBranch, config.checks);
        await coordinator.sendPrompt(pane.paneId, prompt, { wait: true, timeoutMs });
        const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
        if (!waitRes.ok) {
          throw new Error(`Fixer pane ${pane.paneId} stopped with ${waitRes.reason}`);
        }

        const readRes = await coordinator.readOutput(pane.paneId, { lines: 120, source: "recent-unwrapped" });
        const parsedReport = parseFixerOutput(readRes.text, rec.finding.title);

        const checkRes = await runConfiguredChecks(config.checks, wt.worktreePath, env);
        if (!checkRes.ok) {
          const failedCheck = checkRes.results.find((r) => !r.ok);
          throw new Error(`Verification failed (${failedCheck.command}): ${failedCheck.output}`);
        }

        const merged = await mergeTicketWorktree({
          cwd,
          targetBranch,
          worktreePath: wt.worktreePath,
          worktreeBranch: wt.branch,
          title: `fix(${stage}): ${rec.finding.title}`,
          issueNumber: rec.issueNumber,
          jiraKey: rec.jiraKey,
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

        const verificationOutput = checkRes.results.map((r) => `\`${r.command}\` (exit 0)`).join(", ");
        const fixReportBody = formatFixReport({
          rootCause: parsedReport.rootCause,
          changesMade: parsedReport.changesMade,
          commitSha: merged.commitSha,
          verificationOutput,
        });

        await gh.addComment(rec.issueNumber, fixReportBody);
        await gh.closeIssue(rec.issueNumber);

        if (jira && rec.jiraKey) {
          await jira.addWorklog(rec.jiraKey, {
            timeSpent: "3m",
            comment: `Pane ${pane.paneId} resolved ${stageLabel} #${rec.issueNumber} at commit ${merged.commitSha}. Verification: ${verificationOutput}`,
          });
          await jira.transitionIssue(rec.jiraKey, "done");
        }

        resolved.push({
          issueNumber: rec.issueNumber,
          issueUrl: rec.issueUrl,
          jiraKey: rec.jiraKey,
          stageLabel,
          commitSha: merged.commitSha,
          fixReport: fixReportBody,
        });
      } catch (err) {
        await gh.addLabels(rec.issueNumber, ["ready-for-human"]).catch(() => {});
        await gh.addComment(rec.issueNumber, `Escalated to \`ready-for-human\`: ${err.message}`).catch(() => {});
        if (jira && rec.jiraKey) {
          await jira.transitionIssue(rec.jiraKey, "blocked").catch(() => {});
        }
        escalatedFindings.push({
          issueNumber: rec.issueNumber,
          jiraKey: rec.jiraKey,
          stageLabel,
          reason: err.message,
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
