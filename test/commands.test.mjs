import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { COMMAND_GROUPS, renderDocsHtml } from "../src/commands.mjs";

const STAGE_FLAGS = [
  "--explore",
  "--grilling",
  "--spec",
  "--to-tickets",
  "--implement",
  "--verify",
  "--code-review",
  "--architecture",
  "--security",
  "--review",
  "--docs",
  "--finalize",
];

describe("command reference", () => {
  it("documents native entry points, GitHub, OpenProject, live panel, and skills without factory-cli", () => {
    const ids = COMMAND_GROUPS.map((group) => group.id);
    assert.deepEqual(ids, ["entry-points", "github", "openproject", "live", "skills"]);
    for (const group of COMMAND_GROUPS) {
      for (const command of group.commands) {
        assert.doesNotMatch(command.command, /factory-cli/);
        if (command.usage) assert.doesNotMatch(command.usage, /factory-cli/);
      }
    }
  });

  it("keeps every command entry complete", () => {
    for (const group of COMMAND_GROUPS) {
      assert.ok(group.id && group.title && group.summary, `group ${group.id} is incomplete`);
      assert.ok(group.commands.length > 0, `group ${group.id} has no commands`);
      for (const command of group.commands) {
        assert.ok(command.command, `command in ${group.id} has no name`);
        assert.ok(command.description, `${command.command} has no description`);
        for (const option of command.options ?? []) {
          assert.match(option.flag, /^--/, `${command.command} option ${option.flag} must be a flag`);
          assert.ok(option.description, `${command.command} option ${option.flag} has no description`);
        }
      }
    }
  });

  it("renders a single-page reference with groups, usage, and English-only text", () => {
    const html = renderDocsHtml();
    assert.match(html, /<html lang="en">/);
    assert.match(html, /Software Factory <span class="muted">Docs<\/span>/);
    assert.match(html, /href="#github"/);
    assert.match(html, /npm run live/);
    assert.match(html, /gh api repos\/\{owner\}\/\{repo\}\/issues\/&lt;parent&gt;\/sub_issues/);
    assert.doesNotMatch(html, /factory-cli/);
    assert.match(html, /class="usage"/);
    assert.doesNotMatch(html, /[А-Яа-яІіЇїЄєҐґ]/);
    for (const group of COMMAND_GROUPS) {
      assert.match(html, new RegExp(`id="${group.id}"`));
    }
  });

  it("documents /factory --<stage> single-stage execution and all stage flags", () => {
    const entryPoints = COMMAND_GROUPS.find((group) => group.id === "entry-points");
    const stageCommand = entryPoints.commands.find((command) => command.command === "/factory --<stage>");
    assert.ok(stageCommand, "/factory --<stage> entry point is missing");
    assert.match(stageCommand.usage, /--<stage>/);
    assert.match(stageCommand.usage, /#<spec-issue>/);
    assert.match(stageCommand.usage, /\[prompt\]/);
    assert.match(stageCommand.description, /single stage/i);
    assert.match(stageCommand.description, /stop/i);
    assert.match(stageCommand.description, /--resume/);
    assert.deepEqual(
      stageCommand.options.map((option) => option.flag),
      STAGE_FLAGS
    );
    for (const option of stageCommand.options) {
      assert.match(option.flag, /^--[a-z]+(?:-[a-z]+)*$/);
      assert.ok(option.description.trim().length > 0, `${option.flag} has no description`);
    }
  });

  it("renders single-stage entries and flags in English-only /docs output", () => {
    const html = renderDocsHtml();
    assert.match(html, /\/factory --&lt;stage&gt;/);
    for (const flag of STAGE_FLAGS) {
      assert.match(html, new RegExp(`class="mono flag">${flag}</td>`));
    }
    assert.doesNotMatch(html, /[А-Яа-яІіЇїЄєҐґ]/);
  });

  it("documents GitHub stage labels and their Live panel effects in /docs output", () => {
    const html = renderDocsHtml();
    for (const label of [
      "explore",
      "grilling",
      "spec-ready",
      "to-tickets",
      "implement",
      "verify",
      "review",
      "docs",
      "finalize",
      "task",
      "factory:review",
      "factory:architecture",
      "factory:security",
      "loop-spec",
      "in-progress",
      "ready-for-human",
      "approved",
    ]) {
      assert.match(html, new RegExp(`class="mono flag">${label}</td>`));
    }
    assert.match(html, /GitHub marking/);
    assert.match(html, /Live panel effect/);
  });

  it("mentions single-stage usage alongside /factory, --auto, and --resume in README", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const token of ["/factory --<stage>", "/factory --auto", "/factory --resume", ...STAGE_FLAGS]) {
      assert.ok(readme.includes(token), `README is missing ${token}`);
    }
    assert.match(readme, /stop/i);
  });
});
