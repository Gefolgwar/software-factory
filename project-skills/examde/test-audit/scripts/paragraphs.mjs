/**
 * Перебудова абзаців у текстових полях — критерій I2 (розділ 9.6 файлу 06).
 *
 * Лікує дефект «стіна тексту в одному блоці»: значення живе в ОДНОМУ `<div>`, а абзаци
 * розділені `<br><br>`. Формально текст читабельний, але I2 вимагає «логічний абзац =
 * окремий `<div>`; порожній рядок = `<div><br></div>`».
 *
 * ДЕФЕКТ ПОШИРЮЄТЬСЯ САМЕ ПОШИРЕННЯМ ЗНАЧЕННЯ. Коли стимул групи (спільний `id`) лежить
 * на кількох вправах, усі копії мусять бути перебудовані однаково — інакше D3 (однаковий
 * `id` -> однаковий `content`) ламається. Скрипт обробляє КОЖЕН шлях окремо, тому копії
 * неминуче лишаються ідентичними: перетворення детерміноване й залежить лише від значення.
 *
 * Трансформ — нормалізація, а не реконструкція:
 *   1. усі наявні межі блоків (`<div…>`, `</div>`) стають маркером межі абзацу;
 *   2. `<br><br>` -> маркер порожнього рядка; поодинокий `<br>` -> розрив РЯДКА всередині
 *      абзацу (не межа абзацу: заголовок поста його тексту лишаються одним блоком);
 *   3. маркери межі розгортаються у `<div>абзац</div>`, порожній рядок -> `<div><br></div>`,
 *      підряд порожні згортаються в один.
 *
 * Жоден символ тексту не додається й не зникає — змінюється лише розмітка. Перетворення
 * ідемпотентне: у результаті немає `<br><br>`, тож повторний прогін не дає ops.
 *
 * Використання:
 *   # скільки значень потребує перебудови (і яких саме)
 *   node paragraphs.mjs --in D:/TMP/test_check/pass2/original-test-2-copy.json --check
 *
 *   # ops для патча: джерело — документ, який УЖЕ містить виправлення
 *   node paragraphs.mjs --in D:/TMP/test_check/pass2/original-test-2-copy.json \
 *     --ops D:/TMP/test_check/pass2/paragraph-ops.json
 *
 *   # обмежити одним полем (напр. лише стимули — якщо в решті корпус неодностайний)
 *   node paragraphs.mjs --in <doc.json> --ops out.json --fields groupTextStimuli,textStimuli
 *
 * ⚠️ Ops перебудови ставляться в патч ПЕРЕД ops вирівнювання I1: вирівнювання додає
 * `<div style="text-align: justify;">` на КОЖЕН `<div>`, зокрема на щойно створені
 * `<div><br></div>`. Якщо взяти alignment-ops зі СТАРОЇ копії (до перебудови), вони
 * перекриють перебудову — саме тому alignment перераховується від уже перебудованого
 * документа (розділ 9.3 файлу 06).
 */
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const hasFlag = (flag) => args.includes(flag);

const inFile = getArg("--in");
const opsFile = getArg("--ops");
const check = hasFlag("--check");
const fieldsArg = getArg("--fields");

if (!inFile || (!opsFile && !check)) {
  console.error("Вкажіть --in <doc.json> і хоча б одне з --ops <file.json> | --check");
  process.exit(1);
}

const DIRECT_FIELDS = [
  "text",
  "taskText",
  "questionText",
  "explanation",
  "groupExplanation",
  "expectedAnswerText",
];
const ARRAY_FIELDS = ["textStimuli", "groupTextStimuli"];
const ALL_KEYS = [...DIRECT_FIELDS, ...ARRAY_FIELDS.map((a) => `${a}[].content`)];
const ACTIVE = fieldsArg
  ? new Set(fieldsArg.split(",").map((f) => f.trim()))
  : new Set([...DIRECT_FIELDS, ...ARRAY_FIELDS]);

const P = "\u0000P\u0000"; // межа абзацу
const B = "\u0000B\u0000"; // порожній рядок
const L = "\u0000L\u0000"; // розрив рядка в межах абзацу

/** Перебудовує значення у форму «абзац = окремий <div>». Ідемпотентний. */
function restructure(v) {
  // 1. усі межі блоків -> маркер абзацу; 2. порожній рядок і розрив рядка
  let s = v
    .replace(/<div[^>]*>/gi, P)
    .replace(/<\/div>/gi, P)
    .replace(/<br\s*\/?>\s*<br\s*\/?>/gi, B)
    .replace(/<br\s*\/?>/gi, L);

  // 3. Розгортаємо маркери: P — звичайна межа абзацу, B — межа з видимим пропуском.
  const paras = [];
  for (const chunk of s.split(P)) {
    chunk.split(B).forEach((piece, i) => paras.push({ gap: i > 0, text: piece }));
  }
  // згортання: порожній абзац = видимий пропуск; підряд ідуть в один
  const out = [];
  let pendingGap = false;
  for (const p of paras) {
    if (p.gap) pendingGap = true;
    const text = p.text.split(L).map((t) => t.trim()).filter(Boolean).join("<br>");
    if (!text) {
      pendingGap = true;
      continue;
    }
    out.push({ gap: pendingGap, text });
    pendingGap = false;
  }
  // провідний/кінцевий пропуск не потрібен
  if (out.length) out[0].gap = false;

  return out
    .map((p, i) => (i > 0 && p.gap ? "<div><br></div>" : "") + `<div>${p.text}</div>`)
    .join("");
}

const doc = JSON.parse(readFileSync(inFile, "utf-8"));
const ops = [];
const found = [];

function consider(key, cur, path, label) {
  if (typeof cur !== "string" || !cur.trim()) return;
  if (!/<br\s*\/?>\s*<br\s*\/?>/i.test(cur)) return; // уже канонічна форма — ідемпотентно
  const next = restructure(cur);
  if (next === cur) return;
  const before = (cur.match(/<div[^>]*>/gi) || []).length;
  const after = (next.match(/<div[^>]*>/gi) || []).length;
  found.push({ key, path, label, before, after });
  ops.push({ path, value: next });
}

(doc.blocks || []).forEach((bl, bi) => {
  (bl.teils || []).forEach((tl, ti) => {
    (tl.exercises || []).forEach((ex, ei) => {
      const ci = ex.continuousIndex;
      const base = `blocks.${bi}.teils.${ti}.exercises.${ei}`;
      DIRECT_FIELDS.forEach((f) => {
        if (ACTIVE.has(f)) consider(f, ex[f], `${base}.${f}`, `Ü${ci}`);
      });
      ARRAY_FIELDS.forEach((arr) => {
        if (!ACTIVE.has(arr)) return;
        (ex[arr] || []).forEach((s, si) =>
          consider(`${arr}[].content`, s && s.content, `${base}.${arr}.${si}.content`, `Ü${ci}#${si}`),
        );
      });
    });
  });
});

const byKey = {};
found.forEach((f) => {
  byKey[f.key] = byKey[f.key] || [];
  byKey[f.key].push(f);
});

console.log(`Документ: ${inFile}`);
console.log(`значень до перебудови: ${found.length}\n`);
for (const k of [...ALL_KEYS].filter((k) => byKey[k])) {
  console.log(`  ${k.padEnd(27)} ${byKey[k].length}`);
}
if (found.length) {
  console.log("\n-- значення --");
  found.forEach((f) =>
    console.log(`  ${f.label.padEnd(7)} ${f.path.replace(/^blocks\./, "b")}  <div>: ${f.before} -> ${f.after}`),
  );
}

if (opsFile) {
  writeFileSync(opsFile, JSON.stringify({ ops }, null, 2), "utf-8");
  console.log(`\nops перебудови: ${ops.length} → ${opsFile}`);
}
