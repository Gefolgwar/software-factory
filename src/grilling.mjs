import path from "node:path";
import { createHerdrCoordinator } from "./herdr.mjs";
import { readConstitutionDoc, readOptionalText } from "./shared.mjs";
import { discoverSkills, formatSkillInstructions, selectRelevantSkills } from "./skills.mjs";

const USER_ACTION_MARKER = "[USER ACTION NEEDED]";
const FRONTIER_EMPTY_MARKER = "FRONTIER_EMPTY";

export function extractUserActionItems(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const items = [];
  let current = null;

  for (const line of lines) {
    const idx = line.indexOf(USER_ACTION_MARKER);
    if (idx !== -1) {
      if (current) items.push(current.trim());
      current = line.slice(idx + USER_ACTION_MARKER.length).trim();
    } else if (current !== null) {
      if (line.trim() === "---" || line.trim() === "") {
        items.push(current.trim());
        current = null;
      } else {
        current += "\n" + line;
      }
    }
  }
  if (current) items.push(current.trim());
  return items.filter(Boolean);
}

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

function buildGrillerInitPrompt(prompt, constitution) {
  return [
    "You are the **Griller** agent in an autonomous two-agent grilling session.",
    "Work the design tree in rounds against the user request and project constitution.",
    "Do not edit files. Ask only the current frontier questions.",
    `When the decision tree frontier is completely empty and shared understanding is reached, output ${FRONTIER_EMPTY_MARKER} followed by a concise synthesis summary.`,
    "",
    "## User Prompt",
    prompt,
    "",
    constitution,
  ]
    .filter(Boolean)
    .join("\n");
}

function buildExpertInitPrompt(constitution, questions) {
  return [
    "You are the **Codebase Expert** agent paired with the Griller.",
    "Inspect the repository code, tests, docs/constitution.md, and CLAUDE.md to answer technical questions directly.",
    `Only emit \`${USER_ACTION_MARKER} <question and recommended default>\` for irreducible product, UX, or business decisions that cannot be verified from the codebase or docs.`,
    "Do not edit files.",
    "",
    constitution,
    "",
    "## Griller Frontier Questions",
    questions,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function runGrillingLoop({
  prompt,
  cwd = process.cwd(),
  maxRounds = 6,
  timeoutMs = 120_000,
  workspaceId,
  reuseIdle = false,
  poolOnly = false,
  initialAnswers,
  onUserActionNeeded,
  exec,
  env = process.env,
  tempDir,
  pollIntervalMs,
} = {}) {
  if (!prompt || typeof prompt !== "string" || prompt.trim().length === 0) {
    return { ok: false, error: "prompt must be a non-empty string." };
  }

  const constitutionDoc = await readConstitutionDoc(cwd);
  const claudeDoc = await readOptionalText(path.join(cwd, "CLAUDE.md"));
  const constitution = buildConstitutionContext(constitutionDoc, claudeDoc);
  const resolvedWorkspaceId = workspaceId || (poolOnly || reuseIdle ? env.HERDR_WORKSPACE_ID : undefined);
  const skillsCatalog = await discoverSkills({ cwd }).catch(() => ({ all: [] }));
  const grillingSkills = selectRelevantSkills(skillsCatalog, { defaults: ["grilling"] });
  const skillHint = formatSkillInstructions(grillingSkills);

  const coordinator = createHerdrCoordinator({ exec, env, tempDir, pollIntervalMs });
  const suffix = Math.random().toString(36).slice(2, 6);
  const grillerName = `sf-griller-${suffix}`;
  const expertName = `sf-expert-${suffix}`;

  try {
    const griller = await coordinator.acquireClaudePane({
      name: grillerName,
      cwd,
      workspaceId: resolvedWorkspaceId,
      reuseIdle,
      poolOnly,
      waitForIdleMs: poolOnly ? timeoutMs : 0,
      direction: "right",
    });
    const expert = await coordinator.acquireClaudePane({
      name: expertName,
      cwd,
      workspaceId: resolvedWorkspaceId,
      reuseIdle,
      poolOnly,
      waitForIdleMs: poolOnly ? timeoutMs : 0,
      excludePaneIds: [griller.paneId],
      direction: "down",
    });

    let grillerPrompt = buildGrillerInitPrompt(
      prompt.trim(),
      [constitution, skillHint].filter(Boolean).join("\n\n")
    );
    let expertInitialized = false;
    let rounds = 0;
    let pendingAnswers = initialAnswers ? String(initialAnswers).trim() : "";

    for (let round = 1; round <= maxRounds; round += 1) {
      await coordinator.sendPrompt(griller.paneId, grillerPrompt, { wait: true, timeoutMs });
      const grillerWait = await coordinator.waitForCompletion(griller.paneId, { timeoutMs });
      if (!grillerWait.ok) {
        return {
          ok: false,
          status: grillerWait.reason,
          rounds,
          error: `Griller pane ${griller.paneId} stopped with ${grillerWait.reason}`,
          output: grillerWait.output,
        };
      }

      const grillerRead = await coordinator.readOutput(griller.paneId, {
        lines: 160,
        fallbackIfMissing: /\S/,
      });
      const grillerText = grillerRead.text.trim();

      if (grillerText.includes(FRONTIER_EMPTY_MARKER)) {
        return {
          ok: true,
          status: "completed",
          rounds,
          summary: grillerText,
        };
      }

      rounds = round;
      const expertPrompt = expertInitialized
        ? `Answer the next Griller frontier using the codebase/docs, emitting ${USER_ACTION_MARKER} only for irreducible human decisions:\n\n${grillerText}`
        : buildExpertInitPrompt(constitution, grillerText);
      expertInitialized = true;

      await coordinator.sendPrompt(expert.paneId, expertPrompt, { wait: true, timeoutMs });
      const expertWait = await coordinator.waitForCompletion(expert.paneId, { timeoutMs });
      if (!expertWait.ok) {
        return {
          ok: false,
          status: expertWait.reason,
          rounds,
          error: `Codebase Expert pane ${expert.paneId} stopped with ${expertWait.reason}`,
          output: expertWait.output,
        };
      }

      const expertRead = await coordinator.readOutput(expert.paneId, {
        lines: 160,
        fallbackIfMissing: /\S/,
      });
      const expertText = expertRead.text.trim();
      const userActionNeeded = extractUserActionItems(expertText);

      let humanReply = "";
      if (userActionNeeded.length > 0) {
        if (pendingAnswers) {
          humanReply = pendingAnswers;
          pendingAnswers = "";
        } else if (typeof onUserActionNeeded === "function") {
          humanReply = await onUserActionNeeded(userActionNeeded, { round, expertText });
        } else {
          return {
            ok: true,
            status: "needs_user_input",
            rounds,
            userActionNeeded,
            expertResponse: expertText,
          };
        }
      }

      grillerPrompt = [
        "## Codebase Expert Answers",
        expertText,
        humanReply ? `\n## Human Decisions\n${humanReply}` : "",
        `\nRecompute the frontier. Ask remaining frontier questions or emit ${FRONTIER_EMPTY_MARKER} with a synthesis summary.`,
      ]
        .filter(Boolean)
        .join("\n");
    }

    return {
      ok: false,
      status: "max_rounds_exceeded",
      rounds,
      error: `Grilling loop did not settle within ${maxRounds} rounds.`,
    };
  } finally {
    await coordinator.cleanup();
  }
}
