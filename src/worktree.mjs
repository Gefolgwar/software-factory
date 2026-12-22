import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultExec, loadConfig, runConfiguredChecks } from "./shared.mjs";

async function runGit(exec, cwd, args, env) {
  const res = await exec("git", args, { cwd, env });
  if (res.exitCode !== 0) {
    throw new Error((res.stderr || res.stdout || `git ${args[0]} failed`).trim());
  }
  return (res.stdout ?? "").trim();
}

export function slugify(text) {
  const normalized = String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) {
    throw new Error("slug must contain alphanumeric characters.");
  }
  return normalized;
}

export function formatCommitMessage({ title, issueNumber, openProjectKey } = {}) {
  const baseTitle = String(title ?? "").trim();
  if (!baseTitle) {
    throw new Error("Commit title is required.");
  }
  const refs = [];
  if (issueNumber !== undefined && issueNumber !== null && String(issueNumber).trim() !== "") {
    const raw = String(issueNumber).trim();
    refs.push(raw.startsWith("#") ? raw : `#${raw}`);
  }
  if (openProjectKey && String(openProjectKey).trim() !== "") {
    refs.push(String(openProjectKey).trim());
  }
  return refs.length > 0 ? `${baseTitle} (${refs.join(", ")})` : baseTitle;
}

export async function resolveTargetBranch({
  cwd = process.cwd(),
  mode,
  slug,
  defaultBranch = "main",
  branchPattern = "feat/<slug>",
  exec = defaultExec,
  env = process.env,
} = {}) {
  if (mode !== "feat" && mode !== "fix") {
    throw new Error(`Invalid mode "${mode}". Expected "feat" or "fix".`);
  }

  if (mode === "fix") {
    const current = await runGit(exec, cwd, ["rev-parse", "--abbrev-ref", "HEAD"], env);
    if (!current || current === "HEAD") {
      throw new Error("Detached HEAD is not supported in fix mode; checkout a branch first.");
    }
    return { mode: "fix", branch: current, created: false };
  }

  const cleanSlug = slugify(slug);
  const targetBranch = branchPattern.includes("<slug>")
    ? branchPattern.replace("<slug>", cleanSlug)
    : `feat/${cleanSlug}`;

  const exists = await exec("git", ["rev-parse", "--verify", `refs/heads/${targetBranch}`], { cwd, env });
  if (exists.exitCode === 0) {
    await runGit(exec, cwd, ["checkout", targetBranch], env);
    return { mode: "feat", branch: targetBranch, created: false };
  }

  await runGit(exec, cwd, ["checkout", "-b", targetBranch, defaultBranch], env);
  return { mode: "feat", branch: targetBranch, created: true };
}

export async function createTicketWorktree({
  cwd = process.cwd(),
  targetBranch,
  issueNumber,
  tempBase = path.join(tmpdir(), "sf-worktrees"),
  exec = defaultExec,
  env = process.env,
} = {}) {
  if (!targetBranch) {
    throw new Error("targetBranch is required.");
  }
  if (!issueNumber) {
    throw new Error("issueNumber is required.");
  }

  await mkdir(tempBase, { recursive: true });
  const worktreePath = path.join(tempBase, `ticket-${issueNumber}-${randomUUID().slice(0, 6)}`);
  const branch = `ticket/${issueNumber}`;

  const existing = await exec("git", ["rev-parse", "--verify", `refs/heads/${branch}`], { cwd, env });
  if (existing.exitCode === 0) {
    await exec("git", ["worktree", "prune"], { cwd, env });
    await runGit(exec, cwd, ["branch", "-D", branch], env);
  }
  await runGit(exec, cwd, ["worktree", "add", "-b", branch, worktreePath, targetBranch], env);

  return {
    issueNumber: Number(issueNumber),
    branch,
    worktreePath,
    targetBranch,
  };
}

export async function mergeTicketWorktree({
  cwd = process.cwd(),
  targetBranch,
  worktreePath,
  worktreeBranch,
  title,
  issueNumber,
  openProjectKey,
  verify = false,
  checks,
  exec = defaultExec,
  env = process.env,
} = {}) {
  if (!targetBranch) {
    throw new Error("targetBranch is required.");
  }
  if (!worktreeBranch) {
    throw new Error("worktreeBranch is required.");
  }

  const resolvedChecks = verify ? (checks ?? (await loadConfig(cwd)).checks) : null;

  if (worktreePath) {
    if (resolvedChecks) {
      const preChecks = await runConfiguredChecks(resolvedChecks, worktreePath, env);
      if (!preChecks.ok) {
        const failed = preChecks.results.find((r) => !r.ok);
        return {
          ok: false,
          conflict: false,
          error: `Pre-merge verification failed (${failed.command}): ${failed.output}`,
        };
      }
    }

    const wtStatus = await runGit(exec, worktreePath, ["status", "--porcelain"], env);
    if (wtStatus.length > 0) {
      await runGit(exec, worktreePath, ["add", "-A"], env);
      const wipMessage = formatCommitMessage({
        title: title || `ticket #${issueNumber ?? ""}`.trim(),
        issueNumber,
        openProjectKey,
      });
      await runGit(exec, worktreePath, ["commit", "-m", wipMessage], env);
    }
  }

  await runGit(exec, cwd, ["checkout", targetBranch], env);
  const preMergeSha = resolvedChecks ? await runGit(exec, cwd, ["rev-parse", targetBranch], env) : null;
  const message = formatCommitMessage({
    title: title || `chore: integrate ticket #${issueNumber ?? ""}`.trim(),
    issueNumber,
    openProjectKey,
  });

  const mergeRes = await exec(
    "git",
    ["merge", "--no-ff", worktreeBranch, "-m", message],
    { cwd, env }
  );

  if (mergeRes.exitCode !== 0) {
    const conflictOut = await exec("git", ["diff", "--name-only", "--diff-filter=U"], { cwd, env });
    const conflictFiles = (conflictOut.stdout ?? "")
      .split(/\r?\n/)
      .map((f) => f.trim())
      .filter(Boolean);

    await exec("git", ["merge", "--abort"], { cwd, env });
    return {
      ok: false,
      conflict: conflictFiles.length > 0 || /CONFLICT/i.test(mergeRes.stdout + mergeRes.stderr),
      conflictFiles,
      error: (mergeRes.stderr || mergeRes.stdout || "git merge failed").trim(),
    };
  }

  let verification = null;
  if (resolvedChecks) {
    const postChecks = await runConfiguredChecks(resolvedChecks, cwd, env);
    if (!postChecks.ok) {
      if (preMergeSha) {
        await exec("git", ["reset", "--hard", preMergeSha], { cwd, env });
      }
      const failed = postChecks.results.find((r) => !r.ok);
      return {
        ok: false,
        conflict: false,
        error: `Post-merge verification failed (${failed.command}): ${failed.output}`,
      };
    }
    verification = postChecks.results.map((r) => `\`${r.command}\` (exit 0)`).join(", ");
  }

  const commitSha = await runGit(exec, cwd, ["rev-parse", "HEAD"], env);
  return {
    ok: true,
    conflict: false,
    targetBranch,
    commitSha,
    message,
    ...(verification ? { verification } : {}),
  };
}

export async function cleanupTicketWorktree({
  cwd = process.cwd(),
  worktreePath,
  worktreeBranch,
  exec = defaultExec,
  env = process.env,
} = {}) {
  if (worktreePath) {
    const removeRes = await exec("git", ["worktree", "remove", "--force", worktreePath], { cwd, env });
    if (removeRes.exitCode !== 0) {
      await rm(worktreePath, { recursive: true, force: true }).catch(() => {});
      await exec("git", ["worktree", "prune"], { cwd, env });
    }
  }
  if (worktreeBranch) {
    await exec("git", ["branch", "-D", worktreeBranch], { cwd, env });
  }
  return { ok: true, worktreePath, worktreeBranch };
}
