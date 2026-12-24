/**
 * Вирівнювання текстів по ширині — критерій I1 (розділ 9 файлу 06).
 *
 * Приводить кожне непорожнє значення УСІХ текстових полів, що рендеряться учневі,
 * до форми, яку рендерер і так застосовує, плюс `text-align: justify`:
 *
 *   1. значення БЕЗ `<div>` — спершу розгортається рівно так, як це робить крок 8
 *      `sanitizeRichText` (кожен рядок -> `<div>`), бо прикріпити стиль нема до чого,
 *      а наївне загортання всього значення в один `<div>` злило би абзаци: за наявності
 *      `<div>` той самий крок 8 виконує `replace(/\r?\n/g, "")`;
 *   2. кожен `<div …>` -> `<div style="text-align: justify;">`.
 *
 * Поля: прямі поля вправи (`text`, `taskText`, `questionText`, `explanation`,
 * `groupExplanation`, `expectedAnswerText`) та вміст стимулів
 * (`textStimuli[].content`, `groupTextStimuli[].content`).
 * Поза правилом `aiInstructions` (plain text лише для ШІ-промпта) та `options[].text`
 * (однорядкові — вирівнювання на них помітно не діє).
 *
 * Крок 1 делеговано СПРАВЖНІЙ `sanitizeRichText` з `web-app/src/lib/htmlSanitizer.ts`,
 * а не переписаний тут: це єдине джерело правди про канонічну форму, і саме вона
 * застосовується при рендерингу та при збереженні з адмінки.
 *
 * Наявний `text-align` ЗАМІНЮЄТЬСЯ, а не дописується. Дописування дало би
 * `style="text-align: center; text-align: justify;"`, а `sanitizeRichText.extractTextAlign`
 * читає ПЕРШЕ входження (`center`) — вирівнювання тихо зникало би при перезбереженні.
 * Інші оголошення стилю `<div>` відкидаються: `sanitizeRichText` і так лишає на `<div>`
 * тільки `text-align`, тож збережене значення мусить дорівнювати відрендереному.
 *
 * Інваріант, який скрипт перевіряє для кожного зміненого значення:
 * `sanitizeRichText(next) === next` — тоді збережене = відрендерене і перезбереження
 * з адмінки нічого не змінює. Порушення друкуються окремо, А НЕ потрапляють в ops
 * (запис нестабільного значення зіпсував би його при першому ж перезбереженні).
 *
 * Використання:
 *   # покриття по полях (скільки значень уже вирівняно, скільки ні)
 *   node justify.mjs --in D:/TMP/test_check/original-test-2.json --check
 *
 *   # ops для патча: джерело значень — документ, який УЖЕ містить виправлення
 *   node justify.mjs --in D:/TMP/test_check/justify/original-test-2-copy.json \
 *     --ops D:/TMP/test_check/justify-ops.json
 *
 * `--in` мусить бути документом, у якому виправлення вже застосовані (тобто копією), —
 * інакше вирівняне значення перекриє виправлення. Ops вирівнювання додаються в КІНЕЦЬ
 * списку ops патча: для дубльованих шляхів останнім виграє вирівняне значення.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { sanitizeRichText } from "../../../../web-app/src/lib/htmlSanitizer.ts";

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const hasFlag = (flag) => args.includes(flag);

const inFile = getArg("--in");
const opsFile = getArg("--ops");
const check = hasFlag("--check");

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
const JUSTIFIED_DIV = '<div style="text-align: justify;">';

/** Приводить значення до вирівняної канонічної форми. Ідемпотентний. */
function justify(v) {
  // 1. без <div> — розгорнути так, як це зробить рендерер (крок 8 sanitizeRichText)
  let res = /<div/i.test(v) ? v : sanitizeRichText(v);
  // 2. кожен <div …> -> вирівняний; інші оголошення стилю рендерер однаково відкидає
  return res.replace(/<div[^>]*>/gi, JUSTIFIED_DIV);
}

const doc = JSON.parse(readFileSync(inFile, "utf-8"));
const ops = [];
const stat = {};
ALL_KEYS.forEach((k) => (stat[k] = { present: 0, empty: 0, noDiv: 0, partial: 0, done: 0, need: 0 }));
const noDivList = Object.fromEntries(ALL_KEYS.map((k) => [k, []]));
const unstable = [];

/** Одне текстове значення: пряме поле вправи або content стимулу. */
function processValue(key, cur, path, label) {
  if (typeof cur !== "string" || !cur.trim()) {
    stat[key].empty += 1;
    return;
  }
  stat[key].present += 1;
  const divs = cur.match(/<div[^>]*>/gi) || [];
  if (!divs.length) {
    stat[key].noDiv += 1;
    noDivList[key].push(label);
  }
  const styled = divs.filter((d) => /text-align\s*:\s*justify/i.test(d)).length;
  if (divs.length && styled === divs.length) {
    stat[key].done += 1;
    return;
  }
  if (styled > 0) stat[key].partial += 1;
  stat[key].need += 1;
  const next = justify(cur);
  if (next !== cur) {
    if (sanitizeRichText(next) !== next) {
      // Нестабільне значення НЕ потрапляє в ops: його запис зробив би
      // збережене ≠ відрендереному, і перше ж перезбереження з адмінки
      // зіпсувало б значення. Друкується окремо нижче.
      unstable.push({ path, stored: next, rendered: sanitizeRichText(next) });
      return;
    }
    ops.push({ path, value: next });
  }
}

(doc.blocks || []).forEach((bl, bi) => {
  (bl.teils || []).forEach((tl, ti) => {
    (tl.exercises || []).forEach((ex, ei) => {
      const ci = ex.continuousIndex;
      const base = `blocks.${bi}.teils.${ti}.exercises.${ei}`;
      DIRECT_FIELDS.forEach((f) => processValue(f, ex[f], `${base}.${f}`, `Ü${ci}`));
      ARRAY_FIELDS.forEach((arr) => {
        (ex[arr] || []).forEach((s, si) =>
          processValue(`${arr}[].content`, s && s.content, `${base}.${arr}.${si}.content`, `Ü${ci}#${si}`),
        );
      });
    });
  });
});

if (check) {
  console.log(`Документ: ${inFile}\n`);
  console.log("поле".padEnd(28) + "непорожніх  вирівняно  потребує  без <div>  частково  порожніх");
  for (const f of ALL_KEYS) {
    const s = stat[f];
    console.log(
      f.padEnd(28) +
        String(s.present).padStart(9) +
        String(s.done).padStart(11) +
        String(s.need).padStart(9) +
        String(s.noDiv).padStart(11) +
        String(s.partial).padStart(10) +
        String(s.empty).padStart(10),
    );
  }
  for (const f of ALL_KEYS) {
    if (noDivList[f].length) console.log(`\n⚠️  ${f}: значення без <div> — ${noDivList[f].join(", ")}`);
  }
  const total = ALL_KEYS.reduce((n, f) => n + stat[f].need, 0);
  console.log(`\nзначень до вирівнювання: ${total}`);
}

if (opsFile) {
  writeFileSync(opsFile, JSON.stringify({ ops }, null, 2), "utf-8");
  console.log(`\nops вирівнювання: ${ops.length} → ${opsFile}`);
  ALL_KEYS.forEach((f) => console.log(`  ${f.padEnd(27)} ${stat[f].need}`));
}

if (unstable.length) {
  console.error(`\n❌ нестабільних значень: ${unstable.length} — збережене не дорівнює відрендереному:`);
  for (const u of unstable) {
    console.error(`\n  ${u.path}`);
    console.error(`    stored:   ${JSON.stringify(u.stored)}`);
    console.error(`    rendered: ${JSON.stringify(u.rendered)}`);
  }
  process.exit(1);
}
