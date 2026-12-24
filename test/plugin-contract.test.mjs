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

  it("defines /factory as a sequential GitHub-first 9-stage orchestrator with all entry modes, conflict rules, neighboring-pane Griller, and native CLIs", () => {
    const skillPath = path.join(rootDir, "skills", "factory", "SKILL.md");
    const skill = readFileSync(skillPath, "utf8");

    assert.match(skill, /^---\r?\n[\s\S]*name:\s*factory[\s\S]*---/);
    assert.match(skill, /Matt Pocock/i);
    assert.match(skill, /GitHub Issues are the single source of truth/i);

    // Entry modes
    assert.match(skill, /\/factory \[task\]/);
    assert.match(skill, /\/factory #N \[notes\]/);
    assert.match(skill, /\/factory OP#N \[notes\]/);
    assert.match(skill, /\/factory --resume \[target\]/);
    assert.match(skill, /--auto/);
    assert.match(skill, /--resume #\d+/);
    assert.match(skill, /--resume OP#\d+/);
    assert.match(skill, /stage:done/);

    // 9-stage sequential chain
    const stages = [
      "explore",
      "grilling",
      "spec",
      "decompose",
      "implement",
      "verify",
      "review",
      "docs",
      "finalize",
      "done",
    ];
    for (const stage of stages) {
      assert.match(skill, new RegExp(`stage:${stage}`), `missing stage:${stage}`);
    }
    const orderedStages = stages.map((stage) => `stage:${stage}`);
    let cursor = -1;
    for (const marker of orderedStages) {
      const next = skill.indexOf(marker, cursor + 1);
      assert.ok(next > cursor, `stage headers must appear in order at ${marker}`);
      cursor = next;
    }
    assert.match(skill, /Trigger:/);
    assert.match(skill, /Inputs:/);
    assert.match(skill, /Outputs:/);
    assert.match(skill, /Handoff:/);
    assert.match(skill, /Human re-entry:/);
    assert.match(skill, /Duplicate-run guard:/);

    // GitHub issue state, metadata, and stage comments
    assert.match(skill, /gh label create/);
    assert.match(skill, /--force/);
    assert.match(skill, /Mode:\s*`?feat`?\s*\|\s*`?fix`?|Mode: feat|Mode: `feat`/);
    assert.match(skill, /OpenProject: OP#/);
    assert.match(skill, /Branch: feat\/<slug>|Branch: `feat\/<slug>`/);
    assert.match(skill, /Owner\/Pane: <(?:herdr-)?pane-id>|Owner\/Pane: `?<herdr-pane-id>`?/);
    assert.match(skill, /Rework passes: 0\/2/);
    assert.match(skill, /stage:<name>|stage:<stage>/);
    assert.match(skill, /concise English comment/i);
    assert.match(skill, /attempt to remove exactly one|Exactly one `?stage:\*`? label/i);
    assert.doesNotMatch(skill, /\.jsonl|~\/\.software-factory\/runs|\bjournal\b|resume-state/i);

    // Conflict and deduplication policy
    assert.match(skill, /herdr api snapshot/);
    assert.match(skill, /Owner\/Pane/);
    assert.match(skill, /assignee/i);
    assert.match(skill, /alive/i);
    assert.match(skill, /working/i);
    assert.match(skill, /idle|stopped/i);
    assert.match(skill, /take over, wait, or cancel/i);
    assert.match(skill, /Resuming from stage:/);
    assert.match(skill, /auto-claim|automatically claim/i);
    assert.match(skill, /duplicate/i);
    assert.match(skill, /factory-cli op list/);
    assert.match(skill, /gh issue list/);

    // Approval gate, Griller pane, quality loop, docs, finalize
    assert.match(skill, /Approve spec & tickets to start implementation\?/);
    assert.match(skill, /skills\/herdr\/SKILL\.md/);
    assert.match(skill, /herdr agent (?:prompt|read|list|wait)/);
    assert.match(skill, /Griller/);
    assert.match(skill, /neighboring Herdr pane/i);
    assert.match(skill, /skills\/grilling\/SKILL\.md/);
    assert.match(skill, /skills\/to-spec\/SKILL\.md/);
    assert.match(skill, /skills\/to-tickets\/SKILL\.md/);
    assert.match(skill, /skills\/tdd\/SKILL\.md/);
    assert.match(skill, /skills\/code-review\/SKILL\.md/);
    assert.match(skill, /skills\/architecture\/SKILL\.md/);
    assert.match(skill, /skills\/security\/SKILL\.md/);
    assert.match(skill, /skills\/docs\/SKILL\.md/);
    assert.match(skill, /skills\/pr\/SKILL\.md/);
    assert.match(skill, /Code Review/i);
    assert.match(skill, /Architecture/i);
    assert.match(skill, /Security Audit/i);
    assert.match(skill, /Fix Report/i);
    assert.match(skill, /ready-for-human/);
    assert.match(skill, /Rework passes/);
    assert.match(skill, /bounded rework/i);
    assert.match(skill, /graphify \. update/);
    assert.match(skill, /factory-cli op/);
    assert.match(skill, /gh (?:issue|api|pr|label)/);
    assert.match(skill, /git worktree/);
    assert.match(skill, /git merge/);
    assert.match(skill, /\bgh\b/);

    // Zero factory Markdown and scope guardrails
    assert.match(skill, /\.specify\//);
    assert.match(skill, /\.scratch\//);
    assert.match(skill, /jobs\//);
    assert.match(skill, /GLOSSARY\.md/);
    assert.match(skill, /docs\/adr\//);
    assert.match(skill, /docs\/agents\//);
    assert.match(skill, /os\.tmpdir/i);
    assert.match(skill, /CLAUDE-SECURITY-/);
    assert.match(skill, /HTML/i);
    assert.match(skill, /English/);

    assert.doesNotMatch(skill, REMOVED_CLI_PATTERN);
    assert.doesNotMatch(skill, /factory-cli\s+(?:live|dashboard)\b/);
  });

  it("documents the sequential GitHub-first architecture and simplified CLI surface in README", () => {
    const readme = readFileSync(path.join(rootDir, "README.md"), "utf8");
    assert.match(readme, /GitHub Issues? (?:are|as) the single source of truth/i);
    assert.match(readme, /stage:explore/);
    assert.match(readme, /stage:grilling/);
    assert.match(readme, /stage:spec/);
    assert.match(readme, /stage:decompose/);
    assert.match(readme, /stage:implement/);
    assert.match(readme, /stage:verify/);
    assert.match(readme, /stage:review/);
    assert.match(readme, /stage:docs/);
    assert.match(readme, /stage:finalize/);
    assert.match(readme, /stage:done/);
    assert.match(readme, /graphify \. update/);
    assert.match(readme, /\/factory \[task\]/);
    assert.match(readme, /\/factory #N \[notes\]/);
    assert.match(readme, /\/factory OP#N \[notes\]/);
    assert.match(readme, /\/factory --resume \[target\]/);
    assert.match(readme, /--auto/);
    assert.match(readme, /factory-cli op/);
    assert.match(readme, /factory-cli live/);
    assert.match(readme, /gh.*git.*herdr.*graphify/i);
    assert.doesNotMatch(readme, REMOVED_CLI_PATTERN);
    assert.doesNotMatch(readme, /\.jsonl|\bjournal\b|~\/\.software-factory\/runs/i);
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
