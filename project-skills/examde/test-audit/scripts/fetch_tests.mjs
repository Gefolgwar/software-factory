/**
 * Читає живі тести з Firestore і зберігає їх як plain JSON для порівняння.
 *
 * Використання:
 *   node fetch_tests.mjs --ids original-test-1,original-test-2 --out "D:/TMP/test_check"
 *
 * Це ЄДИНЕ джерело даних для аудиту: живий документ із колекції tests.
 * Локальні знімки й бекап-директорії (D:/TMP/pointsToPass-backup тощо) застарілі за
 * рефактори документів — читати з них означає звітувати про неіснуючі дефекти.
 */
import { writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getAccessToken, getTestDoc } from "./_firestore.mjs";

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}

const ids = (getArg("--ids", "") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const outDir = resolve(getArg("--out", "."));

if (ids.length === 0) {
  console.error("Вкажіть --ids original-test-1,original-test-2");
  process.exit(1);
}

/** Короткий структурний підсумок — орієнтир для агента-аудитора. */
function digest(test) {
  const pointsByIndex = new Map();
  let teils = 0;
  let exercises = 0;
  let pointsSum = 0;
  const teilsInfo = [];

  (test.blocks || []).forEach((block, bi) => {
    (block.teils || []).forEach((teil, ti) => {
      teils += 1;
      const exs = teil.exercises || [];
      exercises += exs.length;
      exs.forEach((ex) => {
        pointsByIndex.set(ex.continuousIndex, ex.points);
        pointsSum += typeof ex.points === "number" ? ex.points : 0;
      });
      const idx = exs.map((e) => e.continuousIndex);
      teilsInfo.push(
        `    block[${bi}] teil[${ti}] "${teil.name || teil.title || "?"}": ` +
          `${exs.length} вправ, індекси ${idx.length ? `${Math.min(...idx)}–${Math.max(...idx)}` : "—"}`,
      );
    });
  });

  const indexes = [...pointsByIndex.keys()].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i <= (indexes.at(-1) ?? 0); i += 1) {
    if (!pointsByIndex.has(i)) gaps.push(i);
  }

  return [
    `  blocks: ${(test.blocks || []).length}, teils: ${teils}, exercises: ${exercises}`,
    `  continuousIndex: ${indexes.length ? `${indexes[0]}–${indexes.at(-1)}` : "—"}` +
      (gaps.length ? `, ДІРИ: ${gaps.join(", ")}` : ", без дір"),
    `  сума points: ${pointsSum}`,
    `  title: ${test.title ?? "—"}, durationMinutes: ${test.durationMinutes ?? "—"}, ` +
      `passingScore: ${test.passingScore ?? "—"}, status: ${test.status ?? "—"}, ` +
      `testTypeId: ${test.testTypeId ?? "—"}`,
    ...teilsInfo,
  ].join("\n");
}

async function main() {
  const token = await getAccessToken();
  await mkdir(outDir, { recursive: true });

  for (const id of ids) {
    const test = await getTestDoc(token, id);
    if (!test) {
      console.error(`❌ ${id}: документа немає у колекції tests`);
      process.exitCode = 1;
      continue;
    }
    const file = join(outDir, `${id}.json`);
    await writeFile(file, JSON.stringify(test, null, 2), "utf-8");
    console.log(`✅ ${id} → ${file}`);
    console.log(digest(test));
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
