function requireEnv(env) {
  const missing = ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"].filter(
    (name) => typeof env[name] !== "string" || env[name].trim().length === 0
  );
  if (missing.length > 0) {
    throw new Error(`Missing Jira environment variable(s): ${missing.join(", ")}.`);
  }
  return {
    baseUrl: env.JIRA_BASE_URL.trim().replace(/\/+$/, ""),
    authHeader: `Basic ${Buffer.from(`${env.JIRA_EMAIL.trim()}:${env.JIRA_API_TOKEN.trim()}`).toString("base64")}`,
  };
}

export function toAdfDocument(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const paragraphs = lines.length > 0 ? lines : [""];
  return {
    type: "doc",
    version: 1,
    content: paragraphs.map((line) => ({
      type: "paragraph",
      content: line.length > 0 ? [{ type: "text", text: line }] : [],
    })),
  };
}

export function createJiraClient({
  env = process.env,
  config,
  fetch: fetchFn = globalThis.fetch,
} = {}) {
  if (!config?.jira?.projectKey) {
    throw new Error("Valid config.jira configuration is required.");
  }

  const { baseUrl, authHeader } = requireEnv(env);

  async function request(endpoint, { method = "GET", body } = {}) {
    const response = await fetchFn(`${baseUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const rawText = typeof response.text === "function" ? await response.text() : "";
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    } else if (typeof response.json === "function" && response.status !== 204) {
      parsed = await response.json();
    }

    if (!response.ok) {
      const detail =
        parsed && typeof parsed === "object"
          ? parsed.errorMessages?.join("; ") || JSON.stringify(parsed)
          : rawText;
      throw new Error(`Jira API ${method} ${endpoint} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }

    return parsed;
  }

  async function createIssue({ issueType, summary, description = "", parentKey, labels }) {
    const fields = {
      project: { key: config.jira.projectKey },
      issuetype: { name: issueType },
      summary,
      description: toAdfDocument(description),
      ...(parentKey ? { parent: { key: parentKey } } : {}),
      ...(Array.isArray(labels) && labels.length > 0 ? { labels } : {}),
    };

    const created = await request("/rest/api/3/issue", {
      method: "POST",
      body: { fields },
    });

    return {
      id: created.id,
      key: created.key,
      url: `${baseUrl}/browse/${created.key}`,
      ...(parentKey ? { parentKey } : {}),
    };
  }

  return {
    createParentIssue({ summary, description, labels }) {
      return createIssue({
        issueType: config.jira.issueTypes.parent,
        summary,
        description,
        labels,
      });
    },

    createSubTask({ parentKey, summary, description, labels }) {
      if (!parentKey) {
        throw new Error("parentKey is required to create a Jira Sub-task.");
      }
      return createIssue({
        issueType: config.jira.issueTypes.subTask,
        summary,
        description,
        parentKey,
        labels,
      });
    },

    async transitionIssue(issueKey, targetStatus) {
      if (!issueKey) {
        throw new Error("issueKey is required.");
      }
      const mappedStatus = config.jira.statuses?.[targetStatus] ?? targetStatus;
      if (!mappedStatus) {
        throw new Error("targetStatus is required.");
      }

      const data = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`);
      const transitions = Array.isArray(data?.transitions) ? data.transitions : [];
      const wanted = String(mappedStatus).trim().toLowerCase();
      const match = transitions.find(
        (t) =>
          t?.to?.name?.trim().toLowerCase() === wanted ||
          t?.name?.trim().toLowerCase() === wanted
      );

      if (!match) {
        const available = transitions.map((t) => t?.to?.name || t?.name).filter(Boolean).join(", ");
        throw new Error(
          `No transition available to status "${mappedStatus}" on ${issueKey}${available ? ` (available: ${available})` : ""}.`
        );
      }

      await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/transitions`, {
        method: "POST",
        body: { transition: { id: match.id } },
      });

      return {
        issueKey,
        transitionId: match.id,
        status: match.to?.name ?? mappedStatus,
      };
    },

    async addComment(issueKey, bodyText) {
      if (!issueKey) throw new Error("issueKey is required.");
      const created = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`, {
        method: "POST",
        body: { body: toAdfDocument(bodyText) },
      });
      return { id: created.id, issueKey };
    },

    async addWorklog(issueKey, { timeSpent = "1m", comment = "" } = {}) {
      if (!issueKey) throw new Error("issueKey is required.");
      const payload = {
        timeSpent,
        ...(comment ? { comment: toAdfDocument(comment) } : {}),
      };
      const created = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/worklog`, {
        method: "POST",
        body: payload,
      });
      return { id: created.id, issueKey, timeSpent: created.timeSpent ?? timeSpent };
    },

    async linkGitHubUrl(issueKey, { url, title } = {}) {
      if (!issueKey) throw new Error("issueKey is required.");
      if (!url) throw new Error("url is required.");
      const created = await request(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/remotelink`, {
        method: "POST",
        body: {
          globalId: `github:${url}`,
          object: {
            url,
            title: title || url,
          },
        },
      });
      return { id: created.id, self: created.self, issueKey, url };
    },

    async getIssue(issueKey) {
      if (!issueKey) throw new Error("issueKey is required.");
      const data = await request(
        `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary,status,issuetype,parent,subtasks`
      );
      const subtasks = Array.isArray(data?.fields?.subtasks)
        ? data.fields.subtasks.map((st) => ({
            id: st.id,
            key: st.key,
            summary: st.fields?.summary ?? "",
            status: st.fields?.status?.name ?? "",
          }))
        : [];
      return {
        id: data.id,
        key: data.key,
        url: `${baseUrl}/browse/${data.key}`,
        summary: data.fields?.summary ?? "",
        status: data.fields?.status?.name ?? "",
        issueType: data.fields?.issuetype?.name ?? "",
        ...(data.fields?.parent?.key ? { parentKey: data.fields.parent.key } : {}),
        subtasks,
      };
    },
  };
}
