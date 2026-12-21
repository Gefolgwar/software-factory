import { tmpdir } from "node:os";
import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import { runPreflight } from "./preflight.mjs";
import { runGrillingLoop } from "./grilling.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { runFrontierExecutor } from "./executor.mjs";
import { runFindingsEngine } from "./findings.mjs";
import { runQualityLoop } from "./quality.mjs";
import { runFinalize } from "./finalize.mjs";
import { slugify } from "./worktree.mjs";
import { discoverSkills, formatSkillInstructions, selectRelevantSkills } from "./skills.mjs";
import {
  defaultExec,
  extractOpenProjectKey,
  extractJsonObject,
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

async function synthesizePlanInHerdr({
  prompt,
  mode,
  grillSummary,
  cwd,
  workspaceId,
  reuseIdle,
  poolOnly = false,
  timeoutMs,
  exec,
  env,
  tempDir,
  pollIntervalMs,
}) {
  const constitutionDoc = await readConstitutionDoc(cwd);
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));
  const skillsCatalog = await discoverSkills({ cwd }).catch(() => ({ all: [] }));
  const synthSkills = selectRelevantSkills(skillsCatalog, { defaults: ["to-spec", "to-tickets"] });
  const synthSkillHint = formatSkillInstructions(synthSkills);
  const coordinator = createHerdrCoordinator({ exec, env, tempDir, pollIntervalMs });

  const synthPrompt = [
    "Synthesize a Spec-Kit specification and vertical-slice ticket DAG in strict JSON.",
    "Do NOT write any .md, .specify/, .scratch/, jobs/, GLOSSARY.md, or docs/adr/ files into the repository.",
    'Return ONLY JSON matching: {"spec":{"title","problem","solution","userStories":[],"testingDecisions"},"tickets":[{"id","title","body","storyRefs":[],"acceptanceCriteria":[],"blockedBy":[]}]}',
    "",
    `Mode: ${mode}`,
    `User Prompt: ${prompt}`,
    synthSkillHint,
    grillSummary ? `Grilling Summary:\n${grillSummary}` : "",
    constitutionDoc.content ? `${constitutionDoc.path}:\n${constitutionDoc.content}` : "",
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
      poolOnly,
      waitForIdleMs: poolOnly ? timeoutMs : 0,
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
    return extractJsonObject(
      readRes.text,
      "Headless Spec-Kit synthesis did not return valid JSON { spec, tickets }."
    );
  } finally {
    await coordinator.cleanup().catch(() => {});
  }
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
  runExecutor,
  runQuality,
  runFinalizer,
}) {
  let execution = null;
  let targetBranch = explicitTargetBranch;

  if (!skipExecute) {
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
    });

    if (!execution.ok) {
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
  }

  const resolvedTicketNumbers =
    ticketNumbers.length > 0
      ? ticketNumbers
      : (execution?.completed || []).map((c) => c.issueNumber).filter(Boolean);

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
  });

  if (!quality.ok) {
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

  const evidence = buildFinalEvidence({ spec: specIssue, execution, quality, tickets });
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
    const resolvedPlan =
      plan ||
      (await synthesizePlanInHerdr({
        prompt: resumeState.spec?.body || resumeState.spec?.title,
        mode: resolvedMode,
        grillSummary: "",
        cwd,
        workspaceId,
        reuseIdle,
        timeoutMs,
        exec,
        env,
        tempDir: tempBase,
        pollIntervalMs,
      }));
    const published = await publishPlan({
      cwd,
      repo,
      mode: resolvedMode,
      spec: resolvedPlan.spec,
      tickets: resolvedPlan.tickets,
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
  initialAnswers,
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
  const config = await loadConfig(cwd).catch(() => null);
  const resolvedPoolOnly = poolOnly ?? config?.herdr?.poolOnly ?? false;
  const resolvedWorkspaceId = workspaceId || (resolvedPoolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);

  if (resumeSpecNumber) {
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
      return {
        ok: true,
        status: "needs_classification",
        classification,
      };
    }
    mode = classification.mode;
  }

  const grillResult = await runGrillingLoop({
    prompt,
    cwd,
    timeoutMs,
    workspaceId: resolvedWorkspaceId,
    reuseIdle,
    poolOnly: resolvedPoolOnly,
    initialAnswers,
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

  const resolvedPlan =
    plan ||
    (await synthesizePlanInHerdr({
      prompt,
      mode,
      grillSummary: grillResult.summary,
      cwd,
      workspaceId: resolvedWorkspaceId,
      reuseIdle,
      poolOnly: resolvedPoolOnly,
      timeoutMs,
      exec,
      env,
      tempDir: tempBase,
      pollIntervalMs,
    }));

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

  const resolvedSlug = slug || slugify(resolvedPlan.spec?.title || prompt || `spec-${published.specIssue.number}`);
  return runExecuteQualityFinalize({
    cwd,
    repo,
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
    runExecutor,
    runQuality,
    runFinalizer,
  });
}
