const REQUIRED_STATUSES = ["todo", "inProgress", "inReview", "done", "blocked"];

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonEmptyProjectRef(value) {
  return isNonEmptyString(value) || isPositiveInteger(value);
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

  if (!raw.openproject || typeof raw.openproject !== "object" || Array.isArray(raw.openproject)) {
    errors.push({ field: "openproject", message: "openproject must be an object." });
  } else {
    if (!isNonEmptyProjectRef(raw.openproject.project)) {
      errors.push({
        field: "openproject.project",
        message: "openproject.project must be a non-empty string or positive integer.",
      });
    }
    if (
      !raw.openproject.types ||
      typeof raw.openproject.types !== "object" ||
      Array.isArray(raw.openproject.types)
    ) {
      errors.push({ field: "openproject.types", message: "openproject.types must be an object." });
    } else {
      if (!isNonEmptyProjectRef(raw.openproject.types.parent)) {
        errors.push({
          field: "openproject.types.parent",
          message: "openproject.types.parent must be a non-empty string or positive integer.",
        });
      }
      if (!isNonEmptyProjectRef(raw.openproject.types.subTask)) {
        errors.push({
          field: "openproject.types.subTask",
          message: "openproject.types.subTask must be a non-empty string or positive integer.",
        });
      }
    }
    if (
      !raw.openproject.statuses ||
      typeof raw.openproject.statuses !== "object" ||
      Array.isArray(raw.openproject.statuses)
    ) {
      errors.push({ field: "openproject.statuses", message: "openproject.statuses must be an object." });
    } else {
      for (const statusKey of REQUIRED_STATUSES) {
        if (!isNonEmptyProjectRef(raw.openproject.statuses[statusKey])) {
          errors.push({
            field: `openproject.statuses.${statusKey}`,
            message: `openproject.statuses.${statusKey} must be a non-empty string or positive integer.`,
          });
        }
      }
      if (
        raw.openproject.statuses.archived !== undefined &&
        !isNonEmptyProjectRef(raw.openproject.statuses.archived)
      ) {
        errors.push({
          field: "openproject.statuses.archived",
          message: "openproject.statuses.archived must be a non-empty string or positive integer when provided.",
        });
      }
    }
    if (
      raw.openproject.timeEntryActivity !== undefined &&
      !isNonEmptyProjectRef(raw.openproject.timeEntryActivity)
    ) {
      errors.push({
        field: "openproject.timeEntryActivity",
        message: "openproject.timeEntryActivity must be a non-empty string or positive integer when provided.",
      });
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

  let worktree = true;
  if (raw.worktree !== undefined) {
    if (typeof raw.worktree !== "boolean") {
      errors.push({ field: "worktree", message: "worktree must be a boolean when provided." });
    } else {
      worktree = raw.worktree;
    }
  }

  const maxConcurrency = raw.maxConcurrency ?? (worktree === false ? 1 : 3);
  if (!isPositiveInteger(maxConcurrency)) {
    errors.push({ field: "maxConcurrency", message: "maxConcurrency must be a positive integer." });
  } else if (worktree === false && maxConcurrency > 1) {
    errors.push({ field: "maxConcurrency", message: "maxConcurrency cannot exceed 1 when worktree is false." });
  }

  const maxReworkPasses = raw.maxReworkPasses ?? 2;
  if (!isPositiveInteger(maxReworkPasses)) {
    errors.push({ field: "maxReworkPasses", message: "maxReworkPasses must be a positive integer." });
  }

  let herdr;
  if (raw.herdr !== undefined) {
    if (raw.herdr === null || typeof raw.herdr !== "object" || Array.isArray(raw.herdr)) {
      errors.push({ field: "herdr", message: "herdr must be an object when provided." });
    } else {
      if (raw.herdr.poolOnly !== undefined && typeof raw.herdr.poolOnly !== "boolean") {
        errors.push({ field: "herdr.poolOnly", message: "herdr.poolOnly must be a boolean when provided." });
      }
      herdr = {
        poolOnly: Boolean(raw.herdr.poolOnly),
      };
    }
  }

  let projectSkills;
  if (raw.skills !== undefined) {
    if (!Array.isArray(raw.skills) || raw.skills.some((s) => !isNonEmptyString(s))) {
      errors.push({ field: "skills", message: "skills must be an array of non-empty strings when provided." });
    } else {
      projectSkills = raw.skills.map((s) => s.trim());
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    config: {
      openproject: {
        project: String(raw.openproject.project).trim(),
        types: {
          parent: String(raw.openproject.types.parent).trim(),
          subTask: String(raw.openproject.types.subTask).trim(),
        },
        statuses: {
          ...Object.fromEntries(
            REQUIRED_STATUSES.map((k) => [k, String(raw.openproject.statuses[k]).trim()])
          ),
          ...(raw.openproject.statuses.archived !== undefined
            ? { archived: String(raw.openproject.statuses.archived).trim() }
            : {}),
        },
        ...(raw.openproject.timeEntryActivity !== undefined
          ? { timeEntryActivity: String(raw.openproject.timeEntryActivity).trim() }
          : {}),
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
      ...(herdr ? { herdr } : {}),
      ...(projectSkills ? { skills: projectSkills } : {}),
      worktree,
      maxConcurrency,
      maxReworkPasses,
    },
  };
}
