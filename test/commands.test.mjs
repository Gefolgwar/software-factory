import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { COMMAND_GROUPS, renderDocsHtml } from "../src/commands.mjs";
import { COMMAND_HANDLERS } from "../bin/factory-cli.mjs";

function documentedNames() {
  const names = new Set();
  for (const group of COMMAND_GROUPS) {
    for (const command of group.commands) {
      const tokens = command.command.split(" ");
      names.add(tokens[0] === "factory-cli" ? tokens[1] : tokens[0]);
      for (const alias of command.aliases ?? []) names.add(alias);
    }
  }
  return names;
}

describe("command reference", () => {
  it("documents every factory-cli command and no unknown ones", () => {
    const documented = documentedNames();
    for (const name of Object.keys(COMMAND_HANDLERS)) {
      assert.ok(documented.has(name), `missing docs for factory-cli ${name}`);
    }
    for (const name of documented) {
      if (name.startsWith("/")) continue;
      assert.ok(name in COMMAND_HANDLERS, `unknown command documented: ${name}`);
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
    assert.match(html, /href="#openproject"/);
    assert.match(html, /href="#live"/);
    assert.match(html, /factory-cli op list/);
    assert.match(html, /factory-cli live/);
    assert.doesNotMatch(html, /factory-cli (?:preflight|publish-plan|skills-list|resume-state|worktree-|github |finalize|classify|spec-check)/);
    assert.match(html, /class="usage"/);
    assert.doesNotMatch(html, /[А-Яа-яІіЇїЄєҐґ]/);
    for (const group of COMMAND_GROUPS) {
      assert.match(html, new RegExp(`id="${group.id}"`));
    }
  });
});
