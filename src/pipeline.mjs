import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createOpenProjectClient } from "./openproject.mjs";
import {
  defaultExec,
  extractOpenProjectKey,
  formatOpenProjectSubject,
  loadConfig,
  readConstitutionDoc,
  readOptionalText,
  resolveGithubType,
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
    const ticketType = resolveGithubType({
      labels: ticket.labels,
      title: ticket.title,
      type: ticket.type,
      isSubtask: true,
    });
    const labels = [...new Set([...(Array.isArray(ticket.labels) ? ticket.labels : []), ticketType, "ready-for-agent"])];

    const subIssue = await gh.createSubIssue({
      parentNumber: specIssueNumber,
      title: ticket.title,
      body: formatTicketBody({
        ticket,
        specIssueNumber,
        openProjectKey: null,
      }),
      labels,
    });

    const criteriaText = (ticket.acceptanceCriteria || []).join("\n");
    const opSub = await op.createSubTask({
      parentKey: opParentKey,
      type: ticketType,
      summary: formatOpenProjectSubject(ticket.title, subIssue.number),
      description: [
        `GitHub: [GitHub Ticket #${subIssue.number}: ${ticket.title}](${subIssue.url})`,
        criteriaText,
      ]
        .filter(Boolean)
        .join("\n\n"),
    });

    await gh.updateIssue(subIssue.number, {
      body: formatTicketBody({
        ticket,
        specIssueNumber,
        openProjectKey: opSub.key,
      }),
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
      type: ticketType,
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

  const specType = mode === "fix" ? "fix" : "feat";

  let specIssue = existingSpecIssue;
  let createdSpecIssue = false;
  if (!specIssue) {
    specIssue = await gh.createIssue({
      title: spec.title,
      body: formatSpecBody({ spec, mode, opParentKey: existingOpParentKey || null }),
      labels: ["spec", specType, "ready-for-agent"],
    });
    createdSpecIssue = true;
  }

  let opParent;
  if (existingOpParentKey) {
    opParent = await op.getWorkPackage(existingOpParentKey);
  } else {
    opParent = await op.createParentWorkPackage({
      type: specType,
      summary: formatOpenProjectSubject(spec.title, specIssue.number),
      description: [
        specIssue.url ? `GitHub: [GitHub Spec #${specIssue.number}: ${spec.title}](${specIssue.url})` : null,
        `${spec.problem || ""}\n\n${spec.solution || ""}`.trim(),
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
  }

  if (createdSpecIssue) {
    await gh.updateIssue(specIssue.number, {
      body: formatSpecBody({ spec, mode, opParentKey: opParent.key }),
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

