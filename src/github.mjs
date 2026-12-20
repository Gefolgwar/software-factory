import { execFile } from "node:child_process";

function defaultExec(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        ...(options.input !== undefined ? {} : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode = typeof error.code === "number" ? error.code : 1;
          resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
          return;
        }
        resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
      }
    );
  });
}

function defaultExecWithInput(cmd, args, options = {}) {
  if (options.input === undefined) {
    return defaultExec(cmd, args, options);
  }
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd: options.cwd, env: options.env, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode = typeof error.code === "number" ? error.code : 1;
          resolve({ exitCode, stdout: stdout ?? "", stderr: stderr || error.message });
          return;
        }
        resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
      }
    );
    child.stdin.end(options.input);
  });
}

export function createGitHubClient({
  repo,
  cwd = process.cwd(),
  env = process.env,
  exec = defaultExecWithInput,
} = {}) {
  let cachedRepo = repo ?? null;

  async function runGh(args, input) {
    const res = await exec("gh", args, { cwd, env, ...(input !== undefined ? { input } : {}) });
    if (res.exitCode !== 0) {
      throw new Error((res.stderr || res.stdout || `gh ${args[0]} failed`).trim());
    }
    return res.stdout;
  }

  async function runGhJson(args, input) {
    const out = await runGh(args, input);
    const trimmed = out.trim();
    return trimmed ? JSON.parse(trimmed) : null;
  }

  async function resolveRepo() {
    if (cachedRepo) return cachedRepo;
    const data = await runGhJson(["repo", "view", "--json", "nameWithOwner"]);
    if (!data?.nameWithOwner) {
      throw new Error("Unable to determine GitHub repository (pass --repo owner/name).");
    }
    cachedRepo = data.nameWithOwner;
    return cachedRepo;
  }

  async function apiJson(endpoint, { method = "GET", body } = {}) {
    const args = ["api", endpoint, "-X", method, "-H", "Accept: application/vnd.github+json"];
    if (body !== undefined) {
      args.push("--input", "-");
      return runGhJson(args, JSON.stringify(body));
    }
    return runGhJson(args);
  }

  async function getIssue(issueNumber) {
    const slug = await resolveRepo();
    return apiJson(`repos/${slug}/issues/${Number(issueNumber)}`);
  }

  async function createIssue({ title, body = "", labels = [] } = {}) {
    if (!title) throw new Error("title is required.");
    const slug = await resolveRepo();
    const created = await apiJson(`repos/${slug}/issues`, {
      method: "POST",
      body: {
        title,
        body,
        ...(labels.length > 0 ? { labels } : {}),
      },
    });
    return {
      id: created.id,
      number: created.number,
      title: created.title,
      url: created.html_url,
    };
  }

  async function createSubIssue({ parentNumber, title, body = "", labels = [] } = {}) {
    if (!parentNumber) throw new Error("parentNumber is required.");
    const slug = await resolveRepo();
    const created = await createIssue({ title, body, labels });
    await apiJson(`repos/${slug}/issues/${Number(parentNumber)}/sub_issues`, {
      method: "POST",
      body: { sub_issue_id: created.id },
    });
    return {
      ...created,
      parentNumber: Number(parentNumber),
    };
  }

  async function addBlockedBy(issueNumber, blockerNumber) {
    if (!issueNumber || !blockerNumber) {
      throw new Error("issueNumber and blockerNumber are required.");
    }
    const slug = await resolveRepo();
    const blocker = await getIssue(blockerNumber);
    await apiJson(`repos/${slug}/issues/${Number(issueNumber)}/dependencies/blocked_by`, {
      method: "POST",
      body: { issue_id: blocker.id },
    });
    return {
      issueNumber: Number(issueNumber),
      blockedByNumber: Number(blockerNumber),
      blockedById: blocker.id,
    };
  }

  return {
    resolveRepo,
    getIssue,
    createIssue,
    createSubIssue,
    addBlockedBy,

    async listSubIssues(parentNumber) {
      if (!parentNumber) throw new Error("parentNumber is required.");
      const slug = await resolveRepo();
      const items = await apiJson(`repos/${slug}/issues/${Number(parentNumber)}/sub_issues?per_page=100`);
      return Array.isArray(items) ? items : [];
    },

    async listBlockedBy(issueNumber) {
      if (!issueNumber) throw new Error("issueNumber is required.");
      const slug = await resolveRepo();
      const items = await apiJson(`repos/${slug}/issues/${Number(issueNumber)}/dependencies/blocked_by`);
      return Array.isArray(items) ? items : [];
    },

    async getSpecTree(parentNumber) {
      const spec = await getIssue(parentNumber);
      const rawSubs = await this.listSubIssues(parentNumber);

      const subIssues = await Promise.all(
        rawSubs.map(async (sub) => {
          const labels = (sub.labels || []).map((l) => (typeof l === "string" ? l : l.name)).filter(Boolean);
          let openBlockers = [];
          if (sub.state === "open") {
            const blockers = await this.listBlockedBy(sub.number);
            openBlockers = blockers.filter((b) => b.state !== "closed").map((b) => b.number);
          }
          return {
            id: sub.id,
            number: sub.number,
            title: sub.title,
            body: sub.body || "",
            state: sub.state,
            url: sub.html_url,
            labels,
            openBlockers,
          };
        })
      );

      const frontier = subIssues.filter((s) => s.state === "open" && s.openBlockers.length === 0);

      return {
        spec: {
          id: spec.id,
          number: spec.number,
          title: spec.title,
          state: spec.state,
          url: spec.html_url,
          labels: (spec.labels || []).map((l) => (typeof l === "string" ? l : l.name)).filter(Boolean),
        },
        subIssues,
        frontier,
      };
    },

    async getFrontier(parentNumber, { excludeLabels = [] } = {}) {
      const tree = await this.getSpecTree(parentNumber);
      if (!excludeLabels.length) {
        return tree.frontier;
      }
      const excluded = new Set(excludeLabels);
      return tree.frontier.filter((issue) => !issue.labels.some((l) => excluded.has(l)));
    },

    async addLabels(issueNumber, labels = []) {
      if (!issueNumber) throw new Error("issueNumber is required.");
      const slug = await resolveRepo();
      const updated = await apiJson(`repos/${slug}/issues/${Number(issueNumber)}/labels`, {
        method: "POST",
        body: { labels },
      });
      return {
        issueNumber: Number(issueNumber),
        labels: Array.isArray(updated) ? updated.map((l) => l.name) : labels,
      };
    },

    async listComments(issueNumber) {
      if (!issueNumber) throw new Error("issueNumber is required.");
      const slug = await resolveRepo();
      const items = await apiJson(`repos/${slug}/issues/${Number(issueNumber)}/comments`);
      return Array.isArray(items) ? items : [];
    },

    async removeLabel(issueNumber, label) {
      if (!issueNumber) throw new Error("issueNumber is required.");
      if (!label) throw new Error("label is required.");
      const slug = await resolveRepo();
      await apiJson(`repos/${slug}/issues/${Number(issueNumber)}/labels/${encodeURIComponent(label)}`, {
        method: "DELETE",
      });
      return { issueNumber: Number(issueNumber), removed: label };
    },

    async addComment(issueNumber, body) {
      if (!issueNumber) throw new Error("issueNumber is required.");
      const slug = await resolveRepo();
      const created = await apiJson(`repos/${slug}/issues/${Number(issueNumber)}/comments`, {
        method: "POST",
        body: { body },
      });
      return {
        id: created.id,
        issueNumber: Number(issueNumber),
        url: created.html_url,
      };
    },

    async createPullRequest({ title, head, base, body = "" } = {}) {
      if (!title) throw new Error("title is required.");
      if (!head) throw new Error("head is required.");
      if (!base) throw new Error("base is required.");
      const slug = await resolveRepo();
      const created = await apiJson(`repos/${slug}/pulls`, {
        method: "POST",
        body: { title, head, base, body },
      });
      return {
        number: created.number,
        title: created.title ?? title,
        url: created.html_url,
      };
    },

    async closeIssue(issueNumber, { comment } = {}) {
      if (!issueNumber) throw new Error("issueNumber is required.");
      const slug = await resolveRepo();
      if (comment) {
        await this.addComment(issueNumber, comment);
      }
      const closed = await apiJson(`repos/${slug}/issues/${Number(issueNumber)}`, {
        method: "PATCH",
        body: { state: "closed" },
      });
      return {
        number: closed.number,
        state: closed.state,
        url: closed.html_url,
      };
    },
  };
}
