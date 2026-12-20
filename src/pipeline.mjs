import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";
import { createGitHubClient } from "./github.mjs";
import { createJiraClient } from "./jira.mjs";
import { runPreflight } from "./preflight.mjs";
import { runGrillingLoop } from "./grilling.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { runFrontierExecutor } from "./executor.mjs";
import { runFindingsEngine } from "./findings.mjs";
import { runQualityLoop } from "./quality.mjs";
import { runFinalize } from "./finalize.mjs";
import { slugify } from "./worktree.mjs";

const FEAT_VERBS = [
  "implement",
  "add",
  "build",
  "create",
  "introduce",
  "support",
  "enable",
  "scaffold",
  "feature",
];

const FIX_VERBS = [
  "fix",
  "bug",
  "hotfix",
  "regression",
  "crash",
  "crashing",
  "broken",
  "error",
  "failing",
  "repair",
  "resolve",
  "patch",
];

async function readOptionalText(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return "";
  }
}

export function parseFactoryArgs(input = "") {
  const tokens = Array.isArray(input)
    ? input.map(String)
    : String(input ?? "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);

  let auto = false;
  let resumeSpecNumber = null;
  const promptParts = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === "--auto") {
      auto = true;
      continue;
    }
    if (tok === "--resume") {
      const next = tokens[i + 1] ?? "";
      const match = next.match(/^#?(\d+)$/);
      if (!match) {
        throw new Error("--resume requires a #<spec-issue> or numeric issue number.");
      }
      resumeSpecNumber = Number(match[1]);
      i += 1;
      continue;
    }
    const inlineResume = tok.match(/^--resume=#?(\d+)$/);
    if (inlineResume) {
      resumeSpecNumber = Number(inlineResume[1]);
      continue;
    }
    promptParts.push(tok);
  }

  return {
    auto,
    resumeSpecNumber,
    prompt: promptParts.join(" ").trim(),
  };
}

function extractConstitutionRules(contributionText) {
  return String(contributionText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^([-*]|\d+\.)\s+/.test(line) || /^#{1,3}\s+/.test(line));
}

function countKeywords(text, words) {
  const matches = [];
  for (const word of words) {
    const re = new RegExp(`\\b${word}\\b`, "i");
    if (re.test(text)) {
      matches.push(word);
    }
  }
  return matches;
}

export async function classifyPrompt({ prompt, cwd = process.cwd() } = {}) {
  const trimmed = String(prompt ?? "").trim();
  if (!trimmed) {
    throw new Error("prompt is required for classification.");
  }

  const contributionDoc = await readOptionalText(path.join(cwd, "docs", "contribution.md"));
  const constitutionRules = extractConstitutionRules(contributionDoc);

  const featMatches = countKeywords(trimmed, FEAT_VERBS);
  const fixMatches = countKeywords(trimmed, FIX_VERBS);

  if (featMatches.length > 0 && fixMatches.length === 0) {
    return {
      mode: "feat",
      ambiguous: false,
      candidates: ["feat"],
      reason: `Matched feature intent (${featMatches.join(", ")}) with no fix indicators.`,
      constitutionRules,
    };
  }

  if (fixMatches.length > 0 && featMatches.length === 0) {
    return {
      mode: "fix",
      ambiguous: false,
      candidates: ["fix"],
      reason: `Matched fix intent (${fixMatches.join(", ")}) with no feature indicators.`,
      constitutionRules,
    };
  }

  return {
    mode: null,
    ambiguous: true,
    candidates: ["feat", "fix"],
    reason:
      featMatches.length > 0 && fixMatches.length > 0
        ? `Conflicting intent signals: feat (${featMatches.join(", ")}) and fix (${fixMatches.join(", ")}).`
        : "No clear feat or fix intent signals found in prompt.",
    constitutionRules,
  };
}

const FORBIDDEN_ARTIFACT_PATTERNS = [
  /(?:^|[\s`"'])\.specify\//i,
  /(?:^|[\s`"'])\.scratch\//i,
  /(?:^|[\s`"'])jobs\//i,
  /\bGLOSSARY\.md\b/i,
  /(?:^|[\s`"'])docs\/adr\//i,
  /(?:^|[\s`"'])docs\/agents\//i,
  /\bCLAUDE-SECURITY-/i,
];

function extractStoryId(story) {
  const text = typeof story === "string" ? story : story?.id || story?.title || "";
  const match = String(text).match(/\b(US-\d+)\b/i);
  return match ? match[1].toUpperCase() : String(text).trim();
}

function detectDependencyCycle(tickets) {
  const adj = new Map();
  for (const t of tickets) {
    adj.set(t.id, Array.isArray(t.blockedBy) ? t.blockedBy : []);
  }
  const visiting = new Set();
  const visited = new Set();

  function dfs(node) {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const dep of adj.get(node) || []) {
      if (adj.has(dep) && dfs(dep)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  }

  for (const t of tickets) {
    if (dfs(t.id)) return true;
  }
  return false;
}

export async function checkSpecConsistency({ cwd = process.cwd(), spec = {}, tickets = [] } = {}) {
  const issues = [];
  const contributionDoc = await readOptionalText(path.join(cwd, "docs", "contribution.md"));
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));
  const constitutionRules = [
    ...extractConstitutionRules(contributionDoc),
    ...extractConstitutionRules(claudeDoc),
  ];

  if (!spec?.title || !String(spec.title).trim()) {
    issues.push({ code: "MISSING_SPEC_TITLE", message: "Spec title is required." });
  }
  if (!spec?.testingDecisions || !String(spec.testingDecisions).trim()) {
    issues.push({
      code: "MISSING_TEST_CRITERIA",
      message: "Spec testingDecisions must define testing seams and verification strategy.",
    });
  }

  const allText = [
    spec?.title,
    spec?.problem,
    spec?.solution,
    spec?.testingDecisions,
    ...(spec?.userStories || []).map((s) => (typeof s === "string" ? s : JSON.stringify(s))),
    ...tickets.map((t) => `${t.title || ""} ${t.body || ""} ${(t.acceptanceCriteria || []).join(" ")}`),
  ]
    .filter(Boolean)
    .join("\n");

  for (const pattern of FORBIDDEN_ARTIFACT_PATTERNS) {
    if (pattern.test(allText)) {
      issues.push({
        code: "ZERO_REPO_MD_VIOLATION",
        message: `Spec or ticket plan references forbidden repo artifact (${pattern.source}).`,
      });
      break;
    }
  }

  if (!Array.isArray(tickets) || tickets.length === 0) {
    issues.push({ code: "EMPTY_TICKET_GRAPH", message: "Ticket graph must contain at least one vertical-slice ticket." });
    return { ok: false, issues, constitutionRuleCount: constitutionRules.length };
  }

  const ticketIds = new Set(tickets.map((t) => t.id));
  const coveredStories = new Set();

  for (const ticket of tickets) {
    if (!Array.isArray(ticket.acceptanceCriteria) || ticket.acceptanceCriteria.length === 0) {
      issues.push({
        code: "MISSING_TEST_CRITERIA",
        ticketId: ticket.id,
        message: `Ticket ${ticket.id || ticket.title} is missing acceptanceCriteria.`,
      });
    }
    for (const blockerId of ticket.blockedBy || []) {
      if (!ticketIds.has(blockerId)) {
        issues.push({
          code: "UNKNOWN_BLOCKER",
          ticketId: ticket.id,
          blockerId,
          message: `Ticket ${ticket.id} references unknown blocker ${blockerId}.`,
        });
      }
    }
    for (const ref of ticket.storyRefs || []) {
      coveredStories.add(String(ref).trim().toUpperCase());
    }
  }

  if (detectDependencyCycle(tickets)) {
    issues.push({
      code: "DEPENDENCY_CYCLE",
      message: "Ticket dependency graph contains a cycle.",
    });
  }

  for (const story of spec?.userStories || []) {
    const storyId = extractStoryId(story);
    if (storyId && !coveredStories.has(storyId.toUpperCase())) {
      issues.push({
        code: "UNMAPPED_USER_STORY",
        storyId,
        message: `User story ${storyId} is not covered by any ticket storyRefs.`,
      });
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    constitutionRuleCount: constitutionRules.length,
  };
}

async function loadValidatedConfig(cwd) {
  const raw = JSON.parse(await readFile(path.join(cwd, ".claude", "factory.json"), "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const details = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${details}`);
  }
  return validation.config;
}

function formatSpecBody({ spec, mode, jiraParentKey }) {
  const stories = (spec.userStories || [])
    .map((s, idx) => (typeof s === "string" ? `${idx + 1}. ${s}` : `${idx + 1}. ${s.title || JSON.stringify(s)}`))
    .join("\n");

  return [
    "## Metadata",
    `- Mode: \`${mode}\``,
    jiraParentKey ? `- Jira: ${jiraParentKey}` : null,
    "",
    "## Problem Statement",
    spec.problem || "",
    "",
    "## Solution",
    spec.solution || "",
    "",
    stories ? `## User Stories\n${stories}\n` : null,
    "## Testing Decisions",
    spec.testingDecisions || "",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

function formatTicketBody({ ticket, specIssueNumber, jiraKey }) {
  const criteria = (ticket.acceptanceCriteria || []).map((c) => `- [ ] ${c}`).join("\n");
  return [
    "## Parent",
    `#${specIssueNumber}`,
    jiraKey ? `Jira: ${jiraKey}` : null,
    "",
    "## What to build",
    ticket.body || ticket.title,
    "",
    criteria ? `## Acceptance criteria\n${criteria}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export async function publishPlan({
  cwd = process.cwd(),
  repo,
  mode = "feat",
  spec,
  tickets = [],
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
} = {}) {
  const consistency = await checkSpecConsistency({ cwd, spec, tickets });
  if (!consistency.ok) {
    return {
      ok: false,
      error: "Spec-Kit consistency check failed.",
      consistency,
    };
  }

  const config = await loadValidatedConfig(cwd);
  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const jira = createJiraClient({ env, config, fetch: fetchFn });

  const jiraParent = await jira.createParentIssue({
    summary: spec.title,
    description: `${spec.problem || ""}\n\n${spec.solution || ""}`.trim(),
    labels: ["software-factory", mode],
  });

  const specIssue = await gh.createIssue({
    title: spec.title,
    body: formatSpecBody({ spec, mode, jiraParentKey: jiraParent.key }),
    labels: ["spec", "ready-for-agent"],
  });

  await jira.linkGitHubUrl(jiraParent.key, {
    url: specIssue.url,
    title: `GitHub Spec #${specIssue.number}: ${spec.title}`,
  });

  const idToIssue = new Map();
  const publishedTickets = [];

  for (const ticket of tickets) {
    const jiraSub = await jira.createSubTask({
      parentKey: jiraParent.key,
      summary: ticket.title,
      description: (ticket.acceptanceCriteria || []).join("\n"),
      labels: ["software-factory"],
    });

    const subIssue = await gh.createSubIssue({
      parentNumber: specIssue.number,
      title: ticket.title,
      body: formatTicketBody({
        ticket,
        specIssueNumber: specIssue.number,
        jiraKey: jiraSub.key,
      }),
      labels: ["ready-for-agent"],
    });

    await jira.linkGitHubUrl(jiraSub.key, {
      url: subIssue.url,
      title: `GitHub Ticket #${subIssue.number}: ${ticket.title}`,
    });

    idToIssue.set(ticket.id, subIssue.number);
    publishedTickets.push({
      id: ticket.id,
      issueNumber: subIssue.number,
      url: subIssue.url,
      jiraKey: jiraSub.key,
      jiraUrl: jiraSub.url,
      blockedBy: ticket.blockedBy || [],
    });
  }

  for (const ticket of publishedTickets) {
    for (const blockerId of ticket.blockedBy) {
      const blockerIssueNumber = idToIssue.get(blockerId);
      if (blockerIssueNumber) {
        await gh.addBlockedBy(ticket.issueNumber, blockerIssueNumber);
      }
    }
  }

  return {
    ok: true,
    mode,
    specIssue,
    jiraParent,
    tickets: publishedTickets,
    consistency,
  };
}

function defaultGitExec(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: options.cwd, env: options.env, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const exitCode = typeof error.code === "number" ? error.code : 1;
        resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
        return;
      }
      resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

function extractJiraKeyFromText(text) {
  const match = String(text ?? "").match(/\b([A-Z][A-Z0-9_]+-\d+)\b/);
  return match ? match[1] : null;
}

function extractModeFromSpecBody(body, currentBranch) {
  const match = String(body ?? "").match(/Mode:\s*`?(feat|fix)`?/i);
  if (match) return match[1].toLowerCase();
  return String(currentBranch || "").startsWith("feat/") ? "feat" : "fix";
}

const FINDING_LABELS = new Set(["factory:review", "factory:architecture", "factory:security"]);
const LABEL_TO_STAGE = {
  "factory:review": "review",
  "factory:architecture": "architecture",
  "factory:security": "security",
};
const QUALITY_STAGE_ORDER = ["review", "architecture", "security"];

function extractFindingStage(labels = []) {
  for (const label of labels) {
    if (LABEL_TO_STAGE[label]) return LABEL_TO_STAGE[label];
  }
  return "review";
}

function groupFindingsByStage(openFindings = []) {
  const grouped = new Map();
  for (const stage of QUALITY_STAGE_ORDER) {
    grouped.set(stage, []);
  }
  for (const sub of openFindings) {
    const stage = extractFindingStage(sub.labels);
    const jiraKey = extractJiraKeyFromText(`${sub.title || ""}\n${sub.body || ""}`);
    grouped.get(stage).push({
      issueNumber: sub.number,
      issueUrl: sub.url,
      jiraKey,
      title: sub.title,
      description: sub.body || sub.title,
    });
  }
  return grouped;
}

async function resolveTargetBranchForResume({ cwd, mode, specIssueNumber, currentBranch, slug, gitExec, env }) {
  if (mode === "fix") {
    return currentBranch || (await loadValidatedConfig(cwd)).git.defaultBranch;
  }
  if (currentBranch && currentBranch.startsWith("feat/")) {
    return currentBranch;
  }
  const config = await loadValidatedConfig(cwd);
  const pattern = config.git.branchPattern || "feat/<slug>";
  const resolvedSlug = slug || `spec-${specIssueNumber}`;
  return pattern.includes("<slug>") ? pattern.replace("<slug>", resolvedSlug) : `feat/${resolvedSlug}`;
}

export async function reconstructResumeState({
  cwd = process.cwd(),
  repo,
  specIssueNumber,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec = defaultGitExec,
} = {}) {
  if (!specIssueNumber) {
    throw new Error("specIssueNumber is required.");
  }

  const config = await loadValidatedConfig(cwd);
  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const jira = createJiraClient({ env, config, fetch: fetchFn });

  const specRaw = await gh.getIssue(specIssueNumber);
  const tree = await gh.getSpecTree(specIssueNumber);

  const branchRes = await gitExec("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, env });
  const currentBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";

  const mode = extractModeFromSpecBody(specRaw?.body, currentBranch);
  const jiraParentKey = extractJiraKeyFromText(`${specRaw?.title || ""}\n${specRaw?.body || ""}`);

  let jiraParent = null;
  if (jiraParentKey) {
    jiraParent = await jira.getIssue(jiraParentKey);
  }

  const openFindings = [];
  const openTickets = [];
  const closedSubIssues = [];

  for (const sub of tree.subIssues) {
    if (sub.state === "closed") {
      closedSubIssues.push(sub);
      continue;
    }
    const isFinding = sub.labels.some((l) => FINDING_LABELS.has(l));
    if (isFinding) {
      openFindings.push(sub);
    } else {
      openTickets.push(sub);
    }
  }

  const hasApprovedLabel = tree.spec.labels.includes("approved");
  const hasStartedWork = tree.subIssues.some(
    (s) => s.state === "closed" || s.labels.includes("in-progress")
  );
  const stalledInProgress = openTickets.filter((t) => t.labels.includes("in-progress"));

  let resumePhase = "done";
  if (tree.spec.state === "closed") {
    resumePhase = "done";
  } else if (tree.subIssues.length === 0) {
    resumePhase = "decompose_tickets";
  } else if (openTickets.length > 0) {
    resumePhase = hasApprovedLabel || hasStartedWork ? "implement" : "awaiting_approval";
  } else if (openFindings.length > 0) {
    resumePhase = "quality_fix";
  } else {
    resumePhase = "quality_or_finalize";
  }

  return {
    ok: true,
    specIssueNumber: Number(specIssueNumber),
    spec: tree.spec,
    mode,
    currentBranch,
    jiraParentKey,
    jiraParent,
    approved: hasApprovedLabel || hasStartedWork,
    resumePhase,
    subIssues: tree.subIssues,
    frontier: tree.frontier,
    openTickets,
    openFindings,
    closedSubIssues,
    stalledInProgress,
  };
}

const APPROVAL_PROMPT = "Approve spec & tickets to start implementation?";

function extractJsonBlock(text) {
  const raw = String(text ?? "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Headless Spec-Kit synthesis did not return valid JSON { spec, tickets }.");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

async function synthesizePlanInHerdr({
  prompt,
  mode,
  grillSummary,
  cwd,
  workspaceId,
  reuseIdle,
  timeoutMs,
  exec,
  env,
  tempDir,
  pollIntervalMs,
}) {
  const contributionDoc = await readOptionalText(path.join(cwd, "docs", "contribution.md"));
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));
  const coordinator = createHerdrCoordinator({ exec, env, tempDir, pollIntervalMs });

  const synthPrompt = [
    "Synthesize a Spec-Kit specification and vertical-slice ticket DAG in strict JSON.",
    "Do NOT write any .md, .specify/, .scratch/, jobs/, GLOSSARY.md, or docs/adr/ files into the repository.",
    'Return ONLY JSON matching: {"spec":{"title","problem","solution","userStories":[],"testingDecisions"},"tickets":[{"id","title","body","storyRefs":[],"acceptanceCriteria":[],"blockedBy":[]}]}',
    "",
    `Mode: ${mode}`,
    `User Prompt: ${prompt}`,
    grillSummary ? `Grilling Summary:\n${grillSummary}` : "",
    contributionDoc ? `docs/contribution.md:\n${contributionDoc}` : "",
    claudeDoc ? `CLAUDE.md:\n${claudeDoc}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const pane = await coordinator.acquireClaudePane({
      name: `sf-speckit-${Math.random().toString(36).slice(2, 6)}`,
      cwd,
      workspaceId,
      reuseIdle,
      direction: "right",
    });
    await coordinator.sendPrompt(pane.paneId, synthPrompt, { wait: true, timeoutMs });
    const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
    if (!waitRes.ok) {
      throw new Error(`Spec-Kit synthesis pane stopped with ${waitRes.reason}`);
    }
    const readRes = await coordinator.readOutput(pane.paneId, {
      lines: 200,
      fallbackIfMissing: /"spec"/,
    });
    return extractJsonBlock(readRes.text);
  } finally {
    await coordinator.cleanup().catch(() => {});
  }
}

export async function runFactoryPipeline({
  args = "",
  prompt: explicitPrompt,
  auto: explicitAuto,
  resumeSpecNumber: explicitResume,
  approved = false,
  mode: explicitMode,
  slug,
  plan,
  synthesizePlan,
  onClassificationNeeded,
  onUserActionNeeded,
  onApprovalNeeded,
  runExecutor = runFrontierExecutor,
  runFindings = runFindingsEngine,
  runQuality = runQualityLoop,
  runFinalizer = runFinalize,
  cwd = process.cwd(),
  repo,
  workspaceId,
  reuseIdle = false,
  maxConcurrency,
  timeoutMs = 120_000,
  tempBase = path.join(tmpdir(), "sf-worktrees"),
  pollIntervalMs = 500,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec,
} = {}) {
  const parsed = parseFactoryArgs(args);
  const auto = explicitAuto ?? parsed.auto;
  const resumeSpecNumber = explicitResume ?? parsed.resumeSpecNumber;
  const prompt = explicitPrompt ?? parsed.prompt;

  const preflight = await runPreflight({
    cwd,
    env,
    fetch: fetchFn,
    ...(exec ? { exec } : {}),
  });
  if (!preflight.ok) {
    return {
      ok: false,
      status: "preflight_failed",
      preflight,
    };
  }

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });

  if (resumeSpecNumber) {
    const resumeState = await reconstructResumeState({
      cwd,
      repo,
      specIssueNumber: resumeSpecNumber,
      env,
      fetch: fetchFn,
      exec,
      ...(gitExec ? { gitExec } : {}),
    });

    if (resumeState.resumePhase === "done") {
      return {
        ok: true,
        resumed: true,
        status: "done",
        resumeState,
      };
    }

    if (resumeState.resumePhase === "awaiting_approval" && !auto && !approved) {
      if (typeof onApprovalNeeded === "function") {
        const decision = await onApprovalNeeded({
          prompt: APPROVAL_PROMPT,
          specIssue: resumeState.spec,
          jiraParent: resumeState.jiraParent,
          tickets: resumeState.openTickets,
        });
        if (!decision) {
          return {
            ok: true,
            resumed: true,
            status: "rejected",
            approvalPrompt: APPROVAL_PROMPT,
            resumeState,
          };
        }
      } else {
        return {
          ok: true,
          resumed: true,
          status: "awaiting_approval",
          approvalPrompt: APPROVAL_PROMPT,
          specIssue: resumeState.spec,
          jiraParent: resumeState.jiraParent,
          resumeState,
        };
      }
    }

    if (resumeState.resumePhase === "implement" || resumeState.resumePhase === "awaiting_approval") {
      for (const stalled of resumeState.stalledInProgress) {
        await gh.removeLabel(stalled.number, "in-progress").catch(() => {});
      }

      const resolvedMode = explicitMode || resumeState.mode;
      const execution = await runExecutor({
        cwd,
        parentIssueNumber: resumeSpecNumber,
        repo,
        mode: resolvedMode,
        slug: slug || `spec-${resumeSpecNumber}`,
        maxConcurrency,
        workspaceId,
        reuseIdle,
        timeoutMs,
        tempBase,
        pollIntervalMs,
        env,
        fetch: fetchFn,
        exec,
        gitExec,
      });

      if (!execution.ok) {
        return {
          ok: false,
          resumed: true,
          status: "execution_failed",
          mode: resolvedMode,
          specIssue: resumeState.spec,
          jiraParent: resumeState.jiraParent,
          resumeState,
          execution,
        };
      }

      const quality = await runQuality({
        cwd,
        parentIssueNumber: resumeSpecNumber,
        jiraParentKey: resumeState.jiraParentKey,
        repo,
        targetBranch: execution.targetBranch,
        startStage: "review",
        workspaceId,
        reuseIdle,
        timeoutMs,
        tempBase,
        pollIntervalMs,
        env,
        fetch: fetchFn,
        exec,
        gitExec,
      });

      if (!quality.ok) {
        return {
          ok: false,
          resumed: true,
          status: quality.escalated ? "quality_escalated" : "quality_failed",
          mode: resolvedMode,
          specIssue: resumeState.spec,
          jiraParent: resumeState.jiraParent,
          resumeState,
          execution,
          quality,
        };
      }

      const finalization = await runFinalizer({
        cwd,
        mode: resolvedMode,
        parentIssueNumber: resumeSpecNumber,
        jiraParentKey: resumeState.jiraParentKey,
        repo,
        targetBranch: execution.targetBranch,
        env,
        fetch: fetchFn,
        exec,
      });

      return {
        ok: finalization.ok,
        resumed: true,
        status: "completed",
        mode: resolvedMode,
        specIssue: resumeState.spec,
        jiraParent: resumeState.jiraParent,
        resumeState,
        execution,
        quality,
        finalization,
      };
    }

    if (resumeState.resumePhase === "quality_fix" || resumeState.resumePhase === "quality_or_finalize") {
      const resolvedMode = explicitMode || resumeState.mode;
      const targetBranch = await resolveTargetBranchForResume({
        cwd,
        mode: resolvedMode,
        specIssueNumber: resumeSpecNumber,
        currentBranch: resumeState.currentBranch,
        slug,
        gitExec,
        env,
      });

      let startStage = "review";
      const resumedFixes = [];
      if (resumeState.resumePhase === "quality_fix" && resumeState.openFindings.length > 0) {
        const grouped = groupFindingsByStage(resumeState.openFindings);
        let firstPendingStage = null;
        for (const stage of QUALITY_STAGE_ORDER) {
          const items = grouped.get(stage);
          if (!items || items.length === 0) continue;
          if (!firstPendingStage) firstPendingStage = stage;
          const fixRes = await runFindings({
            cwd,
            parentIssueNumber: resumeSpecNumber,
            jiraParentKey: resumeState.jiraParentKey,
            repo,
            targetBranch,
            stage,
            findings: items,
            stagePass: 1,
            totalPasses: resumedFixes.length + 1,
            workspaceId,
            reuseIdle,
            timeoutMs,
            tempBase,
            pollIntervalMs,
            env,
            fetch: fetchFn,
            exec,
            gitExec,
          });
          resumedFixes.push(fixRes);
          if (!fixRes.ok) {
            return {
              ok: false,
              resumed: true,
              status: fixRes.escalated ? "quality_escalated" : "quality_failed",
              mode: resolvedMode,
              specIssue: resumeState.spec,
              jiraParent: resumeState.jiraParent,
              resumeState,
              resumedFixes,
            };
          }
        }
        if (firstPendingStage) {
          startStage = firstPendingStage;
        }
      }

      const quality = await runQuality({
        cwd,
        parentIssueNumber: resumeSpecNumber,
        jiraParentKey: resumeState.jiraParentKey,
        repo,
        targetBranch,
        startStage,
        workspaceId,
        reuseIdle,
        timeoutMs,
        tempBase,
        pollIntervalMs,
        env,
        fetch: fetchFn,
        exec,
        gitExec,
      });

      if (!quality.ok) {
        return {
          ok: false,
          resumed: true,
          status: quality.escalated ? "quality_escalated" : "quality_failed",
          mode: resolvedMode,
          specIssue: resumeState.spec,
          jiraParent: resumeState.jiraParent,
          resumeState,
          resumedFixes,
          quality,
        };
      }

      const finalization = await runFinalizer({
        cwd,
        mode: resolvedMode,
        parentIssueNumber: resumeSpecNumber,
        jiraParentKey: resumeState.jiraParentKey,
        repo,
        targetBranch,
        env,
        fetch: fetchFn,
        exec,
      });

      return {
        ok: finalization.ok,
        resumed: true,
        status: "completed",
        mode: resolvedMode,
        specIssue: resumeState.spec,
        jiraParent: resumeState.jiraParent,
        resumeState,
        resumedFixes,
        quality,
        finalization,
      };
    }

    return {
      ok: true,
      resumed: true,
      status: resumeState.resumePhase,
      mode: explicitMode || resumeState.mode,
      specIssue: resumeState.spec,
      jiraParent: resumeState.jiraParent,
      resumeState,
    };
  }

  let mode = explicitMode || null;
  if (!mode) {
    const classification = await classifyPrompt({ prompt, cwd });
    if (classification.ambiguous) {
      if (typeof onClassificationNeeded === "function") {
        mode = await onClassificationNeeded(classification);
      } else {
        return {
          ok: true,
          status: "needs_classification",
          classification,
        };
      }
    } else {
      mode = classification.mode;
    }
  }

  const grillResult = await runGrillingLoop({
    prompt,
    cwd,
    timeoutMs,
    workspaceId,
    reuseIdle,
    onUserActionNeeded,
    exec,
    env,
    tempDir: tempBase,
    pollIntervalMs,
  });

  if (!grillResult.ok) {
    return {
      ok: false,
      status: "grilling_failed",
      mode,
      grillResult,
    };
  }
  if (grillResult.status === "needs_user_input") {
    return {
      ok: true,
      status: "needs_user_input",
      mode,
      grillResult,
    };
  }

  let resolvedPlan = plan;
  if (!resolvedPlan) {
    if (typeof synthesizePlan === "function") {
      resolvedPlan = await synthesizePlan({
        prompt,
        mode,
        grillSummary: grillResult.summary,
        cwd,
      });
    } else {
      resolvedPlan = await synthesizePlanInHerdr({
        prompt,
        mode,
        grillSummary: grillResult.summary,
        cwd,
        workspaceId,
        reuseIdle,
        timeoutMs,
        exec,
        env,
        tempDir: tempBase,
        pollIntervalMs,
      });
    }
  }

  const published = await publishPlan({
    cwd,
    repo,
    mode,
    spec: resolvedPlan.spec,
    tickets: resolvedPlan.tickets,
    env,
    fetch: fetchFn,
    exec,
  });
  if (!published.ok) {
    return {
      ok: false,
      status: "spec_check_failed",
      mode,
      ...published,
    };
  }

  if (!auto && !approved) {
    if (typeof onApprovalNeeded === "function") {
      const decision = await onApprovalNeeded({
        prompt: APPROVAL_PROMPT,
        specIssue: published.specIssue,
        jiraParent: published.jiraParent,
        tickets: published.tickets,
      });
      if (!decision) {
        return {
          ok: true,
          status: "rejected",
          approvalPrompt: APPROVAL_PROMPT,
          mode,
          specIssue: published.specIssue,
          jiraParent: published.jiraParent,
          tickets: published.tickets,
        };
      }
    } else {
      return {
        ok: true,
        status: "awaiting_approval",
        approvalPrompt: APPROVAL_PROMPT,
        mode,
        specIssue: published.specIssue,
        jiraParent: published.jiraParent,
        tickets: published.tickets,
        resumeCommand: `/factory --resume #${published.specIssue.number}`,
      };
    }
  }

  await gh.addLabels(published.specIssue.number, ["approved"]).catch(() => {});

  const resolvedSlug = slug || slugify(resolvedPlan.spec?.title || prompt || `spec-${published.specIssue.number}`);
  const execution = await runExecutor({
    cwd,
    parentIssueNumber: published.specIssue.number,
    repo,
    mode,
    slug: resolvedSlug,
    maxConcurrency,
    workspaceId,
    reuseIdle,
    timeoutMs,
    tempBase,
    pollIntervalMs,
    env,
    fetch: fetchFn,
    exec,
    gitExec,
  });

  if (!execution.ok) {
    return {
      ok: false,
      status: "execution_failed",
      mode,
      specIssue: published.specIssue,
      jiraParent: published.jiraParent,
      tickets: published.tickets,
      execution,
    };
  }

  const quality = await runQuality({
    cwd,
    parentIssueNumber: published.specIssue.number,
    jiraParentKey: published.jiraParent.key,
    repo,
    targetBranch: execution.targetBranch,
    startStage: "review",
    workspaceId,
    reuseIdle,
    timeoutMs,
    tempBase,
    pollIntervalMs,
    env,
    fetch: fetchFn,
    exec,
    gitExec,
  });

  if (!quality.ok) {
    return {
      ok: false,
      status: quality.escalated ? "quality_escalated" : "quality_failed",
      mode,
      specIssue: published.specIssue,
      jiraParent: published.jiraParent,
      tickets: published.tickets,
      execution,
      quality,
    };
  }

  const finalization = await runFinalizer({
    cwd,
    mode,
    parentIssueNumber: published.specIssue.number,
    jiraParentKey: published.jiraParent.key,
    repo,
    targetBranch: execution.targetBranch,
    env,
    fetch: fetchFn,
    exec,
  });

  return {
    ok: finalization.ok,
    status: "completed",
    mode,
    specIssue: published.specIssue,
    jiraParent: published.jiraParent,
    tickets: published.tickets,
    execution,
    quality,
    finalization,
  };
}
