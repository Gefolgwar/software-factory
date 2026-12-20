import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createGitHubClient } from "../src/github.mjs";

describe("GitHub Issues & native sub-issue/dependency adapter", () => {
  it("creates a parent Spec issue, creates a sub-issue attached to it, and wires native blocked_by edges", async () => {
    const ghCalls = [];
    const mockExec = async (cmd, args) => {
      assert.equal(cmd, "gh");
      ghCalls.push(args);

      if (args[0] === "repo" && args[1] === "view") {
        return { exitCode: 0, stdout: JSON.stringify({ nameWithOwner: "Gefolgwar/software-factory" }), stderr: "" };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues" && args.includes("POST")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 9001,
            number: 1,
            title: "Spec: Orchestrator",
            html_url: "https://github.com/Gefolgwar/software-factory/issues/1",
          }),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/1/sub_issues") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 9002, number: 2 }), stderr: "" };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 9003, number: 3 }), stderr: "" };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3/dependencies/blocked_by") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 9002, number: 2 }), stderr: "" };
      }

      throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    };

    const gh = createGitHubClient({ exec: mockExec });

    const spec = await gh.createIssue({
      title: "Spec: Orchestrator",
      body: "## Problem\n...",
      labels: ["spec", "ready-for-agent"],
    });
    assert.equal(spec.number, 1);
    assert.equal(spec.id, 9001);
    assert.equal(spec.url, "https://github.com/Gefolgwar/software-factory/issues/1");

    let callIndex = 0;
    const subExec = async (cmd, args) => {
      assert.equal(cmd, "gh");
      ghCalls.push(args);
      if (args[0] === "repo" && args[1] === "view") {
        return { exitCode: 0, stdout: JSON.stringify({ nameWithOwner: "Gefolgwar/software-factory" }), stderr: "" };
      }
      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues") {
        callIndex += 1;
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 9002,
            number: 2,
            title: "1. Preflight",
            html_url: "https://github.com/Gefolgwar/software-factory/issues/2",
          }),
          stderr: "",
        };
      }
      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/1/sub_issues") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 9002, number: 2 }), stderr: "" };
      }
      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3/dependencies/blocked_by") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 9002, number: 2 }), stderr: "" };
      }
      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/2") {
        return { exitCode: 0, stdout: JSON.stringify({ id: 9002, number: 2 }), stderr: "" };
      }
      throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    };

    const ghSub = createGitHubClient({ repo: "Gefolgwar/software-factory", exec: subExec });
    const sub = await ghSub.createSubIssue({
      parentNumber: 1,
      title: "1. Preflight",
      body: "Preflight details",
      labels: ["ready-for-agent"],
    });
    assert.equal(sub.number, 2);
    assert.equal(sub.parentNumber, 1);

    const dep = await ghSub.addBlockedBy(3, 2);
    assert.equal(dep.issueNumber, 3);
    assert.equal(dep.blockedByNumber, 2);
    assert.equal(dep.blockedById, 9002);
  });

  it("queries spec tree, computes unblocked open frontier, applies labels, posts comments, and closes issues", async () => {
    const calls = [];
    const mockExec = async (cmd, args, opts) => {
      assert.equal(cmd, "gh");
      calls.push({ args, input: opts?.input });

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/1") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            id: 9001,
            number: 1,
            title: "Spec: Orchestrator",
            state: "open",
            html_url: "https://github.com/Gefolgwar/software-factory/issues/1",
            labels: [{ name: "spec" }],
          }),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/1/sub_issues?per_page=100") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 9002,
              number: 2,
              title: "1. Preflight",
              state: "closed",
              html_url: "https://github.com/Gefolgwar/software-factory/issues/2",
              labels: [{ name: "ready-for-agent" }],
              issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 0 },
            },
            {
              id: 9003,
              number: 3,
              title: "2. Trackers",
              state: "open",
              html_url: "https://github.com/Gefolgwar/software-factory/issues/3",
              labels: [{ name: "ready-for-agent" }],
              issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 1 },
            },
            {
              id: 9004,
              number: 4,
              title: "3. Herdr",
              state: "open",
              html_url: "https://github.com/Gefolgwar/software-factory/issues/4",
              labels: [{ name: "ready-for-agent" }],
              issue_dependencies_summary: { blocked_by: 1, total_blocked_by: 1 },
            },
            {
              id: 9005,
              number: 5,
              title: "4. Executor",
              state: "open",
              html_url: "https://github.com/Gefolgwar/software-factory/issues/5",
              labels: [{ name: "ready-for-agent" }, { name: "in-progress" }],
              issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 1 },
            },
          ]),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3/dependencies/blocked_by") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ number: 2, state: "closed" }]),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/4/dependencies/blocked_by") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ number: 3, state: "open" }]),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/5/dependencies/blocked_by") {
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ number: 2, state: "closed" }]),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3/labels") {
        return { exitCode: 0, stdout: JSON.stringify([{ name: "in-progress" }]), stderr: "" };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3/comments") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ id: 555, html_url: "https://github.com/Gefolgwar/software-factory/issues/3#issuecomment-555" }),
          stderr: "",
        };
      }

      if (args[0] === "api" && args[1] === "repos/Gefolgwar/software-factory/issues/3" && args.includes("PATCH")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ number: 3, state: "closed", html_url: "https://github.com/Gefolgwar/software-factory/issues/3" }),
          stderr: "",
        };
      }

      throw new Error(`Unexpected gh call: ${args.join(" ")}`);
    };

    const gh = createGitHubClient({ repo: "Gefolgwar/software-factory", exec: mockExec });

    const frontier = await gh.getFrontier(1);
    assert.deepEqual(
      frontier.map((item) => item.number),
      [3, 5]
    );

    const readyFrontier = await gh.getFrontier(1, { excludeLabels: ["in-progress"] });
    assert.deepEqual(
      readyFrontier.map((item) => item.number),
      [3]
    );

    const tree = await gh.getSpecTree(1);
    assert.equal(tree.spec.number, 1);
    assert.equal(tree.subIssues.length, 4);
    assert.deepEqual(tree.frontier.map((item) => item.number), [3, 5]);
    assert.deepEqual(tree.subIssues.find((s) => s.number === 4).openBlockers, [3]);

    const labelsRes = await gh.addLabels(3, ["in-progress"]);
    assert.deepEqual(labelsRes.labels, ["in-progress"]);

    const commentRes = await gh.addComment(3, "Merged commit deadbeef");
    assert.equal(commentRes.id, 555);

    const closed = await gh.closeIssue(3, { comment: "Closing verified slice" });
    assert.equal(closed.state, "closed");
    assert.equal(closed.number, 3);
  });
});
