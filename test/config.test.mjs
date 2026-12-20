import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { validateFactoryConfig } from "../src/config.mjs";

const validConfig = {
  jira: {
    projectKey: "SF",
    issueTypes: {
      parent: "Story",
      subTask: "Sub-task",
    },
    statuses: {
      todo: "To Do",
      inProgress: "In Progress",
      inReview: "In Review",
      done: "Done",
      blocked: "Blocked",
    },
  },
  git: {
    defaultBranch: "main",
    branchPattern: "feat/<slug>",
  },
  checks: {
    test: "npm test",
    lint: "npm run lint",
  },
  maxConcurrency: 3,
  maxReworkPasses: 2,
};

describe(".claude/factory.json config schema validation", () => {
  it("accepts a complete valid config and preserves all required fields", () => {
    const result = validateFactoryConfig(validConfig);
    assert.equal(result.valid, true);
    assert.deepEqual(result.errors, []);
    assert.equal(result.config.jira.projectKey, "SF");
    assert.equal(result.config.maxConcurrency, 3);
    assert.equal(result.config.maxReworkPasses, 2);
  });

  it("reports clear field-level errors for missing or invalid fields", () => {
    const broken = {
      jira: {
        projectKey: "",
        issueTypes: { parent: "Story" },
        statuses: { todo: "To Do", inProgress: "In Progress", done: "Done" },
      },
      git: {},
      checks: { test: "npm test", lint: "" },
      maxConcurrency: 0,
      maxReworkPasses: -1,
    };

    const result = validateFactoryConfig(broken);
    assert.equal(result.valid, false);

    const fields = result.errors.map((e) => e.field);
    assert.deepEqual(fields, [
      "jira.projectKey",
      "jira.issueTypes.subTask",
      "jira.statuses.inReview",
      "jira.statuses.blocked",
      "git.defaultBranch",
      "checks.lint",
      "maxConcurrency",
      "maxReworkPasses",
    ]);
  });

  it("defaults maxConcurrency to 3, maxReworkPasses to 2, and branchPattern to feat/<slug>", () => {
    const minimal = {
      jira: validConfig.jira,
      git: { defaultBranch: "main" },
      checks: validConfig.checks,
    };
    const result = validateFactoryConfig(minimal);
    assert.equal(result.valid, true);
    assert.equal(result.config.maxConcurrency, 3);
    assert.equal(result.config.maxReworkPasses, 2);
    assert.equal(result.config.git.branchPattern, "feat/<slug>");
  });
});
