import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("plugin manifest & package contract", () => {
  it("provides a valid .claude-plugin/plugin.json with zero external dependencies", () => {
    const manifestPath = path.join(rootDir, ".claude-plugin", "plugin.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

    assert.equal(manifest.name, "software-factory");
    assert.equal(typeof manifest.version, "string");
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.equal(typeof manifest.description, "string");
    assert.ok(manifest.description.length > 0);
    assert.ok(Array.isArray(manifest.skills));
    assert.ok(manifest.skills.includes("./skills/factory"));

    const pkgPath = path.join(rootDir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    assert.equal(pkg.type, "module");
    assert.deepEqual(pkg.bin, { "factory-cli": "./bin/factory-cli.mjs" });
    assert.equal(pkg.scripts?.test, "node --test");
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
  });

  it("defines /factory orchestrator skill with --auto, --resume, approval gate, Herdr pane reuse/spawn, and Zero-Repo-MD guardrails", () => {
    const skillPath = path.join(rootDir, "skills", "factory", "SKILL.md");
    const skill = readFileSync(skillPath, "utf8");

    assert.match(skill, /^---\r?\n[\s\S]*name:\s*factory[\s\S]*---/);
    assert.match(skill, /--auto/);
    assert.match(skill, /--resume\s+#<spec-issue>/);
    assert.match(skill, /Approve spec & tickets to start implementation\?/);
    assert.match(skill, /--reuse-idle|free.*pane|reuse/i);
    assert.match(skill, /factory-cli/);
    assert.match(skill, /\.specify\//);
    assert.match(skill, /jobs\//);
    assert.match(skill, /GLOSSARY\.md/);
    assert.match(skill, /docs\/adr\//);
    assert.match(skill, /os\.tmpdir|OS temp|tmpdir/i);
    assert.match(skill, /quality-loop/);
    assert.match(skill, /Code Review/i);
    assert.match(skill, /Architecture/i);
    assert.match(skill, /Security Audit/i);
    assert.match(skill, /CLAUDE-SECURITY-/);
    assert.match(skill, /HTML/i);
    assert.match(skill, /finding-run|Finding.*Fix.*Report/i);
    assert.match(skill, /finalize/);
  });
});
