import { readFile } from "node:fs/promises";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";
import { createGitHubClient } from "./github.mjs";
import { createJiraClient } from "./jira.mjs";

async function loadConfig(cwd) {
  const raw = JSON.parse(await readFile(path.join(cwd, ".claude", "factory.json"), "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const msg = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${msg}`);
  }
  return validation.config;
}

function extractFixReports(comments) {
  return (comments || [])
    .map((c) => String(c?.body ?? ""))
    .filter((body) => /^##\s*Fix Report/im.test(body));
}

export function buildPrBody({
  spec,
  jiraParentKey,
  targetBranch,
  closedTickets = [],
  fixReports = [],
  summaryText,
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

  const summaryVisual = summaryText
    ? summaryText
    : [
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
    jiraParentKey ? `Jira: ${jiraParentKey}` : null,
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
  jiraParentKey,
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
    jiraParentKey ? `- **Jira:** ${jiraParentKey}` : null,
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

export async function runFinalize({
  cwd = process.cwd(),
  mode,
  parentIssueNumber,
  jiraParentKey,
  repo,
  targetBranch,
  baseBranch,
  prTitle,
  summaryText,
  beforeEvidence,
  afterEvidence,
  mergeDanger,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
} = {}) {
  if (mode !== "feat" && mode !== "fix") {
    throw new Error(`Invalid mode "${mode}". Expected "feat" or "fix".`);
  }
  if (!parentIssueNumber) {
    throw new Error("parentIssueNumber is required.");
  }

  const config = await loadConfig(cwd);
  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const jira = jiraParentKey ? createJiraClient({ env, config, fetch: fetchFn }) : null;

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
    const base = baseBranch || config.git.defaultBranch;
    const title = prTitle || spec.title.replace(/^Spec:\s*/i, "");
    const body = buildPrBody({
      spec,
      jiraParentKey,
      targetBranch: branch,
      closedTickets,
      fixReports,
      summaryText,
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

    let jiraStatus = null;
    if (jira && jiraParentKey) {
      const transitioned = await jira.transitionIssue(jiraParentKey, "inReview");
      jiraStatus = transitioned.status;
    }

    return {
      ok: true,
      mode: "feat",
      parentIssueNumber: Number(parentIssueNumber),
      jiraParentKey: jiraParentKey || null,
      jiraStatus,
      pr,
      closedTickets,
      fixReportCount: fixReports.length,
    };
  }

  const summaryBody = buildFixSummary({
    spec,
    jiraParentKey,
    targetBranch: branch,
    closedTickets,
    fixReports,
    afterEvidence,
  });

  await gh.closeIssue(parentIssueNumber, { comment: summaryBody });

  let jiraStatus = null;
  if (jira && jiraParentKey) {
    const transitioned = await jira.transitionIssue(jiraParentKey, "done");
    jiraStatus = transitioned.status;
  }

  return {
    ok: true,
    mode: "fix",
    parentIssueNumber: Number(parentIssueNumber),
    jiraParentKey: jiraParentKey || null,
    jiraStatus,
    specClosed: true,
    summaryComment: summaryBody,
    closedTickets,
    fixReportCount: fixReports.length,
  };
}
