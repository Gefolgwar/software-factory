import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMMAND_HANDLERS, runCliCommand } from "../bin/factory-cli.mjs";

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
  it("exposes only live/dashboard and op/openproject command families", () => {
    assert.deepEqual(Object.keys(COMMAND_HANDLERS).sort(), [
      "dashboard",
      "live",
      "op",
      "openproject",
    ]);
  });

  it("rejects removed orchestration subcommands with structured JSON errors and non-zero exit codes", async () => {
    const removed = [
      "preflight",
      "classify",
      "spec-check",
      "publish-plan",
      "resume-state",
      "github",
      "worktree-branch",
      "worktree-create",
      "worktree-merge",
      "worktree-cleanup",
      "finalize",
      "skills-list",
    ];
    for (const command of removed) {
      const result = await runCliCommand([command]);
      assert.equal(result.exitCode, 1, `expected ${command} to fail`);
      assert.equal(result.payload.ok, false);
      assert.match(result.payload.error, /Unknown command/);
    }
  });

  it("emits deterministic JSON and exits non-zero for unknown subcommands", async () => {
    const result = await runCli(["unknown-cmd"]);
    assert.notEqual(result.exitCode, 0);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, false);
    assert.match(payload.error, /Unknown command/);
  });

  it("returns a structured JSON error for invalid openproject actions without writing repo clutter", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-trackers-"));
    try {
      const opRes = await runCli(["openproject", "unknown-action", "--cwd", dir], {
        env: { OPENPROJECT_BASE_URL: "", OPENPROJECT_API_TOKEN: "" },
      });
      assert.notEqual(opRes.exitCode, 0);
      const opPayload = JSON.parse(opRes.stdout);
      assert.equal(opPayload.ok, false);
      assert.match(opPayload.error, /Unknown openproject action/);
      assert.deepEqual(readdirSync(dir), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("forwards deps into op get, op list, and the openproject alias", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-cli-deps-"));
    mkdirSync(path.join(dir, ".claude"), { recursive: true });
    mkdirSync(path.join(dir, "docs"), { recursive: true });
    writeFileSync(
      path.join(dir, ".claude", "factory.json"),
      JSON.stringify({
        openproject: {
          project: "software-factory",
          types: { parent: "Feature", subTask: "Task" },
          statuses: { todo: "New", inProgress: "In progress", inReview: "In testing", done: "Closed", blocked: "On hold" },
        },
        git: { defaultBranch: "main" },
        checks: { test: "npm test", lint: "npm run lint" },
      }),
      "utf8"
    );
    writeFileSync(path.join(dir, "docs", "constitution.md"), "# Constitution\n", "utf8");

    const env = {
      OPENPROJECT_BASE_URL: "https://openproject.example.com",
      OPENPROJECT_API_TOKEN: "secret",
    };

    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(url);
      if (url.endsWith("/api/v3/work_packages/42")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id: 42,
            subject: "Demo",
            lockVersion: 1,
            _links: { status: { title: "New" }, type: { title: "Feature" }, children: [] },
          }),
        };
      }
      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }),
        };
      }
      if (url.endsWith(`/api/v3/projects/7/work_packages?pageSize=10&filters=${encodeURIComponent(JSON.stringify([{ subject: { operator: "~", values: ["Demo"] } }]))}`)) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            _embedded: {
              elements: [
                {
                  id: 42,
                  subject: "Demo",
                  description: { raw: "GitHub: https://github.com/Gefolgwar/software-factory/issues/5" },
                  _links: { status: { title: "New" }, type: { title: "Feature" } },
                },
              ],
            },
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    try {
      const opRes = await runCliCommand(["openproject", "get", "--cwd", dir, "--key", "OP#42"], {
        env,
        fetch: mockFetch,
      });
      assert.equal(opRes.exitCode, 0);
      assert.equal(opRes.payload.data.key, "OP#42");

      const listRes = await runCliCommand(
        ["op", "list", "--cwd", dir, "--query", "Demo", "--page-size", "10"],
        { env, fetch: mockFetch }
      );
      assert.equal(listRes.exitCode, 0);
      assert.equal(listRes.payload.ok, true);
      assert.equal(listRes.payload.data.length, 1);
      assert.equal(listRes.payload.data[0].key, "OP#42");
      assert.deepEqual(listRes.payload.data[0].ghIssue, {
        number: 5,
        url: "https://github.com/Gefolgwar/software-factory/issues/5",
      });
      assert.ok(requestedUrls.some((url) => url.includes("/work_packages?pageSize=10&filters=")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
