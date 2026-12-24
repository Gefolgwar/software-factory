import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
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
  it("exits non-zero with structured JSON error for unknown subcommands", async () => {
    const result = await runCli(["unknown-cmd"]);
    assert.notEqual(result.exitCode, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false);
    assert.match(payload.error, /Unknown command/);
  });

  it("exits non-zero with structured JSON error for invalid openproject or github subcommands without writing repo clutter", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-trackers-"));
    try {
      const opRes = await runCli(["openproject", "unknown-action", "--cwd", dir], {
        env: { OPENPROJECT_BASE_URL: "", OPENPROJECT_API_TOKEN: "" },
      });
      assert.notEqual(opRes.exitCode, 0);
      const opPayload = JSON.parse(opRes.stdout);
      assert.equal(opPayload.ok, false);
      assert.match(opPayload.error, /Unknown openproject action/);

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
