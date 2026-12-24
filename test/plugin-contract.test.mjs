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
  "docs",
  "pr",
];

const REMOVED_CLI_PATTERN =
  /factory-cli\s+(?:preflight|classify|spec-check|publish-plan|resume-state|github|worktree-[a-z-]*|finalize|skills-list)\b/;

function readSkill(relPath) {
  return readFileSync(path.join(rootDir, "skills", relPath, "SKILL.md"), "utf8");
}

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
    assert.deepEqual(pkg.bin, { "factory-cli": "./bin/factory-cli.mjs" });
    assert.equal(pkg.scripts?.test, "node --test");
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
  });

  it("defines /factory orchestrator skill with --auto, --resume, approval gate, native Herdr coordination, and Zero-Repo-MD guardrails", () => {
    const skillPath = path.join(rootDir, "skills", "factory", "SKILL.md");
    const skill = readFileSync(skillPath, "utf8");

    assert.match(skill, /^---\r?\n[\s\S]*name:\s*factory[\s\S]*---/);
    assert.match(skill, /--auto/);
    assert.match(skill, /--resume\s+#<spec-issue>/);
    assert.match(skill, /Approve spec & tickets to start implementation\?/);
    assert.match(skill, /skills\/herdr\/SKILL\.md/);
    assert.match(skill, /herdr agent (?:prompt|read|list)/);
    assert.match(skill, /factory-cli/);
    assert.match(skill, /worktree-merge.*--verify/);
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
    assert.match(skill, /finalize/);
  });

  it("registers the docs skill for stage:docs with diff-scoped updates and Zero Factory Markdown guardrails", () => {
    const manifest = JSON.parse(
      readFileSync(path.join(rootDir, ".claude-plugin", "plugin.json"), "utf8")
    );
    assert.ok(manifest.skills.includes("./skills/docs"), "expected ./skills/docs in plugin.json");

    const docs = readSkill("docs");
    assert.match(docs, /^---\r?\n[\s\S]*name:\s*docs[\s\S]*---/);
    assert.match(docs, /Zero Factory Markdown/i);
    assert.match(docs, /target repository/i);
    assert.match(docs, /\.specify\//);
    assert.match(docs, /\.scratch\//);
    assert.match(docs, /GLOSSARY\.md/);
    assert.match(docs, /docs\/adr\//);
    assert.match(docs, /CLAUDE-SECURITY-/);
    assert.match(docs, /HTML/);
    assert.match(docs, /public behavior/i);
    assert.match(docs, /CLI|configuration|API/);
    assert.match(docs, /only when warranted|not warranted|no doc(?:umentation)? changes/i);
    assert.match(docs, /git diff/);
    assert.match(docs, /gh issue view/);
    assert.doesNotMatch(docs, REMOVED_CLI_PATTERN);
  });

  it("defines OpenSpec-style specs in to-spec with no removed factory-cli commands", () => {
    const spec = readSkill("to-spec");
    assert.match(spec, /Proposal/);
    assert.match(spec, /Delta Requirements/);
    assert.match(spec, /ADDED/);
    assert.match(spec, /MODIFIED/);
    assert.match(spec, /REMOVED/);
    assert.match(spec, /WHEN[\s\S]*THEN/);
    assert.match(spec, /Design/);
    assert.match(spec, /Testing Decisions/);
    assert.match(spec, /docs\/constitution\.md/);
    assert.match(spec, /English/);
    assert.doesNotMatch(spec, REMOVED_CLI_PATTERN);
    assert.doesNotMatch(spec, /factory-cli/);
  });

  it("updates to-tickets, tdd, and pr to use native gh, git, factory-cli op, and graphify . update", () => {
    const tickets = readSkill("to-tickets");
    assert.match(tickets, /\bgh\b/);
    assert.match(tickets, /sub_issues|sub-issue/i);
    assert.match(tickets, /blocked_by/);
    assert.match(tickets, /factory-cli op/);
    assert.doesNotMatch(tickets, REMOVED_CLI_PATTERN);

    const tdd = readSkill("tdd");
    assert.match(tdd, /git worktree/);
    assert.match(tdd, /git merge/);
    assert.match(tdd, /worktree remove|worktree prune/);
    assert.match(tdd, /\bgh\b/);
    assert.match(tdd, /factory-cli op/);
    assert.doesNotMatch(tdd, REMOVED_CLI_PATTERN);

    const pr = readSkill("pr");
    assert.match(pr, /git push/);
    assert.match(pr, /\bgh (?:pr create|issue|api)\b/);
    assert.match(pr, /factory-cli op/);
    assert.match(pr, /graphify \. update/);
    assert.doesNotMatch(pr, REMOVED_CLI_PATTERN);
  });
});
