import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateFactoryConfig } from "./config.mjs";
import { createGitHubClient } from "./github.mjs";
import { createHerdrCoordinator } from "./herdr.mjs";
import { runFindingsEngine } from "./findings.mjs";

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

const STAGE_ORDER = ["review", "architecture", "security"];

function defaultGitExec(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { cwd: options.cwd, env: options.env, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode = typeof error.code === "number" ? error.code : 1;
          resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
          return;
        }
        resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
      }
    );
  });
}

async function readOptionalText(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return "";
  }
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

async function collectChangeScope({ cwd, baseBranch, targetBranch, gitExec, env }) {
  const mergeBaseRes = await gitExec("git", ["merge-base", baseBranch, targetBranch], { cwd, env });
  const baseRef = mergeBaseRes.exitCode === 0 && mergeBaseRes.stdout.trim()
    ? mergeBaseRes.stdout.trim()
    : null;

  let diffRange = baseRef ? `${baseRef}..${targetBranch}` : `${targetBranch}~1..${targetBranch}`;
  if (baseRef && baseRef === (await gitExec("git", ["rev-parse", targetBranch], { cwd, env })).stdout.trim()) {
    diffRange = `${targetBranch}~1..${targetBranch}`;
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
  const diffText = diffRes.exitCode === 0 ? diffRes.stdout : "";

  return {
    diffRange,
    touchedFiles,
    diffText: diffText.slice(0, 24_000),
  };
}

function extractJsonObject(text) {
  const raw = String(text ?? "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Quality stage pane did not return valid JSON.");
  }
  return JSON.parse(candidate.slice(start, end + 1));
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
  const parsed = typeof rawText === "string" ? extractJsonObject(rawText) : rawText;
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

function buildStagePrompt(stage, { spec, contributionDoc, claudeDoc, scope }) {
  const touchedList = scope.touchedFiles.length > 0 ? scope.touchedFiles.join(", ") : "(none detected)";
  const guardrails = [
    "CRITICAL GUARDRAILS:",
    "- Do NOT edit files, auto-patch, or run git commit. Report findings only as structured JSON.",
    "- Do NOT create any Markdown, HTML, .scratch/, jobs/, GLOSSARY.md, docs/adr/, or CLAUDE-SECURITY-* artifacts in the repo.",
    "- Do NOT open a browser.",
  ].join("\n");

  if (stage === "review") {
    return [
      "Stage 1 — Dual-Axis Headless Code Review (Standards & Spec).",
      guardrails,
      "Evaluate two separate axes independently:",
      "1. **Standards axis**: check the diff against docs/contribution.md, CLAUDE.md, and the Fowler smell baseline (repo standards override baseline; skip tooling-enforced formatting):",
      FOWLER_SMELL_BASELINE,
      "2. **Spec axis**: verify missing requirements, scope creep, or wrong behaviour against the GitHub Spec.",
      'Return ONLY JSON: {"standards":[{"title","file","severity","description"}],"spec":[{"title","file","severity","description"}],"summary":"..."}',
      "",
      `GitHub Spec #${spec.number}: ${spec.title}`,
      spec.body || "",
      contributionDoc ? `docs/contribution.md:\n${contributionDoc}` : "",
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

async function runAuditStageInPane({
  stage,
  spec,
  contributionDoc,
  claudeDoc,
  scope,
  cwd,
  workspaceId,
  reuseIdle,
  timeoutMs,
  coordinator,
}) {
  const pane = await coordinator.acquireClaudePane({
    name: `sf-qual-${stage}-${Math.random().toString(36).slice(2, 6)}`,
    cwd,
    workspaceId,
    reuseIdle,
    direction: "right",
  });

  try {
    const prompt = buildStagePrompt(stage, { spec, contributionDoc, claudeDoc, scope });
    await coordinator.sendPrompt(pane.paneId, prompt, { wait: true, timeoutMs });
    const waitRes = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
    if (!waitRes.ok) {
      throw new Error(`Quality stage ${stage} pane ${pane.paneId} stopped with ${waitRes.reason}`);
    }
    const readRes = await coordinator.readOutput(pane.paneId, {
      lines: 200,
      fallbackIfMissing: /\{/,
    });
    return {
      paneId: pane.paneId,
      ...parseQualityFindings(stage, readRes.text),
    };
  } finally {
    if (!pane.reused) {
      await coordinator.closePane(pane.paneId).catch(() => {});
    }
  }
}

export async function runQualityLoop({
  cwd = process.cwd(),
  parentIssueNumber,
  jiraParentKey,
  repo,
  targetBranch,
  baseBranch,
  startStage = "review",
  maxTotalPasses = 3,
  workspaceId,
  reuseIdle = false,
  timeoutMs = 120_000,
  tempBase = path.join(tmpdir(), "sf-worktrees"),
  pollIntervalMs = 500,
  env = process.env,
  fetch: fetchFn = globalThis.fetch,
  exec,
  gitExec = defaultGitExec,
  findingsRunner = runFindingsEngine,
} = {}) {
  if (!parentIssueNumber) throw new Error("parentIssueNumber is required.");
  if (!targetBranch) throw new Error("targetBranch is required.");

  const startIdx = STAGE_ORDER.indexOf(startStage);
  if (startIdx === -1) {
    throw new Error(`Invalid startStage "${startStage}". Expected review | architecture | security.`);
  }

  const config = await loadConfig(cwd);
  const maxStagePasses = config.maxReworkPasses ?? 2;
  const resolvedBase = baseBranch || config.git.defaultBranch;

  const gh = createGitHubClient({ repo, cwd, env, ...(exec ? { exec } : {}) });
  const spec = await gh.getIssue(parentIssueNumber);
  const contributionDoc = await readOptionalText(path.join(cwd, "docs", "contribution.md"));
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));

  const coordinator = createHerdrCoordinator({
    ...(exec ? { exec } : {}),
    env,
    tempDir: tempBase,
    pollIntervalMs,
  });

  const stageResults = [];
  let totalPasses = 0;

  try {
    for (let i = startIdx; i < STAGE_ORDER.length; i += 1) {
      const stage = STAGE_ORDER[i];
      let stagePass = 0;
      const stageFindingsResolved = [];

      while (true) {
        const scope = await collectChangeScope({
          cwd,
          baseBranch: resolvedBase,
          targetBranch,
          gitExec,
          env,
        });

        const audit = await runAuditStageInPane({
          stage,
          spec,
          contributionDoc,
          claudeDoc,
          scope,
          cwd,
          workspaceId,
          reuseIdle,
          timeoutMs,
          coordinator,
        });

        if (audit.findings.length === 0) {
          stageResults.push({
            stage,
            ok: true,
            passes: stagePass,
            resolved: stageFindingsResolved,
            summary: audit.summary,
          });
          break;
        }

        stagePass += 1;
        totalPasses += 1;

        const engineRes = await findingsRunner({
          cwd,
          parentIssueNumber,
          jiraParentKey,
          repo,
          targetBranch,
          stage,
          findings: audit.findings,
          stagePass,
          totalPasses,
          maxTotalPasses,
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
