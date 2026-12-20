import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(rootDir, "bin", "factory-cli.mjs");

function runCli(args, { cwd = rootDir, env = {} } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      { cwd, env: { ...process.env, ...env }, windowsHide: true },
      (error, stdout, stderr) => {
        const exitCode = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ exitCode, stdout, stderr });
      }
    );
  });
}

describe("factory-cli entrypoint", () => {
  it("runs preflight, emits deterministic JSON on stdout, exits non-zero on failure, and writes no repo clutter", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-"));
    mkdirSync(path.join(dir, ".claude"), { recursive: true });
    writeFileSync(path.join(dir, ".claude", "factory.json"), JSON.stringify({ jira: {} }));

    try {
      const result = await runCli(["preflight", "--cwd", dir], {
        env: {
          HERDR_ENV: "0",
          JIRA_BASE_URL: "",
          JIRA_EMAIL: "",
          JIRA_API_TOKEN: "",
        },
      });

      assert.notEqual(result.exitCode, 0);
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.gates.herdr.ok, false);
      assert.equal(payload.gates.config.ok, false);
      assert.ok(Array.isArray(payload.gates.config.errors));
      assert.deepEqual(readdirSync(dir), [".claude"]);
      assert.deepEqual(readdirSync(path.join(dir, ".claude")), ["factory.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exits non-zero with structured JSON error for unknown subcommands", async () => {
    const result = await runCli(["unknown-cmd"]);
    assert.notEqual(result.exitCode, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false);
    assert.match(payload.error, /Unknown command/);
  });

  it("exits non-zero with structured JSON error for invalid jira or github subcommands without writing repo clutter", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-trackers-"));
    try {
      const jiraRes = await runCli(["jira", "unknown-action", "--cwd", dir], {
        env: { JIRA_BASE_URL: "", JIRA_EMAIL: "", JIRA_API_TOKEN: "" },
      });
      assert.notEqual(jiraRes.exitCode, 0);
      const jiraPayload = JSON.parse(jiraRes.stdout);
      assert.equal(jiraPayload.ok, false);
      assert.match(jiraPayload.error, /Unknown jira action/);

      const ghRes = await runCli(["github", "unknown-action", "--cwd", dir]);
      assert.notEqual(ghRes.exitCode, 0);
      const ghPayload = JSON.parse(ghRes.stdout);
      assert.equal(ghPayload.ok, false);
      assert.match(ghPayload.error, /Unknown github action/);

      assert.deepEqual(readdirSync(dir), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
