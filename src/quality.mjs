import { tmpdir } from "node:os";
import path from "node:path";
import { createGitHubClient } from "./github.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { runFindingsEngine } from "./findings.mjs";
import { safeEmit } from "./journal.mjs";
import { discoverSkills, formatSkillInstructions, selectRelevantSkills } from "./skills.mjs";
import {
  defaultExec,
  extractJsonObject,
  loadConfig,
  QUALITY_STAGE_ORDER,
  readConstitutionDoc,
  readOptionalText,
} from "./shared.mjs";

const FOWLER_SMELL_BASELINE = [
  "- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. -> rename it.",
  "- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. -> extract the shared shape.",
  "- **Feature Envy**: a method that reaches into another object's data more than its own. -> move the method onto the data it envies.",
  "- **Data Clumps**: the same few fields or params keep travelling together. -> bundle them into one type.",
  "- **Primitive Obsession**: a primitive or string standing in for a domain concept. -> give the concept its own small type.",
  "- **Repeated Switches**: the same switch/if-cascade on the same type recurs across the change. -> replace with polymorphism or shared map.",
  "- **Shotgun Surgery**: one logical change forces scattered edits across many files in the diff. -> gather into one module.",
  "- **Divergent Change**: one file or module is edited for several unrelated reasons. -> split by reason to change.",
  "- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. -> delete it.",
  "- **Message Chains**: long a.b().c().d() navigation the caller shouldn't depend on. -> hide behind one method.",
  "- **Middle Man**: a class or function that mostly just delegates onward. -> cut it and call directly.",
  "- **Refused Bequest**: a subclass or implementer that ignores most of what it inherits. -> use composition.",
].join("\n");

const MAX_DIFF_CHARS = 64_000;

async function resolveFixModeRange({ cwd, baseBranch, targetBranch, ticketNumbers = [], gitExec, env }) {
  if (ticketNumbers.length > 0) {
    const logRes = await gitExec(
      "git",
      ["log", "--format=%H %s", "-n", "50", targetBranch],
      { cwd, env }
    );
    if (logRes.exitCode === 0 && logRes.stdout.trim()) {
      const ticketPattern = new RegExp(`#(?:${ticketNumbers.map((n) => Number(n)).join("|")})\\b`);
      const matchedCommits = logRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => ticketPattern.test(line))
        .map((line) => line.split(/\s+/)[0]);
      if (matchedCommits.length > 0) {
        const oldestCommit = matchedCommits[matchedCommits.length - 1];
        const parentRes = await gitExec("git", ["rev-parse", "--verify", `${oldestCommit}^`], { cwd, env });
        if (parentRes.exitCode === 0 && parentRes.stdout.trim()) {
          return `${parentRes.stdout.trim()}..${targetBranch}`;
        }
      }
    }
  }

  const reflogRes = await gitExec("git", ["rev-parse", "--verify", `${baseBranch}@{1}`], { cwd, env });
  if (reflogRes.exitCode === 0 && reflogRes.stdout.trim()) {
    const tipRes = await gitExec("git", ["rev-parse", targetBranch], { cwd, env });
    if (tipRes.exitCode === 0 && reflogRes.stdout.trim() !== tipRes.stdout.trim()) {
      return `${reflogRes.stdout.trim()}..${targetBranch}`;
    }
  }

  const parentCheck = await gitExec("git", ["rev-parse", "--verify", `${targetBranch}~1`], { cwd, env });
  if (parentCheck.exitCode === 0) {
    return `${targetBranch}~1..${targetBranch}`;
  }
  return targetBranch;
}

function formatDiffText(rawDiff, touchedFiles) {
  if (rawDiff.length <= MAX_DIFF_CHARS) {
    return { diffText: rawDiff, truncated: false };
  }
  const notice = `\n\n[DIFF TRUNCATED at ${MAX_DIFF_CHARS} of ${rawDiff.length} chars; inspect full touched files in repo: ${touchedFiles.join(", ")}]`;
  return {
    diffText: rawDiff.slice(0, MAX_DIFF_CHARS) + notice,
    truncated: true,
  };
}

async function collectChangeScope({ cwd, baseBranch, targetBranch, ticketNumbers = [], gitExec, env }) {
  const mergeBaseRes = await gitExec("git", ["merge-base", baseBranch, targetBranch], { cwd, env });
  const baseRef = mergeBaseRes.exitCode === 0 && mergeBaseRes.stdout.trim()
    ? mergeBaseRes.stdout.trim()
    : null;

  const targetTipRes = await gitExec("git", ["rev-parse", targetBranch], { cwd, env });
  const targetTip = targetTipRes.exitCode === 0 ? targetTipRes.stdout.trim() : "";

  let diffRange;
  if (baseRef && targetTip && baseRef !== targetTip) {
    diffRange = `${baseRef}..${targetBranch}`;
  } else {
    diffRange = await resolveFixModeRange({ cwd, baseBranch, targetBranch, ticketNumbers, gitExec, env });
  }

  const filesRes = await gitExec("git", ["diff", "--name-only", diffRange], { cwd, env });
  let touchedFiles = filesRes.exitCode === 0
    ? filesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : [];

  if (touchedFiles.length === 0) {
    const showRes = await gitExec("git", ["show", "--pretty=format:", "--name-only", targetBranch], { cwd, env });
    if (showRes.exitCode === 0) {
      touchedFiles = showRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
  }

  const diffRes = await gitExec("git", ["diff", diffRange], { cwd, env });
  const rawDiff = diffRes.exitCode === 0 ? diffRes.stdout : "";
  const { diffText, truncated } = formatDiffText(rawDiff, touchedFiles);

  return {
    diffRange,
    touchedFiles,
    diffText,
    diffTruncated: truncated,
  };
}

function normalizeFinding(item, defaultAxis) {
  if (!item || typeof item !== "object") return null;
  const title = String(item.title || item.summary || item.problem || "").trim();
  if (!title) return null;
  const axis = item.axis ? String(item.axis).trim() : defaultAxis;
  const severity = item.severity ? String(item.severity).trim().toLowerCase() : "medium";
  const file = item.file ? String(item.file).trim() : undefined;
  const description = [
    axis ? `Axis: ${axis}` : null,
    item.description || item.problem || item.detail || title,
    item.recommendation || item.solution ? `Recommendation: ${item.recommendation || item.solution}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    title,
    description,
    severity,
    ...(file ? { file } : {}),
    ...(axis ? { axis } : {}),
  };
}

export function parseQualityFindings(stage, rawText) {
  const parsed = typeof rawText === "string"
    ? extractJsonObject(rawText, "Quality stage pane did not return valid JSON.")
    : rawText;
  if (stage === "review") {
    const standards = Array.isArray(parsed?.standards)
      ? parsed.standards.map((f) => normalizeFinding(f, "standards")).filter(Boolean)
      : [];
    const spec = Array.isArray(parsed?.spec)
      ? parsed.spec.map((f) => normalizeFinding(f, "spec")).filter(Boolean)
      : [];
    const flat = Array.isArray(parsed?.findings)
      ? parsed.findings.map((f) => normalizeFinding(f, f?.axis || "standards")).filter(Boolean)
      : [];
    const findings = [...standards, ...spec, ...flat];
    return {
      findings,
      axes: { standards, spec },
      summary: String(parsed?.summary || ""),
    };
  }

  const findings = Array.isArray(parsed?.findings)
    ? parsed.findings.map((f) => normalizeFinding(f, stage)).filter(Boolean)
    : [];
  return {
    findings,
    summary: String(parsed?.summary || ""),
  };
}

function buildStagePrompt(stage, { spec, constitutionDoc, claudeDoc, scope, selectedSkills = [] }) {
  const touchedList = scope.touchedFiles.length > 0 ? scope.touchedFiles.join(", ") : "(none detected)";
  const skillBlock = formatSkillInstructions(selectedSkills);
  const guardrails = [
    "CRITICAL GUARDRAILS:",
    "- Do NOT edit files, auto-patch, or run git commit. Report findings only as structured JSON.",
    "- Do NOT create any Markdown, HTML, .scratch/, jobs/, GLOSSARY.md, docs/adr/, or CLAUDE-SECURITY-* artifacts in the repo.",
    "- Write every finding title, description, recommendation, and summary in English; they are published to GitHub and OpenProject.",
    "- Do NOT open a browser.",
    ...(skillBlock ? ["", skillBlock] : []),
  ].join("\n");

  if (stage === "review") {
    return [
      "Stage 1 — Dual-Axis Headless Code Review (Standards & Spec).",
      guardrails,
      "Evaluate two separate axes independently:",
      "1. **Standards axis**: check the diff against docs/constitution.md, CLAUDE.md, and the Fowler smell baseline (repo standards override baseline; skip tooling-enforced formatting):",
      FOWLER_SMELL_BASELINE,
      "2. **Spec axis**: verify missing requirements, scope creep, or wrong behaviour against the GitHub Spec.",
      'Return ONLY JSON: {"standards":[{"title","file","severity","description"}],"spec":[{"title","file","severity","description"}],"summary":"..."}',
      "",
      `GitHub Spec #${spec.number}: ${spec.title}`,
      spec.body || "",
      constitutionDoc?.content ? `${constitutionDoc.path}:\n${constitutionDoc.content}` : "",
      claudeDoc ? `CLAUDE.md:\n${claudeDoc}` : "",
      `Touched files (${scope.diffRange}): ${touchedList}`,
      scope.diffText ? `Diff:\n${scope.diffText}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  if (stage === "architecture") {
    return [
      "Stage 2 — Headless Architecture & Code Quality Review (codebase-design deepening).",
      guardrails,
      "- Do not open a browser and do not write HTML files into the repo or temp dir.",
      "- Scope strictly to the touched files/modules listed below.",
      "- Use exact codebase-design vocabulary: module, interface, implementation, depth, seam, adapter, leverage, locality, and the deletion test.",
      'Return ONLY JSON: {"findings":[{"title","file","severity","description","recommendation"}],"summary":"..."}',
      "",
      `Touched files (${scope.diffRange}): ${touchedList}`,
      scope.diffText ? `Diff:\n${scope.diffText}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  return [
    "Stage 3 — Headless Diff-Scoped Security Audit.",
    guardrails,
    "- Do not write CLAUDE-SECURITY-* folders or files, and do not auto-patch outside the Finding -> Fix -> Report engine.",
    "- Audit only vulnerabilities introduced or exposed by the diff (sources, sinks, auth/validation guards, injection, traversal, secrets).",
    'Return ONLY JSON: {"findings":[{"title","file","severity","description","recommendation"}],"summary":"..."}',
    "",
    `Touched files (${scope.diffRange}): ${touchedList}`,
    scope.diffText ? `Diff:\n${scope.diffText}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const STAGE_JSON_MARKER = {
  review: /"(?:standards|spec|findings)"\s*:/,
  architecture: /"findings"\s*:/,
  security: /"findings"\s*:/,
};

async function runAuditStageInPane({
  stage,
  spec,
  constitutionDoc,
  claudeDoc,
  scope,
  selectedSkills,
  cwd,
  workspaceId,
  reuseIdle,
  poolOnly,
  timeoutMs,
  coordinator,
  journal,
  project,
}) {
  const pane = await coordinator.acquireClaudePane({
    name: `sf-qual-${stage}-${Math.random().toString(36).slice(2, 6)}`,
    cwd,
    workspaceId,
    reuseIdle,
    poolOnly,
    waitForIdleMs: poolOnly ? timeoutMs : 0,
    direction: "right",
  });
  const agent = {
    paneId: pane.paneId,
    harness: pane.agent ?? null,
    model: null,
    reused: Boolean(pane.reused),
  };
  await safeEmit(journal, {
    project,
    stage,
    state: "running",
    agent,
    detail: `Auditor pane assigned for ${stage}`,
  });

  try {
    const prompt = buildStagePrompt(stage, { spec, constitutionDoc, claudeDoc, scope, selectedSkills });
    await coordinator.sendPrompt(pane.paneId, prompt, { wait: true, timeoutMs });
    const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
    if (!waitRes.ok) {
      throw new Error(`Quality stage ${stage} pane ${pane.paneId} stopped with ${waitRes.reason}`);
    }
    const readRes = await coordinator.readOutput(pane.paneId, {
      lines: 200,
      fallbackIfMissing: STAGE_JSON_MARKER[stage] || /"findings"\s*:/,
    });
    const parsed = parseQualityFindings(stage, readRes.text);
    await safeEmit(journal, {
      project,
      stage,
      state: parsed.findings.length > 0 ? "running" : "done",
      agent,
      detail:
        parsed.findings.length > 0
          ? `${parsed.findings.length} finding(s) reported; starting findings engine`
          : `${stage} audit passed with no findings`,
    });
    return {
      paneId: pane.paneId,
      ...parsed,
    };
  } catch (err) {
    await safeEmit(journal, {
      project,
      stage,
      state: "waiting_human",
      agent,
      detail: err.message,
    });
    throw err;
  } finally {
    if (!pane.reused) {
      await coordinator.closePane(pane.paneId).catch(() => {});
    } else {
      coordinator.releasePane?.(pane.paneId);
    }
  }
}

export async function runQualityLoop({
  cwd = process.cwd(),
  parentIssueNumber,
  opParentKey,
  repo,
  targetBranch,
  baseBranch,
  startStage = "review",
  initialTotalPasses = 0,
  maxTotalPasses = 3,
  ticketNumbers = [],
  workspaceId,
  reuseIdle = false,
  poolOnly,
  timeoutMs = 120_000,
  tempBase = path.join(tmpdir(), "sf-worktrees"),
  pollIntervalMs = 500,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec = defaultExec,
  findingsRunner = runFindingsEngine,
  journal,
} = {}) {
  if (!parentIssueNumber) throw new Error("parentIssueNumber is required.");
  if (!targetBranch) throw new Error("targetBranch is required.");

  const startIdx = QUALITY_STAGE_ORDER.indexOf(startStage);
  if (startIdx === -1) {
    throw new Error(`Invalid startStage "${startStage}". Expected review | architecture | security.`);
  }

  const config = await loadConfig(cwd);
  const project = config.openproject.project;
  const resolvedPoolOnly = poolOnly ?? config.herdr?.poolOnly ?? false;
  const resolvedWorkspaceId = workspaceId || (resolvedPoolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);
  const skillsCatalog = await discoverSkills({
    projectName: config.openproject.project,
    cwd,
  }).catch(() => ({ all: [] }));
  const stageSkillMap = {
    review: "code-review",
    architecture: "architecture",
    security: "security",
  };
  const maxStagePasses = config.maxReworkPasses ?? 2;
  const resolvedBase = baseBranch || config.git.defaultBranch;

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const spec = await gh.getIssue(parentIssueNumber);
  const constitutionDoc = await readConstitutionDoc(cwd);
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));

  const coordinator = createHerdrCoordinator({
    ...(exec ? { exec } : {}),
    env,
    tempDir: tempBase,
    pollIntervalMs,
  });

  const stageResults = [];
  let totalPasses = initialTotalPasses;

  try {
    for (let i = startIdx; i < QUALITY_STAGE_ORDER.length; i += 1) {
      const stage = QUALITY_STAGE_ORDER[i];
      let stagePass = 0;
      const stageFindingsResolved = [];

      while (true) {
        await safeEmit(journal, {
          project,
          stage,
          state: "running",
          detail: `Quality stage ${stage} (pass ${stagePass + 1})`,
        });
        const scope = await collectChangeScope({
          cwd,
          baseBranch: resolvedBase,
          targetBranch,
          ticketNumbers,
          gitExec,
          env,
        });

        const stageSkills = selectRelevantSkills(skillsCatalog, {
          defaults: [stageSkillMap[stage]].filter(Boolean),
          explicit: config.skills || [],
        });

        const audit = await runAuditStageInPane({
          stage,
          spec,
          constitutionDoc,
          claudeDoc,
          scope,
          selectedSkills: stageSkills,
          cwd,
          workspaceId: resolvedWorkspaceId,
          reuseIdle,
          poolOnly: resolvedPoolOnly,
          timeoutMs,
          coordinator,
          journal,
          project,
        });

        if (audit.findings.length === 0) {
          stageResults.push({
            stage,
            ok: true,
            passes: stagePass,
            resolved: stageFindingsResolved,
            summary: audit.summary,
          });
          await safeEmit(journal, {
            project,
            stage,
            state: "done",
            detail: `${stage} audit passed after ${stagePass} rework pass(es)`,
          });
          break;
        }

        stagePass += 1;
        totalPasses += 1;

        const engineRes = await findingsRunner({
          cwd,
          parentIssueNumber,
          opParentKey,
          repo,
          targetBranch,
          stage,
          findings: audit.findings,
          stagePass,
          totalPasses,
          maxTotalPasses,
          workspaceId: resolvedWorkspaceId,
          reuseIdle,
          poolOnly: resolvedPoolOnly,
          worktree: config.worktree,
          timeoutMs,
          tempBase,
          pollIntervalMs,
          env,
          fetch: fetchFn,
          exec,
          gitExec,
          journal,
        });

        stageFindingsResolved.push(...(engineRes.resolved || []));

        if (!engineRes.ok || engineRes.escalated) {
          stageResults.push({
            stage,
            ok: false,
            escalated: true,
            passes: stagePass,
            resolved: stageFindingsResolved,
            escalatedFindings: engineRes.escalatedFindings || [],
          });
          await safeEmit(journal, {
            project,
            stage,
            state: "waiting_human",
            detail: `Rework cap exceeded at ${stage}; escalated to ready-for-human`,
          });
          return {
            ok: false,
            escalated: true,
            failedStage: stage,
            totalPasses,
            maxStagePasses,
            maxTotalPasses,
            stages: stageResults,
            escalatedFindings: engineRes.escalatedFindings || [],
          };
        }
      }
    }
  } finally {
    await coordinator.cleanup().catch(() => {});
  }

  return {
    ok: true,
    escalated: false,
    totalPasses,
    stages: stageResults,
  };
}
