import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createNullJournal,
  createRunJournal,
  readRunEvents,
  resolveStateDir,
  safeEmit,
} from "../src/journal.mjs";

describe("factory journal", () => {
  it("writes append-only JSONL events with run base fields and reads them back in order", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-journal-"));
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    try {
      const journal = createRunJournal({
        runId: "sf-test-run",
        base: { project: "demo", mode: "feat" },
        dir,
        now,
      });
      await journal.emit({ stage: "preflight", state: "running", detail: "checking" });
      await journal.emit({
        stage: "execute",
        state: "running",
        task: { issueNumber: 12, title: "Ticket", opKey: "OP#7" },
        agent: { paneId: "w1:p1", harness: "opencode", model: null },
      });
      await safeEmit(journal, { stage: "done", state: "done" });

      const lines = readFileSync(journal.filePath, "utf8").trim().split("\n");
      assert.equal(lines.length, 3);
      const first = JSON.parse(lines[0]);
      assert.equal(first.runId, "sf-test-run");
      assert.equal(first.project, "demo");
      assert.equal(first.mode, "feat");
      assert.equal(first.stage, "preflight");
      assert.equal(first.ts, "2026-01-01T00:00:00.000Z");

      const events = await readRunEvents({ dir });
      assert.equal(events.length, 3);
      assert.deepEqual(
        events.map((e) => e.stage),
        ["preflight", "execute", "done"]
      );
      assert.equal(events[1].task.opKey, "OP#7");
      assert.equal(events[1].agent.paneId, "w1:p1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports disabled and null journals without writing files or throwing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sf-journal-null-"));
    try {
      const nullJournal = createNullJournal();
      assert.equal(nullJournal.enabled, false);
      assert.equal(nullJournal.filePath, null);
      await safeEmit(nullJournal, { stage: "preflight" });
      await safeEmit(undefined, { stage: "preflight" });
      await safeEmit({ emit: async () => { throw new Error("boom"); } }, { stage: "preflight" });

      const disabled = createRunJournal({ dir, enabled: false });
      await disabled.emit({ stage: "preflight" });
      assert.deepEqual(await readRunEvents({ dir }), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves the state directory from FACTORY_STATE_DIR or the user home fallback", () => {
    assert.equal(resolveStateDir({ FACTORY_STATE_DIR: "C:\\tmp\\sf" }), "C:\\tmp\\sf");
    assert.match(resolveStateDir({}), /\.software-factory$/);
  });
});
