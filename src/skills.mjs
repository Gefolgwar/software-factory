import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function parseSkillFrontmatter(markdown) {
  const text = String(markdown ?? "");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return { name: "", description: "" };
  }
  const block = match[1];
  let name = "";
  let description = "";
  for (const line of block.split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim().toLowerCase();
    const val = kv[2].trim().replace(/^["']|["']$/g, "");
    if (key === "name") name = val;
    if (key === "description") description = val;
  }
  return { name, description };
}

async function scanSkillsDirectory(dirPath, scope) {
  if (!dirPath || !existsSync(dirPath)) {
    return [];
  }
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const results = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillDir = path.join(dirPath, entry.name);
    const skillFile = path.join(skillDir, "SKILL.md");
    if (!existsSync(skillFile)) continue;
    const content = await readFile(skillFile, "utf8");
    const meta = parseSkillFrontmatter(content);
    results.push({
      name: meta.name || entry.name,
      description: meta.description || "",
      scope,
      path: skillFile,
      dir: skillDir,
    });
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

export async function discoverSkills({
  packageRoot = DEFAULT_PACKAGE_ROOT,
  projectName,
  cwd,
} = {}) {
  const resolvedProject = projectName || (cwd ? path.basename(path.resolve(cwd)) : "");
  const globalDir = path.join(packageRoot, "skills");
  const centralProjectDir = resolvedProject
    ? path.join(packageRoot, "project-skills", resolvedProject)
    : null;
  const repoLocalDir = cwd ? path.join(cwd, ".agents", "skills") : null;

  const [globalSkills, centralProjectSkills, repoLocalSkills] = await Promise.all([
    scanSkillsDirectory(globalDir, "global"),
    scanSkillsDirectory(centralProjectDir, "project"),
    scanSkillsDirectory(repoLocalDir, "project"),
  ]);

  const byName = new Map();
  for (const skill of globalSkills) {
    byName.set(skill.name, skill);
  }
  for (const skill of repoLocalSkills) {
    byName.set(skill.name, skill);
  }
  for (const skill of centralProjectSkills) {
    byName.set(skill.name, skill);
  }

  const all = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    packageRoot,
    projectName: resolvedProject || null,
    global: globalSkills,
    project: all.filter((s) => s.scope === "project"),
    all,
  };
}

function tokenize(text) {
  return new Set(
    String(text ?? "")
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter((tok) => tok.length >= 3)
  );
}

export function selectRelevantSkills(skillsCatalog, { text = "", defaults = [], explicit = [] } = {}) {
  const all = Array.isArray(skillsCatalog) ? skillsCatalog : (skillsCatalog?.all || []);
  const selected = new Map();
  const byName = new Map(all.map((s) => [s.name.toLowerCase(), s]));

  for (const name of [...defaults, ...explicit]) {
    const match = byName.get(String(name).trim().toLowerCase());
    if (match) selected.set(match.name, match);
  }

  const textLower = String(text ?? "").toLowerCase();
  const tokens = tokenize(textLower);

  for (const skill of all) {
    if (skill.name === "factory") continue;
    if (selected.has(skill.name)) continue;

    const nameLower = skill.name.toLowerCase();
    const explicitTag = new RegExp(`(?:^|\\s|/)${nameLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\b|$)`, "i");
    if (explicitTag.test(textLower)) {
      selected.set(skill.name, skill);
      continue;
    }

    if (skill.scope === "project" && tokens.size > 0) {
      const descTokens = tokenize(`${skill.name} ${skill.description}`);
      let overlap = 0;
      for (const t of descTokens) {
        if (tokens.has(t)) overlap += 1;
      }
      if (overlap >= 1) {
        selected.set(skill.name, skill);
      }
    }
  }

  return [...selected.values()];
}

export function formatSkillCatalog(skillsCatalog) {
  const all = Array.isArray(skillsCatalog) ? skillsCatalog : (skillsCatalog?.all || []);
  if (all.length === 0) return "(none)";
  return all
    .map((s) => `- ${s.name} [${s.scope}]: ${s.description || "(no description)"} -> ${s.path}`)
    .join("\n");
}

export function formatSkillInstructions(selectedSkills = []) {
  if (!Array.isArray(selectedSkills) || selectedSkills.length === 0) {
    return "";
  }
  const lines = [
    "Assigned Skills (read and follow each SKILL.md file below before starting; works across any harness):",
  ];
  for (const skill of selectedSkills) {
    lines.push(`- ${skill.name} [${skill.scope}]: \`${skill.path}\`${skill.description ? ` — ${skill.description}` : ""}`);
  }
  return lines.join("\n");
}
