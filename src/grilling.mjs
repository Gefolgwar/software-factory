import path from "node:path";
import { createHerdrCoordinator } from "./herdr.mjs";
import { safeEmit } from "./journal.mjs";
import { readConstitutionDoc, readOptionalText } from "./shared.mjs";
import { discoverSkills, formatSkillInstructions, selectRelevantSkills } from "./skills.mjs";

export const FRONTIER_EMPTY_MARKER = "FRONTIER_EMPTY";

function buildConstitutionContext(constitutionDoc, claudeDoc) {
  const parts = [];
  if (constitutionDoc?.content?.trim()) {
    parts.push(`## ${constitutionDoc.path}\n${constitutionDoc.content.trim()}`);
  }
  if (claudeDoc.trim()) {
    parts.push(`## CLAUDE.md\n${claudeDoc.trim()}`);
  }
  return parts.join("\n\n");
}

export function buildGrillerInitPrompt({ prompt, cwd, constitution, skillHint }) {
  return [
    "You are the **Griller** in an interactive design-tree grilling session. The **Orchestrator** is your user; it answers your questions in the neighboring Herdr pane.",
    "Read and follow the assigned grilling SKILL.md listed under Assigned Skills below.",
    "Ask only the current frontier questions, one round at a time, in exactly this format: `❓ **Q1** - **<title>**: <body>` followed by `➡️ <recommended answer>` and `---` between questions.",
    "Find facts yourself by inspecting the repository, tests, docs, and constitution. Do not ask the Orchestrator for anything you can verify yourself.",
    "Do not edit files. Do not synthesize the spec or tickets; the Orchestrator does that after grilling.",
    "Ask questions and hold the dialog in the user's language. Write the final synthesis and any content intended for the spec in English, because it becomes GitHub/OpenProject documentation.",
    `When the frontier is empty, output ${FRONTIER_EMPTY_MARKER}, a concise standalone synthesis (not a raw Q&A transcript), and a final confirmation question asking whether the Orchestrator's intent was understood correctly. Then wait for the Orchestrator's confirmation.`,
    `Work in \`${cwd}\` and keep any temporary files outside the repository.`,
    "",
    "## User Prompt",
    prompt,
    "",
    constitution,
    "",
    skillHint,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function startGrillingSession({
  prompt,
  cwd = process.cwd(),
  timeoutMs = 120_000,
  workspaceId,
  reuseIdle = false,
  poolOnly = false,
  direction = "right",
  lines = 400,
  exec,
  env = process.env,
  tempDir,
  pollIntervalMs,
  journal,
  project,
  mode,
} = {}) {
  if (!prompt || typeof prompt !== "string" || prompt.trim().length === 0) {
    return { ok: false, status: "invalid_prompt", error: "prompt must be a non-empty string." };
  }

  const constitutionDoc = await readConstitutionDoc(cwd);
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));
  const constitution = buildConstitutionContext(constitutionDoc, claudeDoc);
  const skillsCatalog = await discoverSkills({ cwd }).catch(() => ({ all: [] }));
  const grillingSkills = selectRelevantSkills(skillsCatalog, { defaults: ["grilling"] });
  const skillHint = formatSkillInstructions(grillingSkills);

  const coordinator = createHerdrCoordinator({ exec, env, tempDir, pollIntervalMs });
  const suffix = Math.random().toString(36).slice(2, 6);
  let pane = null;

  try {
    pane = await coordinator.acquireClaudePane({
      name: `sf-griller-${suffix}`,
      cwd,
      workspaceId,
      reuseIdle,
      poolOnly,
      waitForIdleMs: poolOnly ? timeoutMs : 0,
      direction,
    });
    await safeEmit(journal, {
      project,
      mode,
      stage: "grilling",
      state: "running",
      agent: {
        paneId: pane.paneId,
        harness: pane.agent ?? null,
        model: null,
        reused: Boolean(pane.reused),
      },
      detail: "Griller pane assigned; asking the frontier questions",
    });

    const initialPrompt = buildGrillerInitPrompt({
      prompt: prompt.trim(),
      cwd,
      constitution,
      skillHint,
    });
    await coordinator.sendPrompt(pane.paneId, initialPrompt, { wait: true, timeoutMs });
    const wait = await coordinator.waitForCompletion(pane.paneId, { timeoutMs });
    if (!wait.ok) {
      await safeEmit(journal, {
        project,
        mode,
        stage: "grilling",
        state: wait.reason === "blocked" || wait.reason === "timeout" ? "waiting_human" : "failed",
        agent: { paneId: pane.paneId, harness: pane.agent ?? null, model: null },
        detail: `Griller pane ${pane.paneId} stopped with ${wait.reason}`,
      });
      if (!pane.reused) {
        await coordinator.closePane(pane.paneId).catch(() => {});
      }
      return {
        ok: false,
        status: wait.reason,
        paneId: pane.paneId,
        error: `Griller pane ${pane.paneId} stopped with ${wait.reason}`,
        output: wait.output,
      };
    }

    const read = await coordinator.readOutput(pane.paneId, {
      lines,
      fallbackIfMissing: /\S/,
    });
    const text = read.text.trim();
    const status = text.includes(FRONTIER_EMPTY_MARKER) ? "confirmation" : "questioning";
    await safeEmit(journal, {
      project,
      mode,
      stage: "grilling",
      state: "waiting_human",
      agent: {
        paneId: pane.paneId,
        harness: pane.agent ?? null,
        model: null,
        reused: Boolean(pane.reused),
      },
      detail:
        status === "confirmation"
          ? "Griller asks for confirmation of the synthesis"
          : "Griller questions are waiting for human answers",
    });
    return {
      ok: true,
      status,
      paneId: pane.paneId,
      agent: pane.agent,
      reused: pane.reused,
      questions: text,
      transcript: text,
      answerCommand: `factory-cli herdr-prompt --pane ${pane.paneId} --prompt "<answers>" --wait --timeout ${timeoutMs}`,
      readCommand: `factory-cli herdr-read --pane ${pane.paneId} --lines ${lines}`,
      cleanupCommand: `factory-cli herdr-cleanup --pane ${pane.paneId}`,
    };
  } catch (err) {
    await safeEmit(journal, {
      project,
      mode,
      stage: "grilling",
      state: "failed",
      agent: pane ? { paneId: pane.paneId, harness: pane.agent ?? null, model: null } : null,
      detail: err.message,
    });
    if (pane && !pane.reused) {
      await coordinator.closePane(pane.paneId).catch(() => {});
    }
    return {
      ok: false,
      status: "grilling_failed",
      ...(pane ? { paneId: pane.paneId } : {}),
      error: err.message,
    };
  }
}
