import { refreshOpenProjectEnvOn401 } from "./shared.mjs";

function requireEnv(env) {
  const missing = ["OPENPROJECT_BASE_URL", "OPENPROJECT_API_TOKEN"].filter(
    (name) => typeof env[name] !== "string" || env[name].trim().length === 0
  );
  if (missing.length > 0) {
    throw new Error(`Missing OpenProject environment variable(s): ${missing.join(", ")}.`);
  }
  return {
    baseUrl: env.OPENPROJECT_BASE_URL.trim().replace(/\/+$/, ""),
    authHeader: `Basic ${Buffer.from(`apikey:${env.OPENPROJECT_API_TOKEN.trim()}`).toString("base64")}`,
  };
}

export function normalizeOpenProjectId(idOrKey) {
  const raw = String(idOrKey ?? "").trim();
  const match = raw.match(/^(?:OP#)?(\d+)$/i);
  if (!match) {
    throw new Error(`Invalid OpenProject work package identifier: "${idOrKey}".`);
  }
  return match[1];
}

export function formatOpenProjectKey(idOrKey) {
  return `OP#${normalizeOpenProjectId(idOrKey)}`;
}

export function toIsoDuration(timeSpent = "1m") {
  const raw = String(timeSpent ?? "").trim();
  if (!raw) return "PT1M";
  if (/^PT(?:\d+H)?(?:\d+M)?(?:\d+S)?$/i.test(raw) && raw.length > 2) {
    return raw.toUpperCase();
  }
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  for (const m of raw.matchAll(/(\d+)\s*([hms])/gi)) {
    const val = Number.parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    if (unit === "h") hours += val;
    else if (unit === "m") minutes += val;
    else if (unit === "s") seconds += val;
  }
  if (hours === 0 && minutes === 0 && seconds === 0) {
    if (/^\d+$/.test(raw)) {
      minutes = Number.parseInt(raw, 10);
    } else {
      throw new Error(`Unsupported duration format: "${timeSpent}".`);
    }
  }
  return `PT${hours ? `${hours}H` : ""}${minutes ? `${minutes}M` : ""}${seconds ? `${seconds}S` : ""}`;
}

function extractIdFromHref(href) {
  const match = String(href ?? "").match(/\/(\d+)(?:[?#].*)?$/);
  return match ? match[1] : null;
}

function extractGitHubIssueFromText(text) {
  const match = String(text ?? "").match(
    /GitHub:[^\n]*?(https?:\/\/[^\s)\]]+\/issues\/(\d+))/i
  );
  return match ? { number: Number(match[2]), url: match[1] } : null;
}

function extractGitHubIssueFromSubject(subject) {
  const match = String(subject ?? "").match(/^\s*\[#(\d+)\]/);
  return match ? { number: Number(match[1]), url: null } : null;
}

export function createOpenProjectClient({
  env = process.env,
  config,
  fetch: fetchFn = globalThis.fetch,
} = {}) {
  if (!config?.openproject?.project) {
    throw new Error("Valid config.openproject configuration is required.");
  }

  let { baseUrl, authHeader } = requireEnv(env);
  let cachedProject = null;
  let cachedTypes = null;
  let cachedStatuses = null;
  let cachedActivities = null;

  async function request(endpoint, { method = "GET", body } = {}, allowRefresh = true) {
    const response = await fetchFn(`${baseUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (response.status === 401 && allowRefresh && (await refreshOpenProjectEnvOn401({ env }))) {
      ({ baseUrl, authHeader } = requireEnv(env));
      return request(endpoint, { method, body }, false);
    }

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
          ? parsed.message || JSON.stringify(parsed)
          : rawText;
      throw new Error(
        `OpenProject API ${method} ${endpoint} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`
      );
    }

    return parsed;
  }

  async function resolveProject() {
    if (cachedProject) return cachedProject;
    const ref = String(config.openproject.project).trim();
    if (/^\d+$/.test(ref)) {
      const proj = await request(`/api/v3/projects/${ref}`);
      cachedProject = {
        id: String(proj.id ?? ref),
        identifier: proj.identifier ?? ref,
        name: proj.name ?? ref,
        href: proj._links?.self?.href || `/api/v3/projects/${proj.id ?? ref}`,
      };
      return cachedProject;
    }

    const filters = JSON.stringify([{ name_and_identifier: { operator: "=", values: [ref] } }]);
    const collection = await request(`/api/v3/projects?filters=${encodeURIComponent(filters)}`);
    const elements = Array.isArray(collection?._embedded?.elements) ? collection._embedded.elements : [];
    const wanted = ref.toLowerCase();
    const match =
      elements.find((p) => String(p?.identifier ?? "").toLowerCase() === wanted) ||
      elements.find((p) => String(p?.name ?? "").toLowerCase() === wanted) ||
      (elements.length === 1 ? elements[0] : null);

    if (!match) {
      throw new Error(`OpenProject project "${ref}" not found.`);
    }

    cachedProject = {
      id: String(match.id),
      identifier: match.identifier ?? ref,
      name: match.name ?? ref,
      href: match._links?.self?.href || `/api/v3/projects/${match.id}`,
    };
    return cachedProject;
  }

  async function resolveTypeHref(typeRef, fallbackTypeRef = null) {
    if (!cachedTypes) {
      const project = await resolveProject();
      const data = await request(`/api/v3/projects/${encodeURIComponent(project.id)}/types`);
      cachedTypes = Array.isArray(data?._embedded?.elements) ? data._embedded.elements : [];
    }
    const candidates = [typeRef, fallbackTypeRef]
      .map((ref) => String(ref ?? "").trim())
      .filter(Boolean);
    for (const wanted of candidates) {
      const wantedLower = wanted.toLowerCase();
      const match = cachedTypes.find(
        (t) =>
          String(t?.id ?? "") === wanted ||
          String(t?.name ?? "").trim().toLowerCase() === wantedLower
      );
      if (match) {
        return match._links?.self?.href || `/api/v3/types/${match.id}`;
      }
    }
    const available = cachedTypes.map((t) => t?.name).filter(Boolean).join(", ");
    throw new Error(
      `OpenProject type "${candidates[0] ?? ""}" not found in project${available ? ` (available: ${available})` : ""}.`
    );
  }

  async function resolveStatus(targetStatus) {
    const mapped = config.openproject.statuses?.[targetStatus] ?? targetStatus;
    if (!mapped) {
      throw new Error("targetStatus is required.");
    }
    if (!cachedStatuses) {
      const data = await request("/api/v3/statuses");
      cachedStatuses = Array.isArray(data?._embedded?.elements) ? data._embedded.elements : [];
    }
    const wanted = String(mapped).trim();
    const wantedLower = wanted.toLowerCase();
    const match = cachedStatuses.find(
      (s) =>
        String(s?.id ?? "") === wanted ||
        String(s?.name ?? "").trim().toLowerCase() === wantedLower
    );
    if (!match) {
      const available = cachedStatuses.map((s) => s?.name).filter(Boolean).join(", ");
      throw new Error(
        `OpenProject status "${mapped}" not found${available ? ` (available: ${available})` : ""}.`
      );
    }
    return {
      id: String(match.id),
      name: match.name ?? mapped,
      href: match._links?.self?.href || `/api/v3/statuses/${match.id}`,
    };
  }

  async function fetchTimeEntryActivities(workPackageId) {
    if (!cachedActivities) {
      const formBody = workPackageId
        ? { _links: { workPackage: { href: `/api/v3/work_packages/${workPackageId}` } } }
        : {};
      const form = await request("/api/v3/time_entries/form", { method: "POST", body: formBody });
      const allowed = form?._embedded?.schema?.activity?._embedded?.allowedValues;
      cachedActivities = {
        defaultHref: form?._embedded?.payload?._links?.activity?.href ?? null,
        allowed: Array.isArray(allowed) ? allowed : [],
      };
    }
    return cachedActivities;
  }

  async function resolveTimeEntryActivityHref(activityRef, workPackageId) {
    if (!activityRef) {
      try {
        const { defaultHref, allowed } = await fetchTimeEntryActivities(workPackageId);
        if (defaultHref) return defaultHref;
        const defaultActivity = allowed.find((a) => a?.default === true) || allowed[0];
        return defaultActivity ? (defaultActivity._links?.self?.href || `/api/v3/time_entries/activities/${defaultActivity.id}`) : null;
      } catch {
        return null;
      }
    }
    const { allowed } = await fetchTimeEntryActivities(workPackageId);
    const wanted = String(activityRef).trim();
    const wantedLower = wanted.toLowerCase();
    const match = allowed.find(
      (a) =>
        String(a?.id ?? "") === wanted ||
        String(a?.name ?? "").trim().toLowerCase() === wantedLower
    );
    if (!match) {
      const available = allowed.map((a) => a?.name).filter(Boolean).join(", ");
      throw new Error(
        `OpenProject time entry activity "${wanted}" not found${available ? ` (available: ${available})` : ""}.`
      );
    }
    return match._links?.self?.href || `/api/v3/time_entries/activities/${match.id}`;
  }

  async function createWorkPackage({ typeRef, fallbackTypeRef = null, summary, description = "", parentKey }) {
    const project = await resolveProject();
    const typeHref = await resolveTypeHref(typeRef, fallbackTypeRef);
    const parentId = parentKey ? normalizeOpenProjectId(parentKey) : null;

    const payload = {
      subject: summary,
      description: {
        format: "markdown",
        raw: String(description ?? ""),
      },
      _links: {
        project: { href: project.href },
        type: { href: typeHref },
        ...(parentId ? { parent: { href: `/api/v3/work_packages/${parentId}` } } : {}),
      },
    };

    const created = await request("/api/v3/work_packages", {
      method: "POST",
      body: payload,
    });

    const id = String(created.id);
    const key = formatOpenProjectKey(id);
    return {
      id,
      key,
      url: `${baseUrl}/work_packages/${id}`,
      ...(parentId ? { parentKey: formatOpenProjectKey(parentId) } : {}),
    };
  }

  return {
    createParentWorkPackage({ summary, description, type } = {}) {
      return createWorkPackage({
        typeRef: type || config.openproject.types.parent,
        fallbackTypeRef: type ? config.openproject.types.parent : null,
        summary,
        description,
      });
    },

    createSubTask({ parentKey, summary, description, type } = {}) {
      if (!parentKey) {
        throw new Error("parentKey is required to create an OpenProject child work package.");
      }
      return createWorkPackage({
        typeRef: type || config.openproject.types.subTask,
        fallbackTypeRef: type ? config.openproject.types.subTask : null,
        summary,
        description,
        parentKey,
      });
    },

    async updateWorkPackage(keyOrId, { summary, description, type } = {}) {
      if (!keyOrId) {
        throw new Error("work package key or id is required.");
      }
      const id = normalizeOpenProjectId(keyOrId);
      const key = formatOpenProjectKey(id);
      const current = await request(`/api/v3/work_packages/${encodeURIComponent(id)}`);
      const lockVersion = current?.lockVersion;
      if (typeof lockVersion !== "number") {
        throw new Error(`OpenProject work package ${key} did not return a numeric lockVersion.`);
      }
      const patch = { lockVersion };
      if (summary !== undefined) patch.subject = summary;
      if (description !== undefined) {
        patch.description = { format: "markdown", raw: String(description) };
      }
      if (type !== undefined) {
        const typeHref = await resolveTypeHref(type);
        patch._links = { type: { href: typeHref } };
      }
      const updated = await request(`/api/v3/work_packages/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: patch,
      });
      return {
        id,
        key,
        summary: updated?.subject ?? summary ?? current?.subject ?? "",
        type: updated?._links?.type?.title ?? current?._links?.type?.title ?? "",
      };
    },

    async transitionWorkPackage(keyOrId, targetStatus, { fallbackStatus } = {}) {
      if (!keyOrId) {
        throw new Error("work package key or id is required.");
      }
      const id = normalizeOpenProjectId(keyOrId);
      const key = formatOpenProjectKey(id);
      let status;
      try {
        status = await resolveStatus(targetStatus);
      } catch (err) {
        if (!fallbackStatus) throw err;
        status = await resolveStatus(fallbackStatus);
      }

      const current = await request(`/api/v3/work_packages/${encodeURIComponent(id)}`);
      const lockVersion = current?.lockVersion;
      if (typeof lockVersion !== "number") {
        throw new Error(`OpenProject work package ${key} did not return a numeric lockVersion.`);
      }

      const updated = await request(`/api/v3/work_packages/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: {
          lockVersion,
          _links: {
            status: { href: status.href },
          },
        },
      });

      return {
        key,
        id,
        statusId: status.id,
        status: updated?._links?.status?.title ?? status.name,
      };
    },

    async addComment(keyOrId, bodyText) {
      if (!keyOrId) throw new Error("work package key or id is required.");
      const id = normalizeOpenProjectId(keyOrId);
      const key = formatOpenProjectKey(id);
      const created = await request(`/api/v3/work_packages/${encodeURIComponent(id)}/activities`, {
        method: "POST",
        body: {
          comment: { raw: String(bodyText ?? "") },
        },
      });
      return { id: created?.id ?? null, key };
    },

    async addWorklog(keyOrId, { timeSpent = "1m", comment = "", spentOn } = {}) {
      if (!keyOrId) throw new Error("work package key or id is required.");
      const id = normalizeOpenProjectId(keyOrId);
      const key = formatOpenProjectKey(id);
      const hours = toIsoDuration(timeSpent);
      const resolvedDate = spentOn || new Date().toISOString().slice(0, 10);
      const activityHref = await resolveTimeEntryActivityHref(config.openproject.timeEntryActivity, id);

      const payload = {
        spentOn: resolvedDate,
        hours,
        ...(comment ? { comment: { format: "plain", raw: String(comment) } } : {}),
        _links: {
          workPackage: { href: `/api/v3/work_packages/${id}` },
          ...(activityHref ? { activity: { href: activityHref } } : {}),
        },
      };

      const created = await request("/api/v3/time_entries", {
        method: "POST",
        body: payload,
      });

      return {
        id: created?.id ?? null,
        key,
        hours: created?.hours ?? hours,
        spentOn: created?.spentOn ?? resolvedDate,
      };
    },

    async linkGitHubUrl(keyOrId, { url, title } = {}) {
      if (!keyOrId) throw new Error("work package key or id is required.");
      if (!url) throw new Error("url is required.");
      const id = normalizeOpenProjectId(keyOrId);
      const key = formatOpenProjectKey(id);
      const label = title ? `[${title}](${url})` : url;
      const created = await request(`/api/v3/work_packages/${encodeURIComponent(id)}/activities`, {
        method: "POST",
        body: {
          comment: { raw: `GitHub: ${label}` },
        },
      });
      return { id: created?.id ?? null, key, url };
    },

    async addRelation(fromKeyOrId, { toKeyOrId, type = "blocked", description } = {}) {
      if (!fromKeyOrId) throw new Error("fromKeyOrId is required.");
      if (!toKeyOrId) throw new Error("toKeyOrId is required.");
      const fromId = normalizeOpenProjectId(fromKeyOrId);
      const toId = normalizeOpenProjectId(toKeyOrId);
      const created = await request(`/api/v3/work_packages/${encodeURIComponent(fromId)}/relations`, {
        method: "POST",
        body: {
          type,
          ...(description ? { description } : {}),
          _links: {
            to: { href: `/api/v3/work_packages/${toId}` },
          },
        },
      });
      return {
        id: created?.id ?? null,
        type: created?.type ?? type,
        fromKey: formatOpenProjectKey(fromId),
        toKey: formatOpenProjectKey(toId),
      };
    },

    async listWorkPackages({ query, status, parentKey, pageSize = 50 } = {}) {
      const project = await resolveProject();
      const filters = [];
      const queryText = String(query ?? "").trim();
      if (queryText) {
        filters.push({ subject: { operator: "~", values: [queryText] } });
      }
      const statusRef = String(status ?? "").trim();
      if (statusRef) {
        const resolved = await resolveStatus(statusRef);
        filters.push({ status: { operator: "=", values: [resolved.id] } });
      }
      if (parentKey) {
        const parentId = normalizeOpenProjectId(parentKey);
        filters.push({ parent: { operator: "=", values: [parentId] } });
      }
      const numericPageSize = Number(pageSize);
      const effectivePageSize =
        Number.isFinite(numericPageSize) && numericPageSize > 0
          ? Math.floor(numericPageSize)
          : 50;
      const params = [`pageSize=${effectivePageSize}`];
      if (filters.length > 0) {
        params.push(`filters=${encodeURIComponent(JSON.stringify(filters))}`);
      }
      const data = await request(
        `/api/v3/projects/${encodeURIComponent(project.id)}/work_packages?${params.join("&")}`
      );
      const elements = Array.isArray(data?._embedded?.elements) ? data._embedded.elements : [];

      return Promise.all(
        elements.map(async (wp) => {
          const id = String(wp.id);
          let ghIssue = extractGitHubIssueFromText(wp.description?.raw);
          if (!ghIssue) {
            try {
              const activities = await request(
                `/api/v3/work_packages/${encodeURIComponent(id)}/activities`
              );
              for (const activity of activities?._embedded?.elements ?? []) {
                ghIssue = extractGitHubIssueFromText(activity?.comment?.raw);
                if (ghIssue) break;
              }
            } catch {
              ghIssue = null;
            }
          }
          if (!ghIssue) {
            ghIssue = extractGitHubIssueFromSubject(wp.subject);
          }
          const parentId = extractIdFromHref(wp?._links?.parent?.href);
          return {
            id,
            key: formatOpenProjectKey(id),
            url: `${baseUrl}/work_packages/${id}`,
            summary: wp.subject ?? "",
            status: wp?._links?.status?.title ?? "",
            type: wp?._links?.type?.title ?? "",
            parentKey: parentId ? formatOpenProjectKey(parentId) : null,
            updatedAt: wp.updatedAt ?? null,
            ghIssue,
          };
        })
      );
    },

    async getWorkPackage(keyOrId) {
      if (!keyOrId) throw new Error("work package key or id is required.");
      const id = normalizeOpenProjectId(keyOrId);
      const data = await request(`/api/v3/work_packages/${encodeURIComponent(id)}`);
      const resolvedId = String(data?.id ?? id);
      const key = formatOpenProjectKey(resolvedId);
      const parentId = extractIdFromHref(data?._links?.parent?.href);
      const childLinks = Array.isArray(data?._links?.children) ? data._links.children : [];
      const subtasks = childLinks
        .map((child) => {
          const childId = extractIdFromHref(child?.href);
          if (!childId) return null;
          return {
            id: childId,
            key: formatOpenProjectKey(childId),
            summary: child?.title ?? "",
          };
        })
        .filter(Boolean);

      return {
        id: resolvedId,
        key,
        url: `${baseUrl}/work_packages/${resolvedId}`,
        summary: data?.subject ?? "",
        status: data?._links?.status?.title ?? "",
        type: data?._links?.type?.title ?? "",
        lockVersion: data?.lockVersion,
        ...(parentId ? { parentKey: formatOpenProjectKey(parentId) } : {}),
        subtasks,
      };
    },
  };
}
