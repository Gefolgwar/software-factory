import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import { safeEmit } from "./journal.mjs";
import { defaultExec, extractOpenProjectKey, loadConfig } from "./shared.mjs";

function extractFixReports(comments) {
  return (comments || [])
    .map((c) => String(c?.body ?? ""))
    .filter((body) => /^##\s*Fix Report/im.test(body));
}

export function buildPrBody({
  spec,
  opParentKey,
  targetBranch,
  closedTickets = [],
  fixReports = [],
  beforeEvidence = "Prior to change: spec requirements unimplemented / failing checks.",
  afterEvidence = "All configured verification checks passing.",
  mergeDanger = {},
} = {}) {
  const door = mergeDanger.door || "two-way";
  const blastRadius = mergeDanger.blastRadius || "low";
  const notes = mergeDanger.notes ? `\n${mergeDanger.notes}` : "";

  const ticketLines =
    closedTickets.length > 0
      ? closedTickets.map((t) => `- #${t.number} — ${t.title}`).join("\n")
      : "- (none)";

  const summaryVisual = [
    "```text",
    `Spec #${spec.number}: ${spec.title}`,
    `Branch: ${targetBranch}`,
    `Tickets closed: ${closedTickets.map((t) => `#${t.number}`).join(", ") || "none"}`,
    "```",
  ].join("\n");

  const reportBlock =
    fixReports.length > 0
      ? fixReports.map((r) => `### Finding #${r.issueNumber}\n\n${r.body}`).join("\n\n")
      : "_No post-implementation findings required fixes._";

  return [
    "## Summary",
    "",
    summaryVisual,
    "",
    `Closes #${spec.number}`,
    opParentKey ? `OpenProject: ${opParentKey}` : null,
    "",
    "### Closed Tickets",
    "",
    ticketLines,
    "",
    "### Fix Reports",
    "",
    reportBlock,
    "",
    "## Evidence",
    "",
    `- **Before:** ${beforeEvidence}`,
    `  **After:** ${afterEvidence}`,
    "",
    "## Merge Danger",
    "",
    `**Door:** ${door}`,
    "",
    `**Blast Radius:** ${blastRadius}${notes}`,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export function buildFixSummary({
  spec,
  opParentKey,
  targetBranch,
  closedTickets = [],
  fixReports = [],
  afterEvidence = "All configured verification checks passing.",
} = {}) {
  const ticketLines =
    closedTickets.length > 0
      ? closedTickets.map((t) => `- #${t.number} — ${t.title}`).join("\n")
      : "- (none)";

  const reportBlock =
    fixReports.length > 0
      ? fixReports.map((r) => `### Finding #${r.issueNumber}\n\n${r.body}`).join("\n\n")
      : "_No post-implementation findings required fixes._";

  return [
    "## Final Factory Summary",
    "",
    `- **Spec:** #${spec.number} (${spec.title})`,
    `- **Branch:** \`${targetBranch}\``,
    opParentKey ? `- **OpenProject:** ${opParentKey}` : null,
    `- **Verification:** ${afterEvidence}`,
    "",
    "### Closed Tickets",
    "",
    ticketLines,
    "",
    "### Fix Reports",
    "",
    reportBlock,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

async function pushTargetBranchIfOriginExists({ cwd, branch, gitExec, env }) {
  const remoteRes = await gitExec("git", ["remote", "get-url", "origin"], { cwd, env });
  if (remoteRes.exitCode !== 0 || !remoteRes.stdout.trim()) {
    return false;
  }
  const pushRes = await gitExec("git", ["push", "-u", "origin", branch], { cwd, env });
  if (pushRes.exitCode !== 0) {
    throw new Error((pushRes.stderr || pushRes.stdout || `git push origin ${branch} failed`).trim());
  }
  return true;
}

export async function runFinalize({
  cwd = process.cwd(),
  mode,
  parentIssueNumber,
  opParentKey,
  repo,
  targetBranch,
  baseBranch,
  prTitle,
  beforeEvidence,
  afterEvidence,
  mergeDanger,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec = defaultExec,
  journal,
} = {}) {
  if (mode !== "feat" && mode !== "fix") {
    throw new Error(`Invalid mode "${mode}". Expected "feat" or "fix".`);
  }
  if (!parentIssueNumber) {
    throw new Error("parentIssueNumber is required.");
  }

  const config = await loadConfig(cwd);
  const project = config.openproject.project;
  await safeEmit(journal, {
    project,
    mode,
    stage: "finalize",
    state: "running",
    opKey: opParentKey || null,
    detail: mode === "feat" ? "Preparing the pull request" : "Preparing the final factory summary",
  });
  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const op = opParentKey ? createOpenProjectClient({ env, config, fetch: fetchFn }) : null;

  const spec = await gh.getIssue(parentIssueNumber);
  const subIssues = await gh.listSubIssues(parentIssueNumber);
  const closedTickets = subIssues
    .filter((s) => s.state === "closed")
    .map((s) => ({ number: s.number, title: s.title }));

  const fixReports = [];
  for (const ticket of closedTickets) {
    const comments = await gh.listComments(ticket.number);
    for (const reportBody of extractFixReports(comments)) {
      fixReports.push({ issueNumber: ticket.number, body: reportBody });
    }
  }

  const branch = targetBranch || config.git.defaultBranch;

  if (mode === "feat") {
    const pushed = await pushTargetBranchIfOriginExists({ cwd, branch, gitExec, env });
    const base = baseBranch || config.git.defaultBranch;
    const title = prTitle || spec.title.replace(/^Spec:\s*/i, "");
    const body = buildPrBody({
      spec,
      opParentKey,
      targetBranch: branch,
      closedTickets,
      fixReports,
      beforeEvidence,
      afterEvidence,
      mergeDanger,
    });

    const pr = await gh.createPullRequest({
      title,
      head: branch,
      base,
      body,
    });

    let openProjectStatus = null;
    if (op && opParentKey) {
      const transitioned = await op.transitionWorkPackage(opParentKey, "inReview");
      openProjectStatus = transitioned.status;
    }

    await safeEmit(journal, {
      project,
      mode,
      stage: "done",
      state: "done",
      opKey: opParentKey || null,
      detail: `Pull request created: ${pr?.url || "created"}`,
    });

    return {
      ok: true,
      mode: "feat",
      pushed,
      parentIssueNumber: Number(parentIssueNumber),
      opParentKey: opParentKey || null,
      openProjectStatus,
      pr,
      closedTickets,
      fixReportCount: fixReports.length,
    };
  }

  const summaryBody = buildFixSummary({
    spec,
    opParentKey,
    targetBranch: branch,
    closedTickets,
    fixReports,
    afterEvidence,
  });

  await gh.closeIssue(parentIssueNumber, { comment: summaryBody });

  let openProjectStatus = null;
  const archivedSubtasks = [];
  if (op && opParentKey) {
    const childOpKeys = new Set();
    for (const sub of subIssues) {
      if (sub.state !== "closed") continue;
      const key = extractOpenProjectKey(sub);
      if (key) childOpKeys.add(key);
    }
    try {
      const parentWp = await op.getWorkPackage(opParentKey);
      for (const sub of parentWp?.subtasks || []) {
        if (sub?.key) childOpKeys.add(sub.key);
      }
    } catch {
      // Best-effort child discovery when OpenProject parent lookup is unavailable.
    }

    const transitioned = await op.transitionWorkPackage(opParentKey, "archived", {
      fallbackStatus: "done",
    });
    openProjectStatus = transitioned.status;

    for (const childKey of childOpKeys) {
      try {
        await op.transitionWorkPackage(childKey, "archived", { fallbackStatus: "done" });
        archivedSubtasks.push(childKey);
      } catch {
        // Keep finalizing even if a child work package cannot be transitioned.
      }
    }
  }

  await safeEmit(journal, {
    project,
    mode,
    stage: "done",
    state: "done",
    opKey: opParentKey || null,
    detail: "Spec closed and OpenProject archived",
  });

  return {
    ok: true,
    mode: "fix",
    parentIssueNumber: Number(parentIssueNumber),
    opParentKey: opParentKey || null,
    openProjectStatus,
    archivedSubtasks,
    specClosed: true,
    summaryComment: summaryBody,
    closedTickets,
    fixReportCount: fixReports.length,
  };
}
