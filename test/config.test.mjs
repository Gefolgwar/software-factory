import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateFactoryConfig } from "../src/config.mjs";
import { loadConfig } from "../src/shared.mjs";

const validConfig = {
  openproject: {
    project: "software-factory",
    types: {
      parent: "Feature",
      subTask: "Task",
    },
    statuses: {
      todo: "New",
      inProgress: "In progress",
      inReview: "In testing",
      done: "Closed",
      blocked: "On hold",
    },
    timeEntryActivity: "Development",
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

describe("factory.json config schema validation & loading", () => {
  it("accepts a complete valid config and preserves all required fields", () => {
    const result = validateFactoryConfig(validConfig);
    assert.equal(result.valid, true);
    assert.deepEqual(result.errors, []);
    assert.equal(result.config.openproject.project, "software-factory");
    assert.equal(result.config.openproject.timeEntryActivity, "Development");
    assert.equal(result.config.maxConcurrency, 3);
    assert.equal(result.config.maxReworkPasses, 2);
  });

  it("accepts numeric project/type/status IDs in openproject config", () => {
    const numericConfig = {
      ...validConfig,
      openproject: {
        project: 7,
        types: { parent: 4, subTask: 1 },
        statuses: { todo: 1, inProgress: 7, inReview: 9, done: 12, blocked: 13 },
      },
    };
    const result = validateFactoryConfig(numericConfig);
    assert.equal(result.valid, true);
    assert.equal(result.config.openproject.project, "7");
    assert.equal(result.config.openproject.types.parent, "4");
    assert.equal(result.config.openproject.statuses.done, "12");
  });

  it("reports clear field-level errors for missing or invalid fields", () => {
    const broken = {
      openproject: {
        project: "",
        types: { parent: "Feature" },
        statuses: { todo: "New", inProgress: "In progress", done: "Closed" },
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
      "openproject.project",
      "openproject.types.subTask",
      "openproject.statuses.inReview",
      "openproject.statuses.blocked",
      "git.defaultBranch",
      "checks.lint",
      "maxConcurrency",
      "maxReworkPasses",
    ]);
  });

  it("defaults maxConcurrency to 3, maxReworkPasses to 2, and branchPattern to feat/<slug>", () => {
    const minimal = {
      openproject: {
        project: validConfig.openproject.project,
        types: validConfig.openproject.types,
        statuses: validConfig.openproject.statuses,
      },
      git: { defaultBranch: "main" },
      checks: validConfig.checks,
    };
    const result = validateFactoryConfig(minimal);
    assert.equal(result.valid, true);
    assert.equal(result.config.maxConcurrency, 3);
    assert.equal(result.config.maxReworkPasses, 2);
    assert.equal(result.config.git.branchPattern, "feat/<slug>");
  });

  it("supports optional herdr.poolOnly and skills array", () => {
    const res = validateFactoryConfig({
      openproject: validConfig.openproject,
      git: { defaultBranch: "main" },
      checks: validConfig.checks,
      herdr: { poolOnly: true },
      skills: ["ui-kit", "db-migrate"],
    });
    assert.equal(res.valid, true);
    assert.deepEqual(res.config.herdr, { poolOnly: true });
    assert.deepEqual(res.config.skills, ["ui-kit", "db-migrate"]);
    assert.equal(res.config.worktree, true);
  });

  it("supports worktree: false defaulting maxConcurrency to 1 and rejecting maxConcurrency > 1", () => {
    const okRes = validateFactoryConfig({
      openproject: validConfig.openproject,
      git: { defaultBranch: "main" },
      checks: validConfig.checks,
      worktree: false,
    });
    assert.equal(okRes.valid, true);
    assert.equal(okRes.config.worktree, false);
    assert.equal(okRes.config.maxConcurrency, 1);

    const badRes = validateFactoryConfig({
      openproject: validConfig.openproject,
      git: { defaultBranch: "main" },
      checks: validConfig.checks,
      worktree: false,
      maxConcurrency: 2,
    });
    assert.equal(badRes.valid, false);
    assert.ok(badRes.errors.some((e) => e.field === "maxConcurrency"));
  });

  it("supports optional openproject.statuses.archived", () => {
    const res = validateFactoryConfig({
      ...validConfig,
      openproject: {
        ...validConfig.openproject,
        statuses: { ...validConfig.openproject.statuses, archived: "archived" },
      },
    });
    assert.equal(res.valid, true);
    assert.equal(res.config.openproject.statuses.archived, "archived");
  });

  it("loads root factory.json preferentially and falls back to legacy .claude/factory.json", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "sf-cfg-"));
    try {
      await mkdir(path.join(dir, ".claude"), { recursive: true });
      await writeFile(
        path.join(dir, ".claude", "factory.json"),
        JSON.stringify({ ...validConfig, openproject: { ...validConfig.openproject, project: "legacy" } }),
        "utf8"
      );

      const fallbackLoaded = await loadConfig(dir);
      assert.equal(fallbackLoaded.openproject.project, "legacy");

      await writeFile(
        path.join(dir, "factory.json"),
        JSON.stringify({ ...validConfig, openproject: { ...validConfig.openproject, project: "root-cfg" } }),
        "utf8"
      );

      const rootLoaded = await loadConfig(dir);
      assert.equal(rootLoaded.openproject.project, "root-cfg");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
