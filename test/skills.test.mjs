import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  discoverSkills,
  formatSkillCatalog,
  formatSkillInstructions,
  parseSkillFrontmatter,
  selectRelevantSkills,
} from "../src/skills.mjs";

describe("centralized skill store", () => {
  it("parses SKILL.md frontmatter and discovers global + project-specific skills with project override", async () => {
    const pkgRoot = mkdtempSync(path.join(tmpdir(), "sf-skills-pkg-"));
    const repoDir = mkdtempSync(path.join(tmpdir(), "sf-skills-repo-"));

    try {
      mkdirSync(path.join(pkgRoot, "skills", "tdd"), { recursive: true });
      writeFileSync(
        path.join(pkgRoot, "skills", "tdd", "SKILL.md"),
        "---\nname: tdd\ndescription: Global TDD workflow\n---\n# TDD\n",
        "utf8"
      );

      mkdirSync(path.join(pkgRoot, "skills", "ui-kit"), { recursive: true });
      writeFileSync(
        path.join(pkgRoot, "skills", "ui-kit", "SKILL.md"),
        "---\nname: ui-kit\ndescription: Generic UI skill\n---\n# Generic UI\n",
        "utf8"
      );

      mkdirSync(path.join(pkgRoot, "project-skills", "my-app", "ui-kit"), { recursive: true });
      writeFileSync(
        path.join(pkgRoot, "project-skills", "my-app", "ui-kit", "SKILL.md"),
        "---\nname: ui-kit\ndescription: Custom Tailwind UI kit for my-app dashboard components\n---\n# Custom UI\n",
        "utf8"
      );

      mkdirSync(path.join(repoDir, ".agents", "skills", "db-migrate"), { recursive: true });
      writeFileSync(
        path.join(repoDir, ".agents", "skills", "db-migrate", "SKILL.md"),
        "---\nname: db-migrate\ndescription: PostgreSQL schema migrations\n---\n# DB\n",
        "utf8"
      );

      const front = parseSkillFrontmatter("---\nname: demo\ndescription: \"Hello world\"\n---\nBody");
      assert.equal(front.name, "demo");
      assert.equal(front.description, "Hello world");

      const catalog = await discoverSkills({
        packageRoot: pkgRoot,
        projectName: "my-app",
        cwd: repoDir,
      });

      assert.equal(catalog.all.length, 3);
      const uiSkill = catalog.all.find((s) => s.name === "ui-kit");
      assert.equal(uiSkill.scope, "project");
      assert.match(uiSkill.description, /Custom Tailwind UI kit/);

      const selected = selectRelevantSkills(catalog, {
        text: "Build dashboard components for user settings",
        defaults: ["tdd"],
      });
      assert.deepEqual(
        selected.map((s) => s.name).sort(),
        ["tdd", "ui-kit"]
      );

      const catalogText = formatSkillCatalog(catalog);
      assert.match(catalogText, /tdd \[global\]/);
      assert.match(catalogText, /ui-kit \[project\]/);

      const promptSection = formatSkillInstructions(selected);
      assert.match(promptSection, /Assigned Skills/);
      assert.match(promptSection, /SKILL\.md/);
    } finally {
      rmSync(pkgRoot, { recursive: true, force: true });
      rmSync(repoDir, { recursive: true, force: true });
    }
  });
});
