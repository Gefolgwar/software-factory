#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { validateFactoryConfig } from "../src/config.mjs";
import { createGitHubClient } from "../src/github.mjs";
import { createJiraClient } from "../src/jira.mjs";
import { runPreflight } from "../src/preflight.mjs";

function writeJson(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  process.exitCode = exitCode;
}

async function loadValidatedConfig(cwd) {
  const configPath = path.join(cwd, ".claude", "factory.json");
  const raw = JSON.parse(await readFile(configPath, "utf8"));
  const validation = validateFactoryConfig(raw);
  if (!validation.valid) {
    const details = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid .claude/factory.json: ${details}`);
  }
  return validation.config;
}

function splitCsv(value) {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function handleJira(rest) {
  const [action, ...flagArgs] = rest;
  const { values } = parseArgs({
    args: flagArgs,
    options: {
      cwd: { type: "string" },
      key: { type: "string" },
      "parent-key": { type: "string" },
      summary: { type: "string" },
      description: { type: "string" },
      status: { type: "string" },
      body: { type: "string" },
      "time-spent": { type: "string" },
      url: { type: "string" },
      title: { type: "string" },
      labels: { type: "string" },
    },
    strict: true,
  });

  const supported = new Set([
    "create-parent",
    "create-subtask",
    "transition",
    "comment",
    "worklog",
    "link-github",
    "get",
  ]);
  if (!supported.has(action)) {
    throw new Error(`Unknown jira action: ${action || "(missing)"}`);
  }

  const cwd = values.cwd || process.cwd();
  const config = await loadValidatedConfig(cwd);
  const jira = createJiraClient({ config });

  if (action === "create-parent") {
    return jira.createParentIssue({
      summary: values.summary,
      description: values.description || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "create-subtask") {
    return jira.createSubTask({
      parentKey: values["parent-key"],
      summary: values.summary,
      description: values.description || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "transition") {
    return jira.transitionIssue(values.key, values.status);
  }
  if (action === "comment") {
    return jira.addComment(values.key, values.body ?? "");
  }
  if (action === "worklog") {
    return jira.addWorklog(values.key, {
      timeSpent: values["time-spent"] || "1m",
      comment: values.body || "",
    });
  }
  if (action === "link-github") {
    return jira.linkGitHubUrl(values.key, { url: values.url, title: values.title });
  }
  return jira.getIssue(values.key);
}

async function handleGitHub(rest) {
  const [action, ...flagArgs] = rest;
  const { values } = parseArgs({
    args: flagArgs,
    options: {
      cwd: { type: "string" },
      repo: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      labels: { type: "string" },
      parent: { type: "string" },
      issue: { type: "string" },
      "blocked-by": { type: "string" },
      "exclude-labels": { type: "string" },
      comment: { type: "string" },
    },
    strict: true,
  });

  const supported = new Set([
    "create-issue",
    "create-subissue",
    "add-blocker",
    "frontier",
    "tree",
    "add-labels",
    "comment",
    "close",
  ]);
  if (!supported.has(action)) {
    throw new Error(`Unknown github action: ${action || "(missing)"}`);
  }

  const gh = createGitHubClient({
    cwd: values.cwd || process.cwd(),
    ...(values.repo ? { repo: values.repo } : {}),
  });

  if (action === "create-issue") {
    return gh.createIssue({
      title: values.title,
      body: values.body || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "create-subissue") {
    return gh.createSubIssue({
      parentNumber: Number(values.parent),
      title: values.title,
      body: values.body || "",
      labels: splitCsv(values.labels),
    });
  }
  if (action === "add-blocker") {
    return gh.addBlockedBy(Number(values.issue), Number(values["blocked-by"]));
  }
  if (action === "frontier") {
    const frontier = await gh.getFrontier(Number(values.parent), {
      excludeLabels: splitCsv(values["exclude-labels"]),
    });
    return { parentNumber: Number(values.parent), frontier };
  }
  if (action === "tree") {
    return gh.getSpecTree(Number(values.parent));
  }
  if (action === "add-labels") {
    return gh.addLabels(Number(values.issue), splitCsv(values.labels));
  }
  if (action === "comment") {
    return gh.addComment(Number(values.issue), values.body ?? "");
  }
  return gh.closeIssue(Number(values.issue), { comment: values.comment });
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);

  if (command === "preflight") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
      },
      strict: true,
    });

    const result = await runPreflight({
      cwd: values.cwd || process.cwd(),
    });
    writeJson(result, result.ok ? 0 : 1);
    return;
  }

  if (command === "jira") {
    const data = await handleJira(rest);
    writeJson({ ok: true, data }, 0);
    return;
  }

  if (command === "github") {
    const data = await handleGitHub(rest);
    writeJson({ ok: true, data }, 0);
    return;
  }

  writeJson(
    {
      ok: false,
      error: command
        ? `Unknown command: ${command}`
        : "Missing command. Expected: preflight | jira | github",
    },
    1
  );
}

main().catch((err) => {
  writeJson({ ok: false, error: err?.message ?? String(err) }, 1);
});
