import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createJiraClient } from "../src/jira.mjs";

const sampleConfig = {
  jira: {
    projectKey: "SF",
    issueTypes: { parent: "Story", subTask: "Sub-task" },
    statuses: {
      todo: "To Do",
      inProgress: "In Progress",
      inReview: "In Review",
      done: "Done",
      blocked: "Blocked",
    },
  },
};

const sampleEnv = {
  JIRA_BASE_URL: "https://example.atlassian.net/",
  JIRA_EMAIL: "dev@example.com",
  JIRA_API_TOKEN: "secret-token",
};

describe("Jira REST v3 ledger adapter", () => {
  it("creates a parent Story/Task and linked Sub-task using Basic auth and ADF payloads", async () => {
    const calls = [];
    const mockFetch = async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (calls.length === 1) {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: "10001", key: "SF-10", self: "https://example.atlassian.net/rest/api/3/issue/10001" }),
        };
      }
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ id: "10002", key: "SF-11", self: "https://example.atlassian.net/rest/api/3/issue/10002" }),
      };
    };

    const jira = createJiraClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });

    const parent = await jira.createParentIssue({
      summary: "Spec: Software Factory",
      description: "Parent spec description",
    });

    assert.equal(parent.key, "SF-10");
    assert.equal(parent.url, "https://example.atlassian.net/browse/SF-10");

    const subTask = await jira.createSubTask({
      parentKey: parent.key,
      summary: "1. Preflight Gate",
      description: "Subtask details",
    });

    assert.equal(subTask.key, "SF-11");
    assert.equal(subTask.parentKey, "SF-10");

    assert.equal(calls.length, 2);
    const expectedAuth = `Basic ${Buffer.from("dev@example.com:secret-token").toString("base64")}`;

    assert.equal(calls[0].url, "https://example.atlassian.net/rest/api/3/issue");
    assert.equal(calls[0].options.method, "POST");
    assert.equal(calls[0].options.headers.Authorization, expectedAuth);
    assert.deepEqual(calls[0].body.fields.project, { key: "SF" });
    assert.deepEqual(calls[0].body.fields.issuetype, { name: "Story" });
    assert.equal(calls[0].body.fields.summary, "Spec: Software Factory");
    assert.equal(calls[0].body.fields.description.type, "doc");
    assert.equal(calls[0].body.fields.description.version, 1);
    assert.equal(calls[0].body.fields.description.content[0].content[0].text, "Parent spec description");

    assert.equal(calls[1].url, "https://example.atlassian.net/rest/api/3/issue");
    assert.deepEqual(calls[1].body.fields.issuetype, { name: "Sub-task" });
    assert.deepEqual(calls[1].body.fields.parent, { key: "SF-10" });
  });

  it("resolves dynamic workflow transitions by config.jira.statuses key or exact status name and errors when unavailable", async () => {
    const calls = [];
    const mockFetch = async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/transitions") && options.method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              transitions: [
                { id: "11", name: "Start Work", to: { name: "In Progress" } },
                { id: "21", name: "Code Review", to: { name: "In Review" } },
                { id: "31", name: "Complete", to: { name: "Done" } },
              ],
            }),
        };
      }
      if (url.endsWith("/transitions") && options.method === "POST") {
        return { ok: true, status: 204, text: async () => "" };
      }
      throw new Error(`Unexpected call: ${options.method} ${url}`);
    };

    const jira = createJiraClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });

    const transitioned = await jira.transitionIssue("SF-11", "done");
    assert.equal(transitioned.issueKey, "SF-11");
    assert.equal(transitioned.transitionId, "31");
    assert.equal(transitioned.status, "Done");

    assert.equal(calls[0].url, "https://example.atlassian.net/rest/api/3/issue/SF-11/transitions");
    assert.equal(calls[0].options.method, "GET");
    assert.equal(calls[1].url, "https://example.atlassian.net/rest/api/3/issue/SF-11/transitions");
    assert.equal(calls[1].options.method, "POST");
    assert.deepEqual(calls[1].body, { transition: { id: "31" } });

    await assert.rejects(
      () => jira.transitionIssue("SF-11", "blocked"),
      /No transition available to status "Blocked"/
    );
  });

  it("posts ADF comments/worklogs, attaches GitHub URL remote links, and queries issue with subtasks", async () => {
    const calls = [];
    const mockFetch = async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/comment") && options.method === "POST") {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: "20001" }),
        };
      }
      if (url.endsWith("/worklog") && options.method === "POST") {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: "30001", timeSpent: "15m" }),
        };
      }
      if (url.endsWith("/remotelink") && options.method === "POST") {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: 40001, self: "https://example.atlassian.net/rest/api/3/issue/SF-10/remotelink/40001" }),
        };
      }
      if (url.includes("/rest/api/3/issue/SF-10?") && options.method === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              id: "10001",
              key: "SF-10",
              fields: {
                summary: "Spec: Software Factory",
                status: { name: "In Progress" },
                issuetype: { name: "Story" },
                subtasks: [
                  {
                    id: "10002",
                    key: "SF-11",
                    fields: {
                      summary: "1. Preflight Gate",
                      status: { name: "Done" },
                    },
                  },
                ],
              },
            }),
        };
      }
      throw new Error(`Unexpected call: ${options.method} ${url}`);
    };

    const jira = createJiraClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });

    const commentRes = await jira.addComment("SF-11", "Pane %4 finished commit abc123");
    assert.equal(commentRes.id, "20001");
    assert.equal(calls[0].body.body.type, "doc");
    assert.equal(calls[0].body.body.content[0].content[0].text, "Pane %4 finished commit abc123");

    const worklogRes = await jira.addWorklog("SF-11", {
      timeSpent: "15m",
      comment: "Implemented slice and ran npm test",
    });
    assert.equal(worklogRes.id, "30001");
    assert.equal(calls[1].body.timeSpent, "15m");
    assert.equal(calls[1].body.comment.content[0].content[0].text, "Implemented slice and ran npm test");

    const linkRes = await jira.linkGitHubUrl("SF-10", {
      url: "https://github.com/Gefolgwar/software-factory/issues/1",
      title: "GitHub Spec #1",
    });
    assert.equal(linkRes.id, 40001);
    assert.equal(calls[2].url, "https://example.atlassian.net/rest/api/3/issue/SF-10/remotelink");
    assert.deepEqual(calls[2].body, {
      globalId: "github:https://github.com/Gefolgwar/software-factory/issues/1",
      object: {
        url: "https://github.com/Gefolgwar/software-factory/issues/1",
        title: "GitHub Spec #1",
      },
    });

    const issue = await jira.getIssue("SF-10");
    assert.equal(issue.key, "SF-10");
    assert.equal(issue.status, "In Progress");
    assert.equal(issue.subtasks.length, 1);
    assert.deepEqual(issue.subtasks[0], {
      id: "10002",
      key: "SF-11",
      summary: "1. Preflight Gate",
      status: "Done",
    });
  });

  it("surfaces Jira HTTP error responses clearly and rejects missing credentials", async () => {
    assert.throws(
      () => createJiraClient({ env: {}, config: sampleConfig, fetch: async () => ({}) }),
      /Missing Jira environment variable/
    );

    const mockFetch = async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ errorMessages: ["Field 'summary' is required"] }),
    });
    const jira = createJiraClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });
    await assert.rejects(
      () => jira.createParentIssue({ summary: "" }),
      /HTTP 400.*Field 'summary' is required/
    );
  });
});
