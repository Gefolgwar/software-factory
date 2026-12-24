import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export function resolveStateDir(env = process.env) {
  const configured = String(env?.FACTORY_STATE_DIR ?? "").trim();
  return configured || path.join(homedir(), ".software-factory");
}

export function generateRunId(now = Date.now()) {
  return `sf-${now}-${randomUUID().slice(0, 8)}`;
}

export function createNullJournal() {
  return {
    runId: null,
    filePath: null,
    enabled: false,
    async emit() {},
  };
}

export function createRunJournal({
  runId,
  base = {},
  dir,
  env = process.env,
  enabled = true,
  now = () => new Date(),
} = {}) {
  const id = runId || generateRunId();
  const stateDir = dir || resolveStateDir(env);
  const filePath = path.join(stateDir, "runs", `${id}.jsonl`);
  let writeChain = Promise.resolve();

  async function emit(event = {}) {
    if (!enabled) return;
    const payload = {
      ts: now().toISOString(),
      runId: id,
      ...base,
      ...event,
    };
    const line = `${JSON.stringify(payload)}\n`;
    writeChain = writeChain
      .then(async () => {
        await mkdir(path.dirname(filePath), { recursive: true });
        await appendFile(filePath, line, "utf8");
      })
      .catch(() => {});
    return writeChain;
  }

  return {
    runId: id,
    stateDir,
    filePath,
    enabled,
    emit,
  };
}

export async function safeEmit(journal, event = {}) {
  if (!journal || typeof journal.emit !== "function") return;
  try {
    await journal.emit(event);
  } catch {
    // Live telemetry must never break the factory pipeline.
  }
}

export async function readRunEvents({ dir, env = process.env, limitRuns = 100 } = {}) {
  const stateDir = dir || resolveStateDir(env);
  const runsDir = path.join(stateDir, "runs");
  let names;
  try {
    names = await readdir(runsDir);
  } catch {
    return [];
  }

  const entries = await Promise.all(
    names
      .filter((name) => name.endsWith(".jsonl"))
      .map(async (name) => {
        const filePath = path.join(runsDir, name);
        try {
          const info = await stat(filePath);
          return { filePath, mtimeMs: info.mtimeMs };
        } catch {
          return null;
        }
      })
  );

  const files = entries
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, Math.max(1, limitRuns));

  const events = [];
  for (const file of files) {
    let text = "";
    try {
      text = await readFile(file.filePath, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        // Skip malformed telemetry lines.
      }
    }
  }

  return events.sort((a, b) => String(a.ts || "").localeCompare(String(b.ts || "")));
}
