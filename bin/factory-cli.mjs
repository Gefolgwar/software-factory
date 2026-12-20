#!/usr/bin/env node

import { parseArgs } from "node:util";
import { runPreflight } from "../src/preflight.mjs";

function writeJson(payload, exitCode = 0) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  process.exitCode = exitCode;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);

  if (command === "preflight") {
    const { values } = parseArgs({
      args: rest,
      options: {
        cwd: { type: "string" },
      },
      strict: true,
    });

    const result = await runPreflight({
      cwd: values.cwd || process.cwd(),
    });
    writeJson(result, result.ok ? 0 : 1);
    return;
  }

  writeJson(
    {
      ok: false,
      error: command ? `Unknown command: ${command}` : "Missing command. Expected: preflight",
    },
    1
  );
}

main().catch((err) => {
  writeJson({ ok: false, error: err?.message ?? String(err) }, 1);
});
