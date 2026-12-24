import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXPECTED_SUBSKILLS = [
  "grilling",
  "to-spec",
  "to-tickets",
  "tdd",
  "code-review",
  "architecture",
  "security",
];

describe("plugin manifest & package contract", () => {
  it("provides a valid .claude-plugin/plugin.json with zero external dependencies and registers all factory skills", () => {
    const manifestPath = path.join(rootDir, ".claude-plugin", "plugin.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

    assert.equal(manifest.name, "software-factory");
    assert.equal(typeof manifest.version, "string");
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.equal(typeof manifest.description, "string");
    assert.ok(manifest.description.length > 0);
    assert.ok(Array.isArray(manifest.skills));
    assert.ok(manifest.skills.includes("./skills/factory"));
    assert.ok(manifest.skills.includes("./skills/herdr"));
    const herdrSkillMd = path.join(rootDir, "skills", "herdr", "SKILL.md");
    assert.equal(existsSync(herdrSkillMd), true, "expected skills/herdr/SKILL.md to exist");
    assert.match(readFileSync(herdrSkillMd, "utf8"), /^---\r?\n[\s\S]*name:\s*herdr[\s\S]*---/);
    for (const sub of EXPECTED_SUBSKILLS) {
      assert.ok(manifest.skills.includes(`./skills/${sub}`), `expected ./skills/${sub} in plugin.json`);
      const skillMd = path.join(rootDir, "skills", sub, "SKILL.md");
      assert.equal(existsSync(skillMd), true, `expected skills/${sub}/SKILL.md to exist`);
      const text = readFileSync(skillMd, "utf8");
      assert.match(text, new RegExp(`^---\\r?\\n[\\s\\S]*name:\\s*${sub}[\\s\\S]*---`));
      assert.match(text, /os\.tmpdir|Zero.*Repo|target repository|\.scratch|HTML|CLAUDE-SECURITY-/i);
    }

    const readmePath = path.join(rootDir, "README.md");
    assert.equal(existsSync(readmePath), true, "expected root README.md for plugin validation");
    const readmeText = readFileSync(readmePath, "utf8");
    const wordCount = readmeText.trim().split(/\s+/).filter(Boolean).length;
    assert.ok(wordCount >= 40, `expected README.md >= 40 words, got ${wordCount}`);

    const pkgPath = path.join(rootDir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    assert.equal(pkg.type, "module");
    assert.equal(pkg.bin, undefined);
    assert.equal(pkg.scripts?.live, "node ./src/live.mjs");
    assert.equal(pkg.scripts?.test, "node --test");
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(existsSync(path.join(rootDir, "bin", "factory-cli.mjs")), false);
  });

  it("defines /factory orchestrator skill with --auto, --resume, approval gate, native Herdr/GitHub/OpenProject coordination, and Zero-Repo-MD guardrails", () => {
    const skillPath = path.join(rootDir, "skills", "factory", "SKILL.md");
    const skill = readFileSync(skillPath, "utf8");

    assert.match(skill, /^---\r?\n[\s\S]*name:\s*factory[\s\S]*---/);
    assert.match(skill, /--auto/);
    assert.match(skill, /--resume\s+#<spec-issue>/);
    assert.match(skill, /Approve spec & tickets to start implementation\?/);
    assert.match(skill, /skills\/herdr\/SKILL\.md/);
    assert.match(skill, /herdr agent (?:prompt|read|list)/);
    assert.doesNotMatch(skill, /factory-cli/);
    assert.match(skill, /gh issue create/);
    assert.match(skill, /gh api repos\/\{owner\}\/\{repo\}\/issues\/<parent>\/sub_issues/);
    assert.match(skill, /\/api\/v3\/projects\/<id>\/work_packages/);
    assert.match(skill, /\.specify\//);
    assert.match(skill, /jobs\//);
    assert.match(skill, /GLOSSARY\.md/);
    assert.match(skill, /docs\/adr\//);
    assert.match(skill, /os\.tmpdir|OS temp|tmpdir/i);
    assert.match(skill, /Code Review/i);
    assert.match(skill, /Architecture/i);
    assert.match(skill, /Security Audit/i);
    assert.match(skill, /CLAUDE-SECURITY-/);
    assert.match(skill, /HTML/i);
    assert.match(skill, /Fix Report/i);
    assert.match(skill, /Finalize/i);
  });
});
