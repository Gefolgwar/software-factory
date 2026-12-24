/**
 * Глибокий diff двох документів тесту: перелічує ВСІ шляхи, де значення різниться.
 *
 * Потрібен там, де вбудованої верифікації `create_copy.mjs` не досить:
 *   * доказ, що оригінал не змінився (розділ 9, крок 4 файлу 06) — 0 розбіжностей
 *     між живим документом і знімком, зробленим ДО правки;
 *   * незалежна перевірка копії після запису з `--force`, коли пост-верифікація
 *     скрипта дає хибні «розбіжності» на дубльованих шляхах патча;
 *   * перевірка, що набір ключів копії збігається з оригіналом, — тоді повний
 *     перезапис безпечний. Ознака небезпеки — розбіжності `missing-in-*`.
 *
 * Використання:
 *   node deepdiff.mjs <a.json> <b.json> [--ignore createdAt,updatedAt]
 */
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const ignoreIdx = args.indexOf("--ignore");
const ignore = new Set(
  ignoreIdx !== -1 && args[ignoreIdx + 1] ? args[ignoreIdx + 1].split(",").map((s) => s.trim()) : [],
);
// Пропускати слот ЗНАЧЕННЯ `--ignore` можна лише тоді, коли сам прапорець присутній.
// Інакше `--ignore` без значення дає `skipIdx === 0` і фільтр мовчки з'їдає перший файл.
const skipIdx = ignoreIdx === -1 ? -1 : ignoreIdx + 1;
const files = args.filter((a, i) => !a.startsWith("--") && i !== skipIdx);
const [fileA, fileB] = files;

if (!fileA || !fileB) {
  console.error("Вкажіть два файли: node deepdiff.mjs <a.json> <b.json> [--ignore createdAt,updatedAt]");
  process.exit(1);
}

const A = JSON.parse(readFileSync(fileA, "utf-8"));
const B = JSON.parse(readFileSync(fileB, "utf-8"));

const out = [];
const lastSeg = (path) => path.split(".").at(-1);

function walk(a, b, path) {
  if (ignore.has(lastSeg(path))) return;
  if (a === b) return;
  const ta = a === null ? "null" : Array.isArray(a) ? "array" : typeof a;
  const tb = b === null ? "null" : Array.isArray(b) ? "array" : typeof b;
  if (ta !== tb) return out.push({ path, a, b, kind: "type" });
  if (ta === "array") {
    if (a.length !== b.length) out.push({ path, a: `len ${a.length}`, b: `len ${b.length}`, kind: "len" });
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) walk(a[i], b[i], `${path}.${i}`);
    return;
  }
  if (ta === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) out.push({ path: `${path}.${k}`, a: undefined, b: b[k], kind: "missing-in-A" });
      else if (!(k in b)) out.push({ path: `${path}.${k}`, a: a[k], b: undefined, kind: "missing-in-B" });
      else walk(a[k], b[k], `${path}.${k}`);
    }
    return;
  }
  out.push({ path, a, b, kind: "value" });
}

walk(A, B, "");

const byKind = {};
out.forEach((d) => (byKind[d.kind] = (byKind[d.kind] || 0) + 1));
console.log(`A: ${fileA}`);
console.log(`B: ${fileB}`);
console.log(`розбіжностей: ${out.length}  ${JSON.stringify(byKind)}`);
if (ignore.size) console.log(`проігноровано полів: ${[...ignore].join(", ")}`);

const fmt = (v) => (v === undefined ? "—" : JSON.stringify(v));
for (const d of out.slice(0, 200)) {
  const sa = fmt(d.a);
  const sb = fmt(d.b);
  console.log(`\n  ${d.path}  [${d.kind}]`);
  console.log(`    A: ${sa.length > 220 ? `${sa.slice(0, 220)}…(${sa.length})` : sa}`);
  console.log(`    B: ${sb.length > 220 ? `${sb.slice(0, 220)}…(${sb.length})` : sb}`);
}
if (out.length > 200) console.log(`\n  … ще ${out.length - 200}`);
