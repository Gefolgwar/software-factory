import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPreflight } from "../src/preflight.mjs";

function createTempProject({ withConfig = true, withConstitution = true, project = "software-factory" } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-preflight-"));
  if (withConfig) {
    mkdirSync(path.join(dir, ".claude"), { recursive: true });
    writeFileSync(
      path.join(dir, ".claude", "factory.json"),
      JSON.stringify({
        openproject: {
          project,
          types: { parent: "Feature", subTask: "Task" },
          statuses: {
            todo: "New",
            inProgress: "In progress",
            inReview: "In testing",
            done: "Closed",
            blocked: "On hold",
          },
        },
        git: { defaultBranch: "main" },
        checks: { test: "npm test", lint: "npm run lint" },
      })
    );
  }
  if (withConstitution) {
    mkdirSync(path.join(dir, "docs"), { recursive: true });
    writeFileSync(path.join(dir, "docs", "constitution.md"), "# Project Constitution\n");
  }
  return dir;
}

describe("preflight gate", () => {
  it("passes all six gates when environment, trackers, config, constitution, and git are ready", async () => {
    const dir = createTempProject();
    try {
      const fetchCalls = [];
      const mockFetch = async (url, options) => {
        fetchCalls.push({ url, options });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            _embedded: {
              elements: [{ id: 7, identifier: "software-factory", name: "Software Factory" }],
            },
          }),
        };
      };
      const mockExec = async (cmd, args) => {
        if (cmd === "gh" && args[0] === "auth" && args[1] === "status") {
          return { exitCode: 0, stdout: "Logged in", stderr: "" };
        }
        if (cmd === "git" && args[0] === "status") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
      };

      const result = await runPreflight({
        cwd: dir,
        env: {
          HERDR_ENV: "1",
          OPENPROJECT_BASE_URL: "https://openproject.example.com/",
          OPENPROJECT_API_TOKEN: "secret-token",
        },
        fetch: mockFetch,
        exec: mockExec,
      });

      assert.equal(result.ok, true);
      assert.deepEqual(Object.keys(result.gates), [
        "herdr",
        "gh",
        "openproject",
        "config",
        "constitution",
        "gitStatus",
      ]);
      for (const gate of Object.values(result.gates)) {
        assert.equal(gate.ok, true);
      }

      assert.equal(fetchCalls.length, 1);
      assert.match(fetchCalls[0].url, /^https:\/\/openproject\.example\.com\/api\/v3\/projects\?filters=/);
      const expectedAuth = `Basic ${Buffer.from("apikey:secret-token").toString("base64")}`;
      assert.equal(fetchCalls[0].options.headers.Authorization, expectedAuth);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports per-gate failures when HERDR_ENV, gh, OpenProject, config, constitution, and git fail", async () => {
    const dir = createTempProject({ withConfig: false, withConstitution: false });
    try {
      const mockFetch = async () => {
        throw new Error("should not be called without openproject.project");
      };
      const mockExec = async (cmd) => {
        if (cmd === "gh") return { exitCode: 1, stdout: "", stderr: "not logged in" };
        if (cmd === "git") return { exitCode: 0, stdout: " M README.md\n", stderr: "" };
        throw new Error(`Unexpected command: ${cmd}`);
      };

      const result = await runPreflight({
        cwd: dir,
        env: {},
        fetch: mockFetch,
        exec: mockExec,
      });

      assert.equal(result.ok, false);
      assert.equal(result.gates.herdr.ok, false);
      assert.equal(result.gates.gh.ok, false);
      assert.equal(result.gates.openproject.ok, false);
      assert.equal(result.gates.config.ok, false);
      assert.equal(result.gates.constitution.ok, false);
      assert.equal(result.gates.gitStatus.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails openproject gate when OpenProject returns non-2xx HTTP status", async () => {
    const dir = createTempProject({ project: 7 });
    try {
      const mockFetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({}),
      });
      const mockExec = async () => ({ exitCode: 0, stdout: "", stderr: "" });

      const result = await runPreflight({
        cwd: dir,
        env: {
          HERDR_ENV: "1",
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "bad-token",
        },
        fetch: mockFetch,
        exec: mockExec,
      });

      assert.equal(result.ok, false);
      assert.equal(result.gates.openproject.ok, false);
      assert.match(result.gates.openproject.message, /401/);
      assert.equal(result.gates.herdr.ok, true);
      assert.equal(result.gates.config.ok, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports legacy docs/contribution.md fallback when docs/constitution.md is absent", async () => {
    const dir = createTempProject({ withConstitution: false });
    try {
      mkdirSync(path.join(dir, "docs"), { recursive: true });
      writeFileSync(path.join(dir, "docs", "contribution.md"), "# Legacy Contribution Guide\n");
      const mockFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          _embedded: { elements: [{ id: 7, identifier: "software-factory", name: "Software Factory" }] },
        }),
      });
      const mockExec = async () => ({ exitCode: 0, stdout: "", stderr: "" });
      const result = await runPreflight({
        cwd: dir,
        env: {
          HERDR_ENV: "1",
          OPENPROJECT_BASE_URL: "https://openproject.example.com",
          OPENPROJECT_API_TOKEN: "secret-token",
        },
        fetch: mockFetch,
        exec: mockExec,
      });
      assert.equal(result.ok, true);
      assert.equal(result.gates.constitution.ok, true);
      assert.match(result.gates.constitution.message, /docs\/contribution\.md/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
