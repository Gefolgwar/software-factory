const REQUIRED_STATUSES = ["todo", "inProgress", "inReview", "done", "blocked"];

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1;
}

export function validateFactoryConfig(raw) {
  const errors = [];

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      valid: false,
      errors: [{ field: "$", message: "Config must be a JSON object." }],
    };
  }

  if (!raw.jira || typeof raw.jira !== "object" || Array.isArray(raw.jira)) {
    errors.push({ field: "jira", message: "jira must be an object." });
  } else {
    if (!isNonEmptyString(raw.jira.projectKey)) {
      errors.push({ field: "jira.projectKey", message: "jira.projectKey must be a non-empty string." });
    }
    if (!raw.jira.issueTypes || typeof raw.jira.issueTypes !== "object" || Array.isArray(raw.jira.issueTypes)) {
      errors.push({ field: "jira.issueTypes", message: "jira.issueTypes must be an object." });
    } else {
      if (!isNonEmptyString(raw.jira.issueTypes.parent)) {
        errors.push({ field: "jira.issueTypes.parent", message: "jira.issueTypes.parent must be a non-empty string." });
      }
      if (!isNonEmptyString(raw.jira.issueTypes.subTask)) {
        errors.push({ field: "jira.issueTypes.subTask", message: "jira.issueTypes.subTask must be a non-empty string." });
      }
    }
    if (!raw.jira.statuses || typeof raw.jira.statuses !== "object" || Array.isArray(raw.jira.statuses)) {
      errors.push({ field: "jira.statuses", message: "jira.statuses must be an object." });
    } else {
      for (const statusKey of REQUIRED_STATUSES) {
        if (!isNonEmptyString(raw.jira.statuses[statusKey])) {
          errors.push({
            field: `jira.statuses.${statusKey}`,
            message: `jira.statuses.${statusKey} must be a non-empty string.`,
          });
        }
      }
    }
  }

  if (!raw.git || typeof raw.git !== "object" || Array.isArray(raw.git)) {
    errors.push({ field: "git", message: "git must be an object." });
  } else {
    if (!isNonEmptyString(raw.git.defaultBranch)) {
      errors.push({ field: "git.defaultBranch", message: "git.defaultBranch must be a non-empty string." });
    }
    if (raw.git.branchPattern !== undefined && !isNonEmptyString(raw.git.branchPattern)) {
      errors.push({ field: "git.branchPattern", message: "git.branchPattern must be a non-empty string when provided." });
    }
  }

  if (!raw.checks || typeof raw.checks !== "object" || Array.isArray(raw.checks)) {
    errors.push({ field: "checks", message: "checks must be an object." });
  } else {
    if (!isNonEmptyString(raw.checks.test)) {
      errors.push({ field: "checks.test", message: "checks.test must be a non-empty string." });
    }
    if (!isNonEmptyString(raw.checks.lint)) {
      errors.push({ field: "checks.lint", message: "checks.lint must be a non-empty string." });
    }
    if (raw.checks.typecheck !== undefined && !isNonEmptyString(raw.checks.typecheck)) {
      errors.push({ field: "checks.typecheck", message: "checks.typecheck must be a non-empty string when provided." });
    }
  }

  const maxConcurrency = raw.maxConcurrency ?? 3;
  if (!isPositiveInteger(maxConcurrency)) {
    errors.push({ field: "maxConcurrency", message: "maxConcurrency must be a positive integer." });
  }

  const maxReworkPasses = raw.maxReworkPasses ?? 2;
  if (!isPositiveInteger(maxReworkPasses)) {
    errors.push({ field: "maxReworkPasses", message: "maxReworkPasses must be a positive integer." });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    config: {
      jira: {
        projectKey: raw.jira.projectKey.trim(),
        issueTypes: {
          parent: raw.jira.issueTypes.parent.trim(),
          subTask: raw.jira.issueTypes.subTask.trim(),
        },
        statuses: Object.fromEntries(
          REQUIRED_STATUSES.map((k) => [k, raw.jira.statuses[k].trim()])
        ),
      },
      git: {
        defaultBranch: raw.git.defaultBranch.trim(),
        branchPattern: (raw.git.branchPattern ?? "feat/<slug>").trim(),
      },
      checks: {
        test: raw.checks.test.trim(),
        lint: raw.checks.lint.trim(),
        ...(raw.checks.typecheck !== undefined ? { typecheck: raw.checks.typecheck.trim() } : {}),
      },
      maxConcurrency,
      maxReworkPasses,
    },
  };
}
