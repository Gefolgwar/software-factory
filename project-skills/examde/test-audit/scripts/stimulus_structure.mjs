/**
 * Структура абзаців у стимулах — критерій I2 (розділ 9.6 файлу 06).
 *
 * I1 механічний: `justify.mjs` каже, скільки значень не вирівняно. I2 таким не був —
 * його формулювання («перевіряється вмітно, за зразком іспитового матеріалу») не давало
 * ні числа, ні порога, тому цілий клас дефектів проходив повз аудит: у `original-test-2`
 * стимули Lesen Teil 2 і Teil 3 лишилися «стіною тексту» одним `<div>` з `<br><br>`,
 * і жоден прогін цього не побачив.
 *
 * Цей скрипт дає I2 вимірюваність. Він несе не еталон, а КОНСЕНСУС КОРПУСУ: стимули
 * однотипних координат (`block:teil:group`) у різних тестах мають однакову будову.
 * Хто вибивається з більшості — кандидат у дефекти I2.
 *
 * Чому корпус, а не еталон: `original-test-1` для I2 не авторитет (розділ 9 файлу 06 —
 * еталон сам нерівномірний), але корпус із 12 тестів дає ту саму одностайність, на якій
 * стоїть протокол «дефект еталона» (розділ 5): 11 проти 1 — хибний самотній, а не більшість.
 *
 * Метрика на значення стимулу:
 *   divs — кількість `<div>`; логічний абзац = окремий `<div>` (правило I2)
 *   br2  — кількість `<br><br>`; у стимулі це ОЗНАКА дефекту: порожній рядок між абзацами
 *          має бути `<div><br></div>`, а не подвійний `<br>` усередині одного блоку
 *
 * Канонічних форм у корпусі ДВІ, і плутати їх із дефектом не можна:
 *   (а) `<div>`-на-абзац — `divs >= 3`, `br2 === 0`;
 *   (б) plain text із `\n` — `divs === 0`, `br2 === 0` (санітайзер розгортає рядки в `<div>`
 *       при рендерингу, тож сама лише відсутність розмітки дефектом НЕ є).
 * Ознака дефекту — `br2 > 0` при `divs <= 2`: автор уже пішов у розмітку, але розділив
 * абзаци подвійним `<br>` замість окремих `<div>`.
 *
 * ⚠️ Попередня редакція вимагала БІЛЬШОСТІ документів із `divs >= 3` — і через це не бачила
 * жодного дефекту: у більшості координат канонічний саме plain text (`divs = 0`), тож
 * «більшості» не складалося й гейт друкував «викиднів 0» на документі зі стіною тексту.
 * Так `original-test-2` пройшов аудит із незакритим класом I2. Консенсус лишається, але
 * звучить інакше: підозрілий ЛИШЕ той, у кого `br2 > 0`, а корпус так не робить.
 *
 * Використання:
 *   # таблиця будови всіх координат по всіх тестах корпусу
 *   node stimulus_structure.mjs --in D:/TMP/test_check/all12
 *
 *   # лише викидні, код виходу 1 якщо є (для гейта в пайплайні)
 *   node stimulus_structure.mjs --in D:/TMP/test_check/all12 --check
 *
 *   # одна координата
 *   node stimulus_structure.mjs --in D:/TMP/test_check/all12 --coord 0:1:0
 *
 * `--in` приймає теку (усі `*.json` у ній) або окремий файл; флаг можна повторювати.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const hasFlag = (flag) => args.includes(flag);

const inputs = [];
for (let i = 0; i < args.length; i += 1) if (args[i] === "--in" && args[i + 1]) inputs.push(args[i + 1]);
const onlyCoord = getArg("--coord");
const check = hasFlag("--check");

if (!inputs.length) {
  console.error("Вкажіть --in <тека|файл.json> (можна кілька разів) [--coord b:t:g] [--check]");
  process.exit(1);
}

/** Розгортає --in у список JSON-файлів: тека -> усі *.json, файл -> сам себе. */
function collect(paths) {
  const out = [];
  for (const p of paths) {
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p)) if (f.endsWith(".json")) out.push(join(p, f));
    } else out.push(p);
  }
  return out;
}

/** Номер групи з поля `group` ("group-1" -> 0). Без поля — порядок вправи в частині. */
function groupIndex(ex, fallback) {
  const m = /(\d+)/.exec(String(ex.group ?? ""));
  return m ? Number(m[1]) - 1 : fallback;
}

const stats = (s) => ({
  divs: (s.match(/<div[^>]*>/gi) || []).length,
  br2: (s.match(/<br\s*\/?>\s*<br\s*\/?>/gi) || []).length,
  len: s.length,
});

/** Координата -> тест -> [{field, ci, ...stats}] */
const byCoord = new Map();

for (const file of collect(inputs)) {
  const doc = JSON.parse(readFileSync(file, "utf-8"));
  const name = doc.id || file.replace(/^.*[\\/]/, "").replace(/\.json$/, "");
  (doc.blocks || []).forEach((bl, bi) => {
    (bl.teils || []).forEach((tl, ti) => {
      (tl.exercises || []).forEach((ex, ei) => {
        const gi = groupIndex(ex, ei);
        const coord = `${bi}:${ti}:${gi}`;
        if (onlyCoord && coord !== onlyCoord) return;
        for (const field of ["groupTextStimuli", "textStimuli"]) {
          (ex[field] || []).forEach((s, si) => {
            if (!s || typeof s.content !== "string" || !s.content.trim()) return;
            if (!byCoord.has(coord)) byCoord.set(coord, new Map());
            const perTest = byCoord.get(coord);
            if (!perTest.has(name)) perTest.set(name, []);
            perTest.get(name).push({ field, ci: ex.continuousIndex, si, ...stats(s.content) });
          });
        }
      });
    });
  });
}

if (!byCoord.size) {
  console.error("Стимулів не знайдено" + (onlyCoord ? ` за координатою ${onlyCoord}` : ""));
  process.exit(1);
}

const coords = [...byCoord.keys()].sort((a, b) => {
  const [a1, a2, a3] = a.split(":").map(Number);
  const [b1, b2, b3] = b.split(":").map(Number);
  return a1 - b1 || a2 - b2 || a3 - b3;
});

const outliers = [];

for (const coord of coords) {
  const perTest = byCoord.get(coord);
  const names = [...perTest.keys()].sort();

  // Будова тесту на цій координаті = її стимули (їх зазвичай один; якщо кілька — беремо максимум divs)
  const shape = new Map();
  for (const n of names) {
    const items = perTest.get(n);
    shape.set(n, {
      divs: Math.max(...items.map((i) => i.divs)),
      br2: Math.max(...items.map((i) => i.br2)),
      len: Math.max(...items.map((i) => i.len)),
      items,
    });
  }

  // Дефект I2 = автор пішов у розмітку, але розділив абзаци подвійним <br>.
  const wallish = names.filter((n) => {
    const s = shape.get(n);
    return s.divs <= 2 && s.br2 > 0;
  });
  const rich = names.filter((n) => {
    const s = shape.get(n);
    return s.divs >= 3 && s.br2 === 0;
  });
  const plain = names.filter((n) => {
    const s = shape.get(n);
    return s.divs === 0 && s.br2 === 0;
  });
  // Консенсус: якщо подвійний <br> у стимулі трапляється в третини документів і більше —
  // це домовленість корпусу, а не дефект. Менш ніж три документи — консенсусу немає взагалі.
  const minority = names.length >= 3 && wallish.length * 3 <= names.length;
  const consensus = names.length >= 3;

  console.log(`\n=== координата ${coord} ===`);
  const cis = [...new Set(names.flatMap((n) => shape.get(n).items.map((i) => i.ci)))].sort((a, b) => a - b);
  if (cis.length) console.log(`вправи: Ü${cis[0]}–Ü${cis[cis.length - 1]}`);
  console.log(
    `документів ${names.length}: <div>-на-абзац — ${rich.length}, plain (\\n) — ${plain.length}, ` +
      `з <br><br> у стимулі — ${wallish.length}` +
      (consensus ? "" : "  (замало документів для консенсусу — вердикту немає)"),
  );

  const bad = [];
  for (const n of names) {
    const s = shape.get(n);
    const isWallish = wallish.includes(n);
    const isOutlier = isWallish && minority;
    console.log(
      `  ${n.padEnd(20)} divs=${String(s.divs).padStart(3)}  br2=${String(s.br2).padStart(3)}  len=${String(s.len).padStart(5)}` +
        (isOutlier
          ? "   ⚠️ ВИКИДЕНЬ — стіна тексту замість абзаців"
          : isWallish
            ? "   (як у більшості корпусу — не дефект)"
            : ""),
    );
    if (isOutlier) {
      bad.push(n);
      outliers.push({ coord, test: n, ...s });
    }
  }
}

console.log(`\nвикиднів I2: ${outliers.length}`);
for (const o of outliers) console.log(`  ${o.coord}  ${o.test}  (divs=${o.divs}, br2=${o.br2}, len=${o.len})`);

if (outliers.length && check) process.exit(1);
