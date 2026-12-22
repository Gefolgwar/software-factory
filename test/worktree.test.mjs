import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  cleanupTicketWorktree,
  createTicketWorktree,
  formatCommitMessage,
  mergeTicketWorktree,
  resolveTargetBranch,
} from "../src/worktree.mjs";

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function createTempRepo(defaultBranch = "main") {
  const dir = mkdtempSync(path.join(tmpdir(), "sf-git-repo-"));
  git(dir, ["init", "-b", defaultBranch]);
  git(dir, ["config", "user.name", "Factory Test"]);
  git(dir, ["config", "user.email", "factory@example.com"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  writeFileSync(path.join(dir, "README.md"), "# Test Repo\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "chore: initial commit"]);
  return dir;
}

describe("worktree & git branch manager", () => {
  it("resolves feat branch from defaultBranch and keeps fix mode on current branch", async () => {
    const repoDir = createTempRepo("main");
    try {
      git(repoDir, ["checkout", "-b", "hotfix/existing"]);

      const fixResult = await resolveTargetBranch({
        cwd: repoDir,
        mode: "fix",
        defaultBranch: "main",
      });
      assert.equal(fixResult.mode, "fix");
      assert.equal(fixResult.branch, "hotfix/existing");
      assert.equal(fixResult.created, false);
      assert.equal(git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]), "hotfix/existing");

      const featResult = await resolveTargetBranch({
        cwd: repoDir,
        mode: "feat",
        slug: "Parallel Executor!",
        defaultBranch: "main",
        branchPattern: "feat/<slug>",
      });
      assert.equal(featResult.mode, "feat");
      assert.equal(featResult.branch, "feat/parallel-executor");
      assert.equal(featResult.created, true);
      assert.equal(git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]), "feat/parallel-executor");
      assert.equal(
        git(repoDir, ["rev-parse", "feat/parallel-executor"]),
        git(repoDir, ["rev-parse", "main"])
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("formats commit messages with dual-tracker references (#gh-issue, OP#<id>)", () => {
    assert.equal(
      formatCommitMessage({ title: "feat: add scheduler", issueNumber: 5, openProjectKey: "OP#12" }),
      "feat: add scheduler (#5, OP#12)"
    );
    assert.equal(
      formatCommitMessage({ title: "fix: handle conflict", issueNumber: "#7" }),
      "fix: handle conflict (#7)"
    );
    assert.equal(
      formatCommitMessage({ title: "chore: update config", openProjectKey: "OP#9" }),
      "chore: update config (OP#9)"
    );
  });

  it("creates an isolated temporary worktree, merges changes back with formatted commit, and cleans up", async () => {
    const repoDir = createTempRepo("main");
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-wt-base-"));
    try {
      const target = await resolveTargetBranch({
        cwd: repoDir,
        mode: "feat",
        slug: "worktree-slice",
        defaultBranch: "main",
      });

      const wt = await createTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        issueNumber: 5,
        tempBase,
      });

      assert.ok(wt.worktreePath.startsWith(tempBase));
      assert.equal(existsSync(wt.worktreePath), true);
      assert.equal(wt.branch, "ticket/5");
      assert.equal(git(wt.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]), "ticket/5");

      writeFileSync(path.join(wt.worktreePath, "feature.txt"), "hello world\n", "utf8");
      git(wt.worktreePath, ["add", "feature.txt"]);
      git(wt.worktreePath, ["commit", "-m", "wip: implement feature"]);

      const merged = await mergeTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        worktreePath: wt.worktreePath,
        worktreeBranch: wt.branch,
        title: "feat: implement feature",
        issueNumber: 5,
        openProjectKey: "OP#5",
      });

      assert.equal(merged.ok, true);
      assert.match(merged.commitSha, /^[0-9a-f]{7,40}$/);
      assert.equal(
        git(repoDir, ["log", "-1", "--pretty=%s", target.branch]),
        "feat: implement feature (#5, OP#5)"
      );
      assert.equal(readFileSync(path.join(repoDir, "feature.txt"), "utf8"), "hello world\n");

      await cleanupTicketWorktree({
        cwd: repoDir,
        worktreePath: wt.worktreePath,
        worktreeBranch: wt.branch,
      });

      assert.equal(existsSync(wt.worktreePath), false);
      const branchCheck = git(repoDir, ["branch", "--list", wt.branch]);
      assert.equal(branchCheck, "");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("detects merge conflicts cleanly and aborts merge without leaving target repo dirty", async () => {
    const repoDir = createTempRepo("main");
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-wt-conflict-"));
    try {
      const target = await resolveTargetBranch({
        cwd: repoDir,
        mode: "fix",
        defaultBranch: "main",
      });

      const wt1 = await createTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        issueNumber: 11,
        tempBase,
      });
      const wt2 = await createTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        issueNumber: 12,
        tempBase,
      });

      writeFileSync(path.join(wt1.worktreePath, "README.md"), "# Version A\n", "utf8");
      git(wt1.worktreePath, ["add", "README.md"]);
      git(wt1.worktreePath, ["commit", "-m", "ticket 11"]);

      writeFileSync(path.join(wt2.worktreePath, "README.md"), "# Version B\n", "utf8");
      git(wt2.worktreePath, ["add", "README.md"]);
      git(wt2.worktreePath, ["commit", "-m", "ticket 12"]);

      const merge1 = await mergeTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        worktreePath: wt1.worktreePath,
        worktreeBranch: wt1.branch,
        title: "fix: version A",
        issueNumber: 11,
        openProjectKey: "OP#11",
      });
      assert.equal(merge1.ok, true);

      const merge2 = await mergeTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        worktreePath: wt2.worktreePath,
        worktreeBranch: wt2.branch,
        title: "fix: version B",
        issueNumber: 12,
        openProjectKey: "OP#12",
      });
      assert.equal(merge2.ok, false);
      assert.equal(merge2.conflict, true);
      assert.ok(merge2.conflictFiles.includes("README.md"));
      assert.equal(git(repoDir, ["status", "--porcelain"]), "");

      await cleanupTicketWorktree({
        cwd: repoDir,
        worktreePath: wt1.worktreePath,
        worktreeBranch: wt1.branch,
      });
      await cleanupTicketWorktree({
        cwd: repoDir,
        worktreePath: wt2.worktreePath,
        worktreeBranch: wt2.branch,
      });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("recreates a stale ticket/<n> branch from targetBranch in createTicketWorktree", async () => {
    const repoDir = createTempRepo("main");
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-wt-stale-"));
    try {
      const target = await resolveTargetBranch({
        cwd: repoDir,
        mode: "feat",
        slug: "fresh-tip",
        defaultBranch: "main",
      });

      // Create stale ticket/77 at old commit
      git(repoDir, ["branch", "ticket/77", target.branch]);

      // Advance targetBranch to a newer commit
      writeFileSync(path.join(repoDir, "latest.txt"), "latest tip\n", "utf8");
      git(repoDir, ["add", "latest.txt"]);
      git(repoDir, ["commit", "-m", "feat: advance target"]);
      const expectedTip = git(repoDir, ["rev-parse", target.branch]);

      const wt = await createTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        issueNumber: 77,
        tempBase,
      });

      assert.equal(git(wt.worktreePath, ["rev-parse", "HEAD"]), expectedTip);
      assert.equal(existsSync(path.join(wt.worktreePath, "latest.txt")), true);

      await cleanupTicketWorktree({
        cwd: repoDir,
        worktreePath: wt.worktreePath,
        worktreeBranch: wt.branch,
      });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });

  it("verifies configured checks before and after merging when verify: true and rolls back on post-merge failure", async () => {
    const repoDir = createTempRepo("main");
    const tempBase = mkdtempSync(path.join(tmpdir(), "sf-wt-verify-"));
    try {
      const target = await resolveTargetBranch({
        cwd: repoDir,
        mode: "feat",
        slug: "verified-merge",
        defaultBranch: "main",
      });

      const wt = await createTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        issueNumber: 88,
        tempBase,
      });

      writeFileSync(path.join(wt.worktreePath, "ok.txt"), "pass\n", "utf8");

      const okMerge = await mergeTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        worktreePath: wt.worktreePath,
        worktreeBranch: wt.branch,
        title: "feat: verified change",
        issueNumber: 88,
        verify: true,
        checks: { test: "node -e \"process.exit(0)\"", lint: "node -e \"process.exit(0)\"" },
      });
      assert.equal(okMerge.ok, true);
      assert.match(okMerge.verification, /exit 0/);

      await cleanupTicketWorktree({
        cwd: repoDir,
        worktreePath: wt.worktreePath,
        worktreeBranch: wt.branch,
      });

      const beforeFailSha = git(repoDir, ["rev-parse", target.branch]);
      const wt2 = await createTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        issueNumber: 89,
        tempBase,
      });
      writeFileSync(path.join(wt2.worktreePath, "bad.txt"), "fail\n", "utf8");
      git(wt2.worktreePath, ["add", "bad.txt"]);
      git(wt2.worktreePath, ["commit", "-m", "bad change"]);

      // Pass pre-merge in worktree (bad.txt exists, ok.txt exists) but fail in target repo after merge if bad.txt exists
      const failMerge = await mergeTicketWorktree({
        cwd: repoDir,
        targetBranch: target.branch,
        worktreePath: wt2.worktreePath,
        worktreeBranch: wt2.branch,
        title: "feat: failing post-merge",
        issueNumber: 89,
        verify: true,
        checks: {
          test: `node -e "const p = process.cwd().toLowerCase(); process.exit(p.includes('sf-git-repo-') ? 1 : 0)"`,
        },
      });
      assert.equal(failMerge.ok, false);
      assert.match(failMerge.error, /Post-merge verification failed/);
      assert.equal(git(repoDir, ["rev-parse", target.branch]), beforeFailSha);
      assert.equal(existsSync(path.join(repoDir, "bad.txt")), false);

      await cleanupTicketWorktree({
        cwd: repoDir,
        worktreePath: wt2.worktreePath,
        worktreeBranch: wt2.branch,
      });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  });
});
