/**
 * Створює виправлену копію тесту в колекції tests.
 *
 * Використання:
 *   node create_copy.mjs --source original-test-2 --target original-test-2-copy --patch patch.json
 *   node create_copy.mjs --source original-test-2 --target original-test-2-copy --patch patch.json --apply
 *
 * Без --apply це dry-run: рахує diff і пише локальні артефакти, у Firestore не чіпає нічого.
 *
 * Формат patch.json — список операцій; шлях застосовується ЛИШЕ в пам'яті, а в
 * Firestore іде повний документ одним запитом. Тому dot-шляхи тут безпечні:
 * вони ніколи не потрапляють у query як updateMask (це ламало масиви на map).
 *
 *   {
 *     "ops": [
 *       { "path": "blocks.0.teils.2.exercises.0.explanation", "value": "<b>…" },
 *       { "path": "blocks.0.teils.0.groups.0.textStimuli.3", "value": { "id": "…", "content": "…" } }
 *     ]
 *   }
 *
 * Сегмент-число трактується як індекс масиву. Усі батьківські сегменти мусять
 * існувати — це відсікає друкарські помилки в шляхах. Останній сегмент може бути
 * новим: індекс, рівний довжині масиву, додає елемент у кінець.
 *
 * Перед записом: цільовий id мусить бути вільним (інакше --force), а стан цілі
 * бекапиться локально.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getAccessToken, getTestDoc, putTestDoc } from "./_firestore.mjs";

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const hasFlag = (flag) => args.includes(flag);

const sourceId = getArg("--source");
const targetId = getArg("--target");
const patchFile = getArg("--patch");
const outDir = resolve(getArg("--out", "D:/TMP/test_check"));
const apply = hasFlag("--apply");
const force = hasFlag("--force");

if (!sourceId || !targetId || !patchFile) {
  console.error("Вкажіть --source <id> --target <id>-copy --patch <file.json> [--apply]");
  process.exit(1);
}
if (sourceId === targetId) {
  console.error("--source і --target мусять бути різними id");
  process.exit(1);
}

/** "blocks.0.teils.2.exercises.0" → ["blocks","0","teils","2","exercises","0"] */
const parsePath = (path) => path.split(".").map((seg) => seg.trim()).filter(Boolean);

function readPath(root, segments) {
  let cur = root;
  for (const seg of segments) {
    if (cur === null || typeof cur !== "object" || !(seg in cur)) {
      throw new Error(`Шлях не існує: ${segments.join(".")} (зупинка на "${seg}")`);
    }
    cur = cur[seg];
  }
  return cur;
}

/** Читає поточне значення для звіту: батько мусить існувати, останній сегмент може бути новим. */
function readBefore(root, segments) {
  const parent = segments.length === 1 ? root : readPath(root, segments.slice(0, -1));
  const key = segments.at(-1);
  if (parent === null || typeof parent !== "object" || !(key in parent)) return "(поле відсутнє)";
  return parent[key];
}

function writePath(root, segments, value) {
  const parent = segments.length === 1 ? root : readPath(root, segments.slice(0, -1));
  const key = segments.at(-1);
  if (Array.isArray(parent)) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`Індекс масиву очікувався, отримано "${key}" у ${segments.join(".")}`);
    }
    if (idx === parent.length) parent.push(value);
    else if (idx < parent.length) parent[idx] = value;
    else throw new Error(`Індекс ${idx} поза межами масиву (довжина ${parent.length}): ${segments.join(".")}`);
    return;
  }
  parent[key] = value;
}

const truncate = (v) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (s === undefined) return "—";
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
};

async function main() {
  const token = await getAccessToken();

  const source = await getTestDoc(token, sourceId);
  if (!source) throw new Error(`Джерело ${sourceId} не знайдено у колекції tests`);

  const existing = await getTestDoc(token, targetId);
  if (existing && !force) {
    throw new Error(
      `Ціль ${targetId} уже існує. PATCH домержив би поля поверх старого документа. ` +
        `Виберіть інший id або передайте --force свідомо.`,
    );
  }

  const patch = JSON.parse(await readFile(patchFile, "utf-8"));
  const ops = patch.ops || [];
  if (ops.length === 0) throw new Error("У патчі немає жодної операції (поле ops порожнє)");

  const now = Date.now();
  const copy = structuredClone(source);

  // Копія за замовчуванням — чернетка з позначкою в назві; патч може перекрити будь-яке з цих полів.
  copy.title = `${source.title ?? sourceId} (Kopie)`;
  copy.status = "draft";
  copy.createdAt = now;
  copy.updatedAt = now;

  const diff = [];
  for (const op of ops) {
    if (!op.path) throw new Error("Операція без поля path");
    const segments = parsePath(op.path);
    const before = readBefore(copy, segments);
    writePath(copy, segments, op.value);
    diff.push({ path: op.path, before, after: op.value });
  }

  await mkdir(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = join(outDir, `backup-${sourceId}-${stamp}.json`);
  const copyFile = join(outDir, `${targetId}.json`);
  await writeFile(backupFile, JSON.stringify(source, null, 2), "utf-8");
  await writeFile(copyFile, JSON.stringify(copy, null, 2), "utf-8");

  console.log(`Джерело:  ${sourceId}  → бекап ${backupFile}`);
  console.log(`Копія:    ${targetId}  → ${copyFile}`);
  console.log(`Змін: ${diff.length}`);
  diff.forEach((d, i) => {
    console.log(`\n  [${i + 1}] ${d.path}`);
    console.log(`      було:  ${truncate(d.before)}`);
    console.log(`      стало: ${truncate(d.after)}`);
  });

  if (!apply) {
    console.log("\nDRY-RUN. У Firestore нічого не записано. Додайте --apply, щоб створити копію.");
    return;
  }

  await putTestDoc(token, targetId, copy);
  console.log(`\n✅ Записано ${targetId} у Firestore (status: ${copy.status}).`);

  // Пост-верифікація: читаємо назад і звіряємо кожен патч-шлях із задуманим значенням.
  const written = await getTestDoc(token, targetId);
  let ok = 0;
  const failures = [];
  for (const op of ops) {
    const segments = parsePath(op.path);
    const actual = readPath(written, segments);
    if (JSON.stringify(actual) === JSON.stringify(op.value)) ok += 1;
    else failures.push({ path: op.path, expected: op.value, actual });
  }
  console.log(`Верифікація: ${ok}/${ops.length} шляхів збігаються.`);
  if (failures.length) {
    console.error("Розбіжності після запису:");
    failures.forEach((f) => {
      console.error(`  ${f.path}\n    очікували: ${truncate(f.expected)}\n    отримали:  ${truncate(f.actual)}`);
    });
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`❌ ${err.message}`);
  process.exit(1);
});
