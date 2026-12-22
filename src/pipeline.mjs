import { tmpdir } from "node:os";
import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import { runPreflight } from "./preflight.mjs";
import { startGrillingSession } from "./grilling.mjs";
import { runFrontierExecutor } from "./executor.mjs";
import { runFindingsEngine } from "./findings.mjs";
import { runQualityLoop } from "./quality.mjs";
import { runFinalize } from "./finalize.mjs";
import { createNullJournal, safeEmit } from "./journal.mjs";
import { slugify } from "./worktree.mjs";
import {
  defaultExec,
  extractOpenProjectKey,
  loadConfig,
  QUALITY_STAGE_ORDER,
  readConstitutionDoc,
  readOptionalText,
} from "./shared.mjs";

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

const FORBIDDEN_ARTIFACT_PATTERNS = [
  /(?:^|[\s`"'])\.specify\//i,
  /(?:^|[\s`"'])\.scratch\//i,
  /(?:^|[\s`"'])jobs\//i,
  /\bGLOSSARY\.md\b/i,
  /(?:^|[\s`"'])docs\/adr\//i,
  /(?:^|[\s`"'])docs\/agents\//i,
  /\bCLAUDE-SECURITY-/i,
];

const FINDING_LABELS = new Set(["factory:review", "factory:architecture", "factory:security"]);
const LABEL_TO_STAGE = {
  "factory:review": "review",
  "factory:architecture": "architecture",
  "factory:security": "security",
};
const APPROVAL_PROMPT = "Approve spec & tickets to start implementation?";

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

function extractConstitutionRules(docText) {
  return String(docText ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^([-*]|\d+\.)\s+/.test(line) || /^#{1,3}\s+/.test(line));
}

function extractForbiddenDirectives(constitutionRules) {
  const forbidden = [];
  for (const rule of constitutionRules) {
    if (!/\b(?:never|do not|don't|must not|avoid|forbid(?:den)?|prohibit(?:ed)?)\b/i.test(rule)) {
      continue;
    }
    for (const m of rule.matchAll(/`([^`]+)`/g)) {
      const raw = m[1].trim();
      const token = raw.replace(/\(\)\s*$/, "").trim();
      if (token.length >= 3 && !/^(?:feat|fix|main|<slug>)$/i.test(token)) {
        forbidden.push({ rule, term: raw, needle: token });
      }
    }
  }
  return forbidden;
}

function findConstitutionViolations(text, constitutionRules) {
  const violations = [];
  const source = String(text ?? "");
  if (!source.trim()) return violations;
  const directives = extractForbiddenDirectives(constitutionRules);
  for (const item of directives) {
    const escaped = item.needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:\\(\\)|$|[^a-z0-9_])`, "i");
    if (re.test(source)) {
      violations.push({ term: item.term, rule: item.rule });
    }
  }
  return violations;
}

async function loadConstitutionRules(cwd) {
  const [constitutionDoc, claudeDoc] = await Promise.all([
    readConstitutionDoc(cwd),
    readOptionalText(path.join(cwd, "CLAUDE.md")),
  ]);
  return [
    ...extractConstitutionRules(constitutionDoc.content),
    ...extractConstitutionRules(claudeDoc),
  ];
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

  const constitutionRules = await loadConstitutionRules(cwd);
  const constitutionViolations = findConstitutionViolations(trimmed, constitutionRules);

  const featMatches = countKeywords(trimmed, FEAT_VERBS);
  const fixMatches = countKeywords(trimmed, FIX_VERBS);

  if (featMatches.length > 0 && fixMatches.length === 0) {
    return {
      mode: "feat",
      ambiguous: false,
      candidates: ["feat"],
      reason: `Matched feature intent (${featMatches.join(", ")}) with no fix indicators.`,
      constitutionRules,
      constitutionViolations,
    };
  }

  if (fixMatches.length > 0 && featMatches.length === 0) {
    return {
      mode: "fix",
      ambiguous: false,
      candidates: ["fix"],
      reason: `Matched fix intent (${fixMatches.join(", ")}) with no feature indicators.`,
      constitutionRules,
      constitutionViolations,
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
    constitutionViolations,
  };
}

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
  const constitutionRules = await loadConstitutionRules(cwd);

  if (!spec?.title || !String(spec.title).trim()) {
    issues.push({ code: "MISSING_SPEC_TITLE", message: "Spec title is required." });
  }
  if (!Array.isArray(spec?.userStories) || spec.userStories.length === 0) {
    issues.push({
      code: "EMPTY_USER_STORIES",
      message: "Spec userStories must contain at least one user story.",
    });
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

  for (const violation of findConstitutionViolations(allText, constitutionRules)) {
    issues.push({
      code: "CONSTITUTION_VIOLATION",
      term: violation.term,
      rule: violation.rule,
      message: `Spec or ticket plan violates constitution rule (${violation.rule}) via "${violation.term}".`,
    });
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

function formatSpecBody({ spec, mode, opParentKey }) {
  const stories = (spec.userStories || [])
    .map((s, idx) => (typeof s === "string" ? `${idx + 1}. ${s}` : `${idx + 1}. ${s.title || JSON.stringify(s)}`))
    .join("\n");

  return [
    "## Metadata",
    `- Mode: \`${mode}\``,
    opParentKey ? `- OpenProject: ${opParentKey}` : null,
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

function formatTicketBody({ ticket, specIssueNumber, openProjectKey }) {
  const criteria = (ticket.acceptanceCriteria || []).map((c) => `- [ ] ${c}`).join("\n");
  return [
    "## Parent",
    `#${specIssueNumber}`,
    openProjectKey ? `OpenProject: ${openProjectKey}` : null,
    "",
    "## What to build",
    ticket.body || ticket.title,
    "",
    criteria ? `## Acceptance criteria\n${criteria}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

async function publishTicketsToTrackers({ gh, op, specIssueNumber, opParentKey, tickets }) {
  const idToIssue = new Map();
  const idToOpKey = new Map();
  const publishedTickets = [];

  for (const ticket of tickets) {
    const opSub = await op.createSubTask({
      parentKey: opParentKey,
      summary: ticket.title,
      description: (ticket.acceptanceCriteria || []).join("\n"),
    });

    const subIssue = await gh.createSubIssue({
      parentNumber: specIssueNumber,
      title: ticket.title,
      body: formatTicketBody({
        ticket,
        specIssueNumber,
        openProjectKey: opSub.key,
      }),
      labels: ["ready-for-agent"],
    });

    await op.linkGitHubUrl(opSub.key, {
      url: subIssue.url,
      title: `GitHub Ticket #${subIssue.number}: ${ticket.title}`,
    });

    idToIssue.set(ticket.id, subIssue.number);
    idToOpKey.set(ticket.id, opSub.key);
    publishedTickets.push({
      id: ticket.id,
      issueNumber: subIssue.number,
      url: subIssue.url,
      openProjectKey: opSub.key,
      openProjectUrl: opSub.url,
      blockedBy: ticket.blockedBy || [],
    });
  }

  for (const ticket of publishedTickets) {
    for (const blockerId of ticket.blockedBy) {
      const blockerIssueNumber = idToIssue.get(blockerId);
      if (blockerIssueNumber) {
        await gh.addBlockedBy(ticket.issueNumber, blockerIssueNumber);
      }
      const blockerOpKey = idToOpKey.get(blockerId);
      if (blockerOpKey) {
        await op.addRelation(ticket.openProjectKey, {
          toKeyOrId: blockerOpKey,
          type: "blocked",
        });
      }
    }
  }

  return publishedTickets;
}

export async function publishPlan({
  cwd = process.cwd(),
  repo,
  mode = "feat",
  spec,
  tickets = [],
  existingSpecIssue,
  existingOpParentKey,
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

  const config = await loadConfig(cwd);
  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const op = createOpenProjectClient({ env, config, fetch: fetchFn });

  let opParent;
  if (existingOpParentKey) {
    opParent = await op.getWorkPackage(existingOpParentKey);
  } else {
    opParent = await op.createParentWorkPackage({
      summary: spec.title,
      description: `${spec.problem || ""}\n\n${spec.solution || ""}`.trim(),
    });
  }

  let specIssue = existingSpecIssue;
  if (!specIssue) {
    specIssue = await gh.createIssue({
      title: spec.title,
      body: formatSpecBody({ spec, mode, opParentKey: opParent.key }),
      labels: ["spec", "ready-for-agent"],
    });
    await op.linkGitHubUrl(opParent.key, {
      url: specIssue.url,
      title: `GitHub Spec #${specIssue.number}: ${spec.title}`,
    });
  }

  const publishedTickets = await publishTicketsToTrackers({
    gh,
    op,
    specIssueNumber: specIssue.number,
    opParentKey: opParent.key,
    tickets,
  });

  return {
    ok: true,
    mode,
    specIssue,
    opParent,
    tickets: publishedTickets,
    consistency,
  };
}

function extractModeFromSpecBody(body, currentBranch) {
  const match = String(body ?? "").match(/Mode:\s*`?(feat|fix)`?/i);
  if (match) return match[1].toLowerCase();
  return String(currentBranch || "").startsWith("feat/") ? "feat" : "fix";
}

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
    const openProjectKey = extractOpenProjectKey(sub);
    grouped.get(stage).push({
      issueNumber: sub.number,
      issueUrl: sub.url,
      openProjectKey,
      title: sub.title,
      description: sub.body || sub.title,
    });
  }
  return grouped;
}

function deriveSlugForResume({ explicitSlug, currentBranch, specTitle, specIssueNumber }) {
  if (explicitSlug) return slugify(explicitSlug);
  const branchMatch = String(currentBranch || "").match(/^feat\/(.+)$/);
  if (branchMatch && branchMatch[1]) {
    return branchMatch[1];
  }
  const cleanTitle = String(specTitle || "").replace(/^Spec:\s*/i, "").trim();
  if (cleanTitle) {
    try {
      return slugify(cleanTitle);
    } catch {
      // fall through
    }
  }
  return `spec-${specIssueNumber}`;
}

async function resolveTargetBranchForResume({ cwd, mode, specIssueNumber, currentBranch, slug }) {
  if (mode === "fix") {
    return currentBranch || (await loadConfig(cwd)).git.defaultBranch;
  }
  if (currentBranch && currentBranch.startsWith("feat/")) {
    return currentBranch;
  }
  const config = await loadConfig(cwd);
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
  gitExec = defaultExec,
} = {}) {
  if (!specIssueNumber) {
    throw new Error("specIssueNumber is required.");
  }

  const config = await loadConfig(cwd);
  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const op = createOpenProjectClient({ env, config, fetch: fetchFn });

  const specRaw = await gh.getIssue(specIssueNumber);
  const tree = await gh.getSpecTree(specIssueNumber);

  const branchRes = await gitExec("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, env });
  const currentBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : "";

  const mode = extractModeFromSpecBody(specRaw?.body, currentBranch);
  const opParentKey = extractOpenProjectKey(specRaw);

  let opParent = null;
  if (opParentKey) {
    opParent = await op.getWorkPackage(opParentKey);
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
    opParentKey,
    opParent,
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

function buildFinalEvidence({ spec, execution, quality, tickets = [] }) {
  const closedCount = execution?.completed?.length ?? tickets.length;
  const beforeEvidence = `Spec #${spec?.number ?? "?"} (${spec?.title ?? "feature"}) — ${closedCount} ticket(s) pending implementation and verification.`;
  const execChecks = (execution?.completed || [])
    .map((c) => `#${c.issueNumber} (${c.commitSha || "merged"}${c.verification ? `, ${c.verification}` : ""})`)
    .filter(Boolean);
  const stageSummaries = (quality?.stages || []).map(
    (s) => `${s.stage}: ok (${s.passes || 0} rework pass(es), ${(s.resolved || []).length} finding(s) resolved)`
  );
  const afterEvidence = [
    execChecks.length > 0 ? `Tickets integrated: ${execChecks.join("; ")}.` : null,
    stageSummaries.length > 0 ? `Quality loop: ${stageSummaries.join("; ")}.` : "Quality loop passed.",
  ]
    .filter(Boolean)
    .join(" ");
  const mergeDanger = {
    door: "two-way",
    blastRadius: closedCount > 3 || (quality?.totalPasses || 0) > 1 ? "medium" : "low",
  };
  return { beforeEvidence, afterEvidence, mergeDanger };
}

async function runExecuteQualityFinalize({
  cwd,
  repo,
  project,
  mode,
  specIssue,
  opParent,
  opParentKey,
  slug,
  targetBranch: explicitTargetBranch,
  startStage = "review",
  initialTotalPasses = 0,
  ticketNumbers = [],
  skipExecute = false,
  resumed = false,
  resumeState,
  resumedFixes,
  tickets,
  maxConcurrency,
  workspaceId,
  reuseIdle,
  poolOnly,
  worktree,
  timeoutMs,
  tempBase,
  pollIntervalMs,
  env,
  fetchFn,
  exec,
  gitExec,
  journal,
  runExecutor,
  runQuality,
  runFinalizer,
}) {
  const live = journal || createNullJournal();
  const specRef = {
    number: specIssue?.number ?? null,
    title: specIssue?.title ?? null,
    url: specIssue?.url ?? null,
  };
  const liveBase = { project, mode, spec: specRef, opKey: opParentKey || null };
  let execution = null;
  let targetBranch = explicitTargetBranch;

  if (!skipExecute) {
    await safeEmit(live, {
      ...liveBase,
      stage: "execute",
      state: "running",
      detail: "Executing the ready ticket frontier",
    });
    execution = await runExecutor({
      cwd,
      parentIssueNumber: specIssue.number,
      repo,
      mode,
      slug,
      maxConcurrency,
      workspaceId,
      reuseIdle,
      poolOnly,
      ...(worktree !== undefined ? { worktree } : {}),
      timeoutMs,
      tempBase,
      pollIntervalMs,
      env,
      fetch: fetchFn,
      exec,
      gitExec,
      journal: live,
    });

    if (!execution.ok) {
      await safeEmit(live, {
        ...liveBase,
        stage: "execute",
        state: "failed",
        detail: `${execution.failed?.length ?? 0} ticket(s) failed and need a human`,
      });
      return {
        ok: false,
        ...(resumed ? { resumed: true } : {}),
        status: "execution_failed",
        mode,
        specIssue,
        opParent,
        ...(resumeState ? { resumeState } : {}),
        ...(tickets ? { tickets } : {}),
        execution,
      };
    }
    targetBranch = execution.targetBranch;
    await safeEmit(live, {
      ...liveBase,
      stage: "execute",
      state: "done",
      detail: `${execution.completed?.length ?? 0} ticket(s) integrated into ${targetBranch}`,
    });
  }

  const resolvedTicketNumbers =
    ticketNumbers.length > 0
      ? ticketNumbers
      : (execution?.completed || []).map((c) => c.issueNumber).filter(Boolean);

  await safeEmit(live, {
    ...liveBase,
    stage: "quality",
    state: "running",
    detail: `Quality loop starting at ${startStage}`,
  });
  const quality = await runQuality({
    cwd,
    parentIssueNumber: specIssue.number,
    opParentKey,
    repo,
    targetBranch,
    startStage,
    initialTotalPasses,
    ticketNumbers: resolvedTicketNumbers,
    workspaceId,
    reuseIdle,
    timeoutMs,
    tempBase,
    pollIntervalMs,
    env,
    fetch: fetchFn,
    exec,
    gitExec,
    journal: live,
  });

  if (!quality.ok) {
    await safeEmit(live, {
      ...liveBase,
      stage: quality.failedStage || "quality",
      state: quality.escalated ? "waiting_human" : "failed",
      detail: quality.escalated
        ? "Quality loop escalated to ready-for-human"
        : "Quality loop failed",
    });
    return {
      ok: false,
      ...(resumed ? { resumed: true } : {}),
      status: quality.escalated ? "quality_escalated" : "quality_failed",
      mode,
      specIssue,
      opParent,
      ...(resumeState ? { resumeState } : {}),
      ...(resumedFixes ? { resumedFixes } : {}),
      ...(tickets ? { tickets } : {}),
      ...(execution ? { execution } : {}),
      quality,
    };
  }

  await safeEmit(live, {
    ...liveBase,
    stage: "quality",
    state: "done",
    detail: `Quality loop passed with ${quality.totalPasses ?? 0} rework pass(es)`,
  });

  const evidence = buildFinalEvidence({ spec: specIssue, execution, quality, tickets });
  await safeEmit(live, {
    ...liveBase,
    stage: "finalize",
    state: "running",
    detail: mode === "feat" ? "Pushing branch and opening the pull request" : "Closing the spec and marking it done",
  });
  const finalization = await runFinalizer({
    cwd,
    mode,
    parentIssueNumber: specIssue.number,
    opParentKey,
    repo,
    targetBranch,
    ...evidence,
    env,
    fetch: fetchFn,
    exec,
    gitExec,
  });

  await safeEmit(live, {
    ...liveBase,
    stage: "done",
    state: finalization.ok ? "done" : "failed",
    detail: finalization.ok
      ? mode === "feat"
        ? `Pull request ready: ${finalization.pr?.url || "created"}`
        : "Spec closed and OpenProject marked done"
      : "Finalization failed",
  });

  return {
    ok: finalization.ok,
    ...(resumed ? { resumed: true } : {}),
    status: "completed",
    mode,
    specIssue,
    opParent,
    ...(resumeState ? { resumeState } : {}),
    ...(resumedFixes ? { resumedFixes } : {}),
    ...(tickets ? { tickets } : {}),
    ...(execution ? { execution } : {}),
    quality,
    finalization,
  };
}

async function handleResumeFlow({
  resumeSpecNumber,
  auto,
  approved,
  explicitMode,
  slug,
  plan,
  gh,
  cwd,
  repo,
  project,
  maxConcurrency,
  workspaceId,
  reuseIdle,
  poolOnly,
  worktree,
  timeoutMs,
  tempBase,
  pollIntervalMs,
  env,
  fetchFn,
  exec,
  gitExec,
  journal,
  runExecutor,
  runFindings,
  runQuality,
  runFinalizer,
}) {
  let resumeState = await reconstructResumeState({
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

  const resolvedMode = explicitMode || resumeState.mode;
  const resolvedSlug = deriveSlugForResume({
    explicitSlug: slug,
    currentBranch: resumeState.currentBranch,
    specTitle: resumeState.spec?.title,
    specIssueNumber: resumeSpecNumber,
  });

  if (resumeState.resumePhase === "decompose_tickets") {
    if (!plan) {
      return {
        ok: true,
        resumed: true,
        status: "needs_plan",
        mode: resolvedMode,
        resumeState,
        message:
          "The Spec exists but has no sub-issues. Run the to-tickets skill on this spec, write { spec, tickets } to a temp plan file, and re-run with --plan-file.",
      };
    }
    const published = await publishPlan({
      cwd,
      repo,
      mode: resolvedMode,
      spec: plan.spec,
      tickets: plan.tickets,
      existingSpecIssue: resumeState.spec,
      existingOpParentKey: resumeState.opParentKey,
      env,
      fetch: fetchFn,
      exec,
    });
    if (!published.ok) {
      return {
        ok: false,
        resumed: true,
        status: "spec_check_failed",
        mode: resolvedMode,
        resumeState,
        ...published,
      };
    }
    resumeState = await reconstructResumeState({
      cwd,
      repo,
      specIssueNumber: resumeSpecNumber,
      env,
      fetch: fetchFn,
      exec,
      ...(gitExec ? { gitExec } : {}),
    });
  }

  if (resumeState.resumePhase === "awaiting_approval" && !auto && !approved) {
    return {
      ok: true,
      resumed: true,
      status: "awaiting_approval",
      approvalPrompt: APPROVAL_PROMPT,
      specIssue: resumeState.spec,
      opParent: resumeState.opParent,
      resumeState,
    };
  }

  if (resumeState.resumePhase === "implement" || resumeState.resumePhase === "awaiting_approval") {
    if (resumeState.resumePhase === "awaiting_approval" || !resumeState.approved) {
      await gh.addLabels(resumeSpecNumber, ["approved"]).catch(() => {});
    }
    for (const stalled of resumeState.stalledInProgress) {
      await gh.removeLabel(stalled.number, "in-progress").catch(() => {});
    }

    return runExecuteQualityFinalize({
      cwd,
      repo,
      project,
      mode: resolvedMode,
      specIssue: resumeState.spec,
      opParent: resumeState.opParent,
      opParentKey: resumeState.opParentKey,
      slug: resolvedSlug,
      resumed: true,
      resumeState,
      maxConcurrency,
      workspaceId,
      reuseIdle,
      poolOnly,
      ...(worktree !== undefined ? { worktree } : {}),
      timeoutMs,
      tempBase,
      pollIntervalMs,
      env,
      fetchFn,
      exec,
      gitExec,
      journal,
      runExecutor,
      runQuality,
      runFinalizer,
    });
  }

  if (resumeState.resumePhase === "quality_fix" || resumeState.resumePhase === "quality_or_finalize") {
    const targetBranch = await resolveTargetBranchForResume({
      cwd,
      mode: resolvedMode,
      specIssueNumber: resumeSpecNumber,
      currentBranch: resumeState.currentBranch,
      slug: resolvedSlug,
    });

    let startStage = "review";
    let initialTotalPasses = 0;
    const resumedFixes = [];
    if (resumeState.resumePhase === "quality_fix" && resumeState.openFindings.length > 0) {
      const grouped = groupFindingsByStage(resumeState.openFindings);
      let firstPendingStage = null;
      for (const stage of QUALITY_STAGE_ORDER) {
        const items = grouped.get(stage);
        if (!items || items.length === 0) continue;
        if (!firstPendingStage) firstPendingStage = stage;
        initialTotalPasses += 1;
        const fixRes = await runFindings({
          cwd,
          parentIssueNumber: resumeSpecNumber,
          opParentKey: resumeState.opParentKey,
          repo,
          targetBranch,
          stage,
          findings: items,
          stagePass: 1,
          totalPasses: initialTotalPasses,
          workspaceId,
          reuseIdle,
          poolOnly,
          worktree,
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
            opParent: resumeState.opParent,
            resumeState,
            resumedFixes,
          };
        }
      }
      if (firstPendingStage) {
        startStage = firstPendingStage;
      }
    }

    const ticketNumbers = resumeState.closedSubIssues.map((s) => s.number);
    return runExecuteQualityFinalize({
      cwd,
      repo,
      project,
      mode: resolvedMode,
      specIssue: resumeState.spec,
      opParent: resumeState.opParent,
      opParentKey: resumeState.opParentKey,
      slug: resolvedSlug,
      targetBranch,
      startStage,
      initialTotalPasses,
      ticketNumbers,
      skipExecute: true,
      resumed: true,
      resumeState,
      resumedFixes,
      maxConcurrency,
      workspaceId,
      reuseIdle,
      poolOnly,
      ...(worktree !== undefined ? { worktree } : {}),
      timeoutMs,
      tempBase,
      pollIntervalMs,
      env,
      fetchFn,
      exec,
      gitExec,
      journal,
      runExecutor,
      runQuality,
      runFinalizer,
    });
  }

  return {
    ok: true,
    resumed: true,
    status: resumeState.resumePhase,
    mode: resolvedMode,
    specIssue: resumeState.spec,
    opParent: resumeState.opParent,
    resumeState,
  };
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
  runExecutor = runFrontierExecutor,
  runFindings = runFindingsEngine,
  runQuality = runQualityLoop,
  runFinalizer = runFinalize,
  cwd = process.cwd(),
  repo,
  workspaceId,
  reuseIdle = false,
  poolOnly,
  worktree,
  maxConcurrency,
  timeoutMs = 120_000,
  tempBase = path.join(tmpdir(), "sf-worktrees"),
  pollIntervalMs = 500,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec,
  journal,
} = {}) {
  const parsed = parseFactoryArgs(args);
  const auto = explicitAuto ?? parsed.auto;
  const resumeSpecNumber = explicitResume ?? parsed.resumeSpecNumber;
  const prompt = explicitPrompt ?? parsed.prompt;
  const live = journal || createNullJournal();
  const config = await loadConfig(cwd).catch(() => null);
  const project = config?.openproject?.project ?? null;

  await safeEmit(live, {
    project,
    stage: "preflight",
    state: "running",
    detail: "Running preflight gates",
  });

  const preflight = await runPreflight({
    cwd,
    env,
    fetch: fetchFn,
    ...(exec ? { exec } : {}),
  });
  await safeEmit(live, {
    project,
    stage: "preflight",
    state: preflight.ok ? "done" : "failed",
    detail: preflight.ok ? "Preflight gates passed" : "Preflight gates failed",
  });
  if (!preflight.ok) {
    return {
      ok: false,
      status: "preflight_failed",
      preflight,
    };
  }

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const resolvedPoolOnly = poolOnly ?? config?.herdr?.poolOnly ?? false;
  const resolvedWorkspaceId = workspaceId || (resolvedPoolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);

  if (resumeSpecNumber) {
    await safeEmit(live, {
      project,
      stage: "resume",
      state: "running",
      detail: `Resuming spec #${resumeSpecNumber}`,
    });
    return handleResumeFlow({
      resumeSpecNumber,
      auto,
      approved,
      explicitMode,
      slug,
      plan,
      gh,
      cwd,
      repo,
      project,
      maxConcurrency,
      workspaceId: resolvedWorkspaceId,
      reuseIdle,
      poolOnly: resolvedPoolOnly,
      ...(worktree !== undefined ? { worktree } : {}),
      timeoutMs,
      tempBase,
      pollIntervalMs,
      env,
      fetchFn,
      exec,
      gitExec,
      journal: live,
      runExecutor,
      runFindings,
      runQuality,
      runFinalizer,
    });
  }

  let mode = explicitMode || null;
  if (!mode) {
    const classification = await classifyPrompt({ prompt, cwd });
    if (classification.ambiguous) {
      await safeEmit(live, {
        project,
        stage: "classify",
        state: "waiting_human",
        detail: "Prompt intent is ambiguous; a human must choose feat or fix",
      });
      return {
        ok: true,
        status: "needs_classification",
        classification,
      };
    }
    mode = classification.mode;
  }

  if (!plan) {
    await safeEmit(live, {
      project,
      mode,
      stage: "grilling",
      state: "running",
      detail: "Starting the grilling session",
    });
    const grilling = await startGrillingSession({
      prompt,
      cwd,
      timeoutMs,
      workspaceId: resolvedWorkspaceId,
      reuseIdle,
      poolOnly: resolvedPoolOnly,
      exec,
      env,
      tempDir: tempBase,
      pollIntervalMs,
      journal: live,
      project,
      mode,
    });
    if (!grilling.ok) {
      await safeEmit(live, {
        project,
        mode,
        stage: "grilling",
        state: grilling.status === "blocked" || grilling.status === "timeout" ? "waiting_human" : "failed",
        agent: grilling.paneId
          ? { paneId: grilling.paneId, harness: grilling.agent ?? null, model: null }
          : null,
        detail: grilling.error || "Grilling failed",
      });
      return {
        ok: false,
        status: "grilling_failed",
        mode,
        grilling,
      };
    }
    await safeEmit(live, {
      project,
      mode,
      stage: "grilling",
      state: "waiting_human",
      agent: {
        paneId: grilling.paneId ?? null,
        harness: grilling.agent ?? null,
        model: null,
        reused: Boolean(grilling.reused),
      },
      detail: grilling.questions || "Griller is waiting for human answers",
    });
    return {
      ok: true,
      status: "grilling_started",
      mode,
      grilling,
    };
  }

  const published = await publishPlan({
    cwd,
    repo,
    mode,
    spec: plan.spec,
    tickets: plan.tickets,
    env,
    fetch: fetchFn,
    exec,
  });
  if (!published.ok) {
    await safeEmit(live, {
      project,
      mode,
      stage: "plan",
      state: "failed",
      detail: published.error || "Spec-Kit consistency check failed",
    });
    return {
      ok: false,
      status: "spec_check_failed",
      mode,
      ...published,
    };
  }

  const specRef = {
    number: published.specIssue?.number ?? null,
    title: published.specIssue?.title ?? null,
    url: published.specIssue?.url ?? null,
  };
  await safeEmit(live, {
    project,
    mode,
    stage: "plan",
    state: "done",
    spec: specRef,
    opKey: published.opParent?.key ?? null,
    detail: `Published spec and ${published.tickets?.length ?? 0} ticket(s)`,
  });
  for (const ticket of published.tickets || []) {
    await safeEmit(live, {
      project,
      mode,
      spec: specRef,
      task: {
        id: ticket.id,
        issueNumber: ticket.issueNumber,
        title: ticket.title,
        url: ticket.url,
        opKey: ticket.openProjectKey,
        blockedBy: ticket.blockedBy || [],
      },
      stage: "plan",
      state: ticket.blockedBy?.length ? "waiting_dependency" : "queued",
      detail: ticket.blockedBy?.length
        ? `Waiting for blocker(s): ${ticket.blockedBy.join(", ")}`
        : "Ticket is ready in the frontier",
    });
  }

  if (!auto && !approved) {
    await safeEmit(live, {
      project,
      mode,
      stage: "awaiting_approval",
      state: "waiting_human",
      spec: specRef,
      opKey: published.opParent?.key ?? null,
      detail: APPROVAL_PROMPT,
    });
    return {
      ok: true,
      status: "awaiting_approval",
      approvalPrompt: APPROVAL_PROMPT,
      mode,
      specIssue: published.specIssue,
      opParent: published.opParent,
      tickets: published.tickets,
      resumeCommand: `/factory --resume #${published.specIssue.number}`,
    };
  }

  await gh.addLabels(published.specIssue.number, ["approved"]).catch(() => {});

  const resolvedSlug = slug || slugify(plan.spec?.title || prompt || `spec-${published.specIssue.number}`);
  return runExecuteQualityFinalize({
    cwd,
    repo,
    project,
    mode,
    specIssue: published.specIssue,
    opParent: published.opParent,
    opParentKey: published.opParent.key,
    slug: resolvedSlug,
    tickets: published.tickets,
    maxConcurrency,
    workspaceId: resolvedWorkspaceId,
    reuseIdle,
    poolOnly: resolvedPoolOnly,
    timeoutMs,
    tempBase,
    pollIntervalMs,
    env,
    fetchFn,
    exec,
    gitExec,
    journal: live,
    runExecutor,
    runQuality,
    runFinalizer,
  });
}
