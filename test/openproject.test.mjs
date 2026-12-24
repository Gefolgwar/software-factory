import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createOpenProjectClient,
  formatOpenProjectKey,
  normalizeOpenProjectId,
  toIsoDuration,
} from "../src/openproject.mjs";

const sampleConfig = {
  openproject: {
    project: "software-factory",
    types: { parent: "Feature", subTask: "Task" },
    statuses: {
      todo: "New",
      inProgress: "In progress",
      inReview: "In testing",
      done: "Closed",
      blocked: "On hold",
    },
    timeEntryActivity: "Development",
  },
};

const sampleEnv = {
  OPENPROJECT_BASE_URL: "https://openproject.example.com/",
  OPENPROJECT_API_TOKEN: "secret-token",
};

describe("OpenProject API v3 ledger adapter", () => {
  it("normalizes OP#<id> keys and converts worklog durations to ISO-8601", () => {
    assert.equal(normalizeOpenProjectId("OP#42"), "42");
    assert.equal(normalizeOpenProjectId("42"), "42");
    assert.equal(formatOpenProjectKey("42"), "OP#42");
    assert.equal(formatOpenProjectKey("OP#42"), "OP#42");
    assert.throws(() => normalizeOpenProjectId("SF-42"), /Invalid OpenProject/);

    assert.equal(toIsoDuration("5m"), "PT5M");
    assert.equal(toIsoDuration("1h 30m"), "PT1H30M");
    assert.equal(toIsoDuration("PT15M"), "PT15M");
    assert.equal(toIsoDuration("10"), "PT10M");
  });

  it("resolves project/type/status by name, creates parent & child work packages with Basic apikey auth and markdown description", async () => {
    const calls = [];
    const mockFetch = async (url, options = {}) => {
      const parsedBody = options.body ? JSON.parse(options.body) : null;
      calls.push({ url, method: options.method || "GET", headers: options.headers, body: parsedBody });

      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                elements: [
                  {
                    id: 7,
                    identifier: "software-factory",
                    name: "Software Factory",
                    _links: { self: { href: "/api/v3/projects/7" } },
                  },
                ],
              },
            }),
        };
      }
      if (url.endsWith("/api/v3/projects/7/types")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                elements: [
                  { id: 1, name: "Task", _links: { self: { href: "/api/v3/types/1" } } },
                  { id: 4, name: "Feature", _links: { self: { href: "/api/v3/types/4" } } },
                ],
              },
            }),
        };
      }
      if (url.endsWith("/api/v3/work_packages") && options.method === "POST") {
        const isChild = Boolean(parsedBody?._links?.parent);
        return {
          ok: true,
          status: 201,
          text: async () =>
            JSON.stringify({
              id: isChild ? 102 : 101,
              subject: parsedBody.subject,
              lockVersion: 0,
            }),
        };
      }
      throw new Error(`Unexpected call: ${options.method || "GET"} ${url}`);
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });

    const parent = await op.createParentWorkPackage({
      summary: "Spec: Software Factory",
      description: "Parent spec description",
    });
    assert.equal(parent.id, "101");
    assert.equal(parent.key, "OP#101");
    assert.equal(parent.url, "https://openproject.example.com/work_packages/101");

    const subTask = await op.createSubTask({
      parentKey: parent.key,
      summary: "1. Preflight Gate",
      description: "Subtask details",
    });
    assert.equal(subTask.id, "102");
    assert.equal(subTask.key, "OP#102");
    assert.equal(subTask.parentKey, "OP#101");

    const expectedAuth = `Basic ${Buffer.from("apikey:secret-token").toString("base64")}`;
    const createParentCall = calls.find((c) => c.method === "POST" && c.url.endsWith("/api/v3/work_packages"));
    assert.equal(createParentCall.headers.Authorization, expectedAuth);
    assert.equal(createParentCall.body.subject, "Spec: Software Factory");
    assert.deepEqual(createParentCall.body.description, {
      format: "markdown",
      raw: "Parent spec description",
    });
    assert.deepEqual(createParentCall.body._links.project, { href: "/api/v3/projects/7" });
    assert.deepEqual(createParentCall.body._links.type, { href: "/api/v3/types/4" });

    const createChildCall = calls.filter((c) => c.method === "POST" && c.url.endsWith("/api/v3/work_packages"))[1];
    assert.deepEqual(createChildCall.body._links.type, { href: "/api/v3/types/1" });
    assert.deepEqual(createChildCall.body._links.parent, { href: "/api/v3/work_packages/101" });
  });

  it("transitions work packages using lockVersion optimistic locking and mapped status href", async () => {
    const calls = [];
    const mockFetch = async (url, options = {}) => {
      const parsedBody = options.body ? JSON.parse(options.body) : null;
      calls.push({ url, method: options.method || "GET", body: parsedBody });

      if (url.endsWith("/api/v3/statuses")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                elements: [
                  { id: 1, name: "New", _links: { self: { href: "/api/v3/statuses/1" } } },
                  { id: 7, name: "In progress", _links: { self: { href: "/api/v3/statuses/7" } } },
                  { id: 12, name: "Closed", _links: { self: { href: "/api/v3/statuses/12" } } },
                ],
              },
            }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/102") && (!options.method || options.method === "GET")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              id: 102,
              lockVersion: 3,
              subject: "1. Preflight Gate",
            }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/102") && options.method === "PATCH") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              id: 102,
              lockVersion: 4,
              _links: { status: { href: "/api/v3/statuses/12", title: "Closed" } },
            }),
        };
      }
      throw new Error(`Unexpected call: ${options.method || "GET"} ${url}`);
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });
    const res = await op.transitionWorkPackage("OP#102", "done");

    assert.equal(res.key, "OP#102");
    assert.equal(res.id, "102");
    assert.equal(res.statusId, "12");
    assert.equal(res.status, "Closed");

    const patchCall = calls.find((c) => c.method === "PATCH");
    assert.deepEqual(patchCall.body, {
      lockVersion: 3,
      _links: {
        status: { href: "/api/v3/statuses/12" },
      },
    });

    await assert.rejects(
      () => op.transitionWorkPackage("OP#102", "blocked"),
      /OpenProject status "On hold" not found/
    );
  });

  it("posts activity comments, GitHub URL links, time entries, blocked relations, and reads work package tree", async () => {
    const calls = [];
    const mockFetch = async (url, options = {}) => {
      const parsedBody = options.body ? JSON.parse(options.body) : null;
      calls.push({ url, method: options.method || "GET", body: parsedBody });

      if (url.endsWith("/api/v3/work_packages/102/activities") && options.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 501 }) };
      }
      if (url.endsWith("/api/v3/work_packages/101/activities") && options.method === "POST") {
        return { ok: true, status: 201, text: async () => JSON.stringify({ id: 502 }) };
      }
      if (url.endsWith("/api/v3/time_entries/form") && options.method === "POST") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                payload: {
                  _links: { activity: { href: "/api/v3/time_entries/activities/1" } },
                },
                schema: {
                  activity: {
                    _embedded: {
                      allowedValues: [
                        { id: 1, name: "Management", default: true, _links: { self: { href: "/api/v3/time_entries/activities/1" } } },
                        { id: 2, name: "Development", default: false, _links: { self: { href: "/api/v3/time_entries/activities/2" } } },
                      ],
                    },
                  },
                },
              },
            }),
        };
      }
      if (url.endsWith("/api/v3/time_entries") && options.method === "POST") {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: 601, hours: parsedBody.hours, spentOn: parsedBody.spentOn }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/103/relations") && options.method === "POST") {
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ id: 701, type: "blocks" }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/101") && (!options.method || options.method === "GET")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              id: 101,
              subject: "Spec: Software Factory",
              lockVersion: 2,
              _links: {
                status: { href: "/api/v3/statuses/7", title: "In progress" },
                type: { href: "/api/v3/types/4", title: "Feature" },
                children: [
                  { href: "/api/v3/work_packages/102", title: "1. Preflight Gate" },
                ],
              },
            }),
        };
      }
      throw new Error(`Unexpected call: ${options.method || "GET"} ${url}`);
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });

    const commentRes = await op.addComment("OP#102", "Pane %4 finished commit abc123");
    assert.equal(commentRes.id, 501);
    assert.deepEqual(calls[0].body, { comment: { raw: "Pane %4 finished commit abc123" } });

    const worklogRes = await op.addWorklog("OP#102", {
      timeSpent: "15m",
      comment: "Implemented slice and ran npm test",
      spentOn: "2026-12-20",
    });
    assert.equal(worklogRes.id, 601);
    assert.equal(worklogRes.hours, "PT15M");
    const timeEntryCall = calls.find((c) => c.url.endsWith("/api/v3/time_entries"));
    assert.deepEqual(timeEntryCall.body, {
      spentOn: "2026-12-20",
      hours: "PT15M",
      comment: { format: "plain", raw: "Implemented slice and ran npm test" },
      _links: {
        workPackage: { href: "/api/v3/work_packages/102" },
        activity: { href: "/api/v3/time_entries/activities/2" },
      },
    });

    const linkRes = await op.linkGitHubUrl("OP#101", {
      url: "https://github.com/Gefolgwar/software-factory/issues/1",
      title: "GitHub Spec #1",
    });
    assert.equal(linkRes.id, 502);
    const linkCall = calls.find((c) => c.url.endsWith("/api/v3/work_packages/101/activities"));
    assert.deepEqual(linkCall.body, {
      comment: { raw: "GitHub: [GitHub Spec #1](https://github.com/Gefolgwar/software-factory/issues/1)" },
    });

    const relRes = await op.addRelation("OP#103", { toKeyOrId: "OP#102", type: "blocked" });
    assert.equal(relRes.id, 701);
    const relCall = calls.find((c) => c.url.endsWith("/api/v3/work_packages/103/relations"));
    assert.deepEqual(relCall.body, {
      type: "blocked",
      _links: { to: { href: "/api/v3/work_packages/102" } },
    });

    const wp = await op.getWorkPackage("OP#101");
    assert.equal(wp.key, "OP#101");
    assert.equal(wp.status, "In progress");
    assert.equal(wp.lockVersion, 2);
    assert.equal(wp.subtasks.length, 1);
    assert.deepEqual(wp.subtasks[0], {
      id: "102",
      key: "OP#102",
      summary: "1. Preflight Gate",
    });
  });

  it("lists work packages with query/status/parent filters and resolves GitHub links", async () => {
    const calls = [];
    const jsonResponse = (status, payload) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(payload),
    });
    const mockFetch = async (url, options = {}) => {
      calls.push({ url, method: options.method || "GET" });
      if (url.includes("/api/v3/projects?filters=")) {
        return jsonResponse(200, {
          _embedded: {
            elements: [
              {
                id: 7,
                identifier: "software-factory",
                _links: { self: { href: "/api/v3/projects/7" } },
              },
            ],
          },
        });
      }
      if (url.endsWith("/api/v3/statuses")) {
        return jsonResponse(200, {
          _embedded: {
            elements: [
              { id: 7, name: "In progress", _links: { self: { href: "/api/v3/statuses/7" } } },
            ],
          },
        });
      }
      if (url.includes("/api/v3/projects/7/work_packages?")) {
        return jsonResponse(200, {
          _embedded: {
            elements: [
              {
                id: 101,
                subject: "Spec",
                description: {
                  raw: "GitHub: https://github.com/Gefolgwar/software-factory/issues/12",
                },
                updatedAt: "2026-01-02T00:00:00Z",
                _links: {
                  status: { title: "In progress" },
                  type: { title: "Feature" },
                  parent: { href: "/api/v3/work_packages/100" },
                },
              },
              {
                id: 102,
                subject: "Task",
                _links: {
                  status: { title: "New" },
                  type: { title: "Task" },
                },
              },
            ],
          },
        });
      }
      if (url.endsWith("/api/v3/work_packages/101/activities")) {
        return jsonResponse(200, { _embedded: { elements: [] } });
      }
      if (url.endsWith("/api/v3/work_packages/102/activities")) {
        return jsonResponse(200, {
          _embedded: {
            elements: [
              {
                comment: {
                  raw: "GitHub: [Task](https://github.com/Gefolgwar/software-factory/issues/13)",
                },
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected call: ${options.method || "GET"} ${url}`);
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });
    const list = await op.listWorkPackages({
      query: "Spec",
      status: "inProgress",
      parentKey: "OP#100",
      pageSize: 25,
    });

    assert.equal(list.length, 2);
    const listCall = calls.find((c) => c.url.includes("/projects/7/work_packages?"));
    assert.ok(listCall.url.startsWith("https://openproject.example.com/api/v3/projects/7/work_packages?pageSize=25&filters="));
    const filters = JSON.parse(decodeURIComponent(listCall.url.split("filters=")[1]));
    assert.deepEqual(filters, [
      { subject: { operator: "~", values: ["Spec"] } },
      { status: { operator: "=", values: ["7"] } },
      { parent: { operator: "=", values: ["100"] } },
    ]);

    assert.deepEqual(list[0], {
      id: "101",
      key: "OP#101",
      url: "https://openproject.example.com/work_packages/101",
      summary: "Spec",
      status: "In progress",
      type: "Feature",
      parentKey: "OP#100",
      updatedAt: "2026-01-02T00:00:00Z",
      ghIssue: {
        number: 12,
        url: "https://github.com/Gefolgwar/software-factory/issues/12",
      },
    });
    assert.equal(list[1].parentKey, null);
    assert.deepEqual(list[1].ghIssue, {
      number: 13,
      url: "https://github.com/Gefolgwar/software-factory/issues/13",
    });
  });

  it("lists work packages without filters using the default page size", async () => {
    let listUrl = "";
    const mockFetch = async (url) => {
      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: { elements: [{ id: 7, identifier: "software-factory" }] },
            }),
        };
      }
      if (url.includes("/api/v3/projects/7/work_packages")) {
        listUrl = url;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [] } }),
        };
      }
      throw new Error(`Unexpected call: ${url}`);
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });
    const list = await op.listWorkPackages();
    assert.deepEqual(list, []);
    assert.equal(
      listUrl,
      "https://openproject.example.com/api/v3/projects/7/work_packages?pageSize=100"
    );
  });

  it("caps listWorkPackages pageSize and only extracts github.com issue URLs", async () => {
    const listUrls = [];
    const mockFetch = async (url) => {
      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: { elements: [{ id: 7, identifier: "software-factory" }] },
            }),
        };
      }
      if (url.includes("/api/v3/projects/7/work_packages")) {
        listUrls.push(url);
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                elements: [
                  {
                    id: 201,
                    subject: "Untrusted link",
                    description: {
                      raw: "GitHub: https://evil.example/owner/repo/issues/99",
                    },
                    _links: { status: { title: "New" }, type: { title: "Task" } },
                  },
                ],
              },
            }),
        };
      }
      if (url.endsWith("/api/v3/work_packages/201/activities")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                elements: [
                  {
                    comment: {
                      raw: "GitHub: https://evil.example/owner/repo/issues/100",
                    },
                  },
                ],
              },
            }),
        };
      }
      throw new Error(`Unexpected call: ${url}`);
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });
    const list = await op.listWorkPackages({ pageSize: 500 });
    assert.match(listUrls[0], /\?pageSize=100$/);
    assert.equal(list[0].ghIssue, null);

    await op.listWorkPackages({ pageSize: 0 });
    assert.match(listUrls[1], /\?pageSize=100$/);
  });

  it("surfaces OpenProject HTTP errors clearly and rejects missing credentials", async () => {
    assert.throws(
      () => createOpenProjectClient({ env: {}, config: sampleConfig, fetch: async () => ({}) }),
      /Missing OpenProject environment variable/
    );

    const mockFetch = async (url) => {
      if (url.includes("/api/v3/projects?filters=")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 7, identifier: "software-factory" }] } }),
        };
      }
      if (url.endsWith("/api/v3/projects/7/types")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ _embedded: { elements: [{ id: 4, name: "Feature" }] } }),
        };
      }
      return {
        ok: false,
        status: 422,
        text: async () => JSON.stringify({ message: "Subject can't be blank." }),
      };
    };

    const op = createOpenProjectClient({ env: sampleEnv, config: sampleConfig, fetch: mockFetch });
    await assert.rejects(
      () => op.createParentWorkPackage({ summary: "" }),
      /HTTP 422.*Subject can't be blank/
    );
  });
});
