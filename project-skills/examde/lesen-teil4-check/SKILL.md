---
name: lesen-teil4-check
description: Валідація та QA-аудит модуля Lesen - Teil 4 (Mehrfachwahl) у тестах Deutsch B2 Beruf ExamDE (структура, оформлення, ключі, логіка, пояснення).
disable-model-invocation: true
---

# Валідація модуля `Lesen - Teil 4` (`/lesen-teil4-check`)

Цей скіл виконує вичерпний QA-аудит виключно для частини **Lesen — Teil 4** (вправи з `continuousIndex` 14–18, тип завдання: `multiple_choice` — «Mehrfachwahl» до одного довгого тексту-протоколу).

Скіл повністю автономний: містить усі критерії, правила розмітки, інваріанти та канонічний макет еталона (`original-test-1`). Він не потребує зовнішніх скриптів чи допоміжних файлів.

---

## 🎯 Мета та кінцевий результат

Агент аналізує надані дані тесту (JSON, шлях до файлу або ID тесту), перевіряє кожне поле модуля `Lesen - Teil 4` за 5 рівнями перевірки, і видає один із двох вердиктів:
1. **«Все окей ✅»** — якщо всі поля, розмітка, логіка, ключі та пояснення відповідають стандартам.
2. **Звіт про дефекти у форматі «UI Action Checklist»** — якщо знайдено будь-які розбіжності, агент видає зрозуміле пояснення візуального впливу в UI (Web Preview та Mobile) і покроковий чеклист дій мишкою та клавіатурою для виправлення безпосередньо в редакторі адмінки (без редагування коду чи JSON).

---

## 📋 Покроковий процес аудиту (Execution Pipeline)

Кожен крок має чіткий критерій завершення (**Completion Criterion**). Не переходьте до наступного кроку, доки не виконано поточний.

### Крок 1. Отримання та виділення даних (Ingestion)
1. Отримати дані цільового тесту з вхідного повідомлення:
   * якщо передано JSON об'єкт/фрагмент — використати його;
   * якщо передано шлях до файлу (наприклад, у `D:/TMP/` або в репозиторії) — прочитати його через `Read`;
   * якщо передано ID тесту або URL (наприклад, `http://localhost:3000/test/original-test-2` або `original-test-2`) — знайти відповідний актуальний JSON-файл тесту (живий документ із колекції `tests`; канонічний спосіб — `node .claude/skills/test-audit/scripts/fetch_tests.mjs --ids <id> --out D:/TMP/<dir>`).
2. Локалізувати модуль: блок `Lesen` (`title: "Lesen"`), частина `Teil 4` (`name: "Teil 4"`), вправи `continuousIndex: 14..18`.
* **Критерій завершення:** Знайдено об'єкт `Teil 4` та масив із 5 вправ (індекси 14, 15, 16, 17, 18).

---

### Крок 2. Структурні інваріанти та метадані
Перевірити базові константи згідно зі специфікацією B2 Beruf:
1. **Кількість вправ:** Рівно 5 вправ (`continuousIndex` 14–18, `order` 0–4).
2. **Параметри частини:** `name: "Teil 4"`, `text: "Mehrfachwahl"`, `order: 3`, `timeMinutes: 14` (або позитивне число).
   * `teil.text` — **простий рядок без HTML-обгортки**, рівно `"Mehrfachwahl"`. `sanitizeTest` (`htmlSanitizer.ts:505`) проганяє поле через `sanitizePlainTextMultiline` і знімає будь-які `<div>`-обгортки, тож `"<div>Mehrfachwahl</div>"` — легасі-артефакт, а не альтернативний канон. Реальний дефект корпусу: `original-test-10/11/12` тримали саме `<div>Mehrfachwahl</div>`, тоді як `original-test-4…9` і еталон — голий рядок (виправлено 2026-09-22).
3. **Група:** Усі 5 вправ мають `group: "group-1"`. Teil 4 — **одногрупова** частина: `group-2` тут не існує (на відміну від Teil 2).
4. **Тип та навичка:** Кожна вправа має `type: "multiple_choice"`, `skill: "lesen"`.
5. **Бали:** Кожна з 5 вправ має рівно `points: 3` (сумарно за Teil 4 — рівно 15 балів).
6. **Опції та стандарт нумерації:** Кожна вправа має рівно **3** опції з текстами у форматі `"a) {текст}"`, `"b) {текст}"`, `"c) {текст}"` (маленька літера + закриваюча дужечка `)` + **один звичайний пробіл** + текст із крапкою в кінці; варіанти без дужки `"a {текст}"`, з крапкою `"a."` чи голі літери заборонені). Кожна опція має унікальний `id` (у межах вправи і між вправами).
7. **Мітки шляху:** `pathLabel: "Lesen - Teil 4 - Gruppe 1 - Übung 14"` ... `"Lesen - Teil 4 - Gruppe 1 - Übung 18"` (згідно з контрактом `locationAddress`).
8. **Порожні поля:** `textStimuli: []`, `mediaStimuli: []`, `groupMediaStimuli: []`, `contentOrder: []`.
9. **`questionText` обов'язковий:** кожна вправа має заповнене `questionText` — це **іменникова тема** (носій питання), яку опції дограють до повного речення («Das Protokoll» + «c wird heute von Frau Schäfer geschrieben.»).
10. **`groupTextStimuli` / `groupContentOrder` (правило D3):** у **кожній** з 5 вправ лежить рівно один спільний стимул (`name: "Text 1"`), а `groupContentOrder` містить саме його `id`. У межах Teil 4 `id` та `content` стимулу **однакові в усіх п'яти вправах** — жодних п'яти різних копій тексту.
* **Критерій завершення:** Всі структурні поля перевірено на відповідність типам, числам та константам; підтверджено, що стимул в усіх 5 вправах має той самий `id` і той самий `content`.

---

### Крок 3. Оформлення та верстка тексту (Typography, HTML та UI)
Канон Teil 4 — **`<div>`-абзаци** (саме в такій формі еталон зберігає цю частину), жирний — `<b>`. `<p>`/`<strong>` — канонічний запис редактора (`htmlSanitizer.ts:291` оголошує `<p>` канонічним контейнером, `richTextExtensions.ts:39` парсить `div` як легасі), рендериться ідентично, тож розбіжність тегів (`div`<->`p`, `b`<->`strong`) **сама по собі** дефектом не є. Орієнтир — живий `original-test-1` → Lesen → Teil 4 → Gruppe 1.

1. **Інструкція завдання (`text` вправи):**
   * Канонічний текст, розбитий по блоках (по одному реченню на блок):
     ```html
     <div style="text-align: justify;">Lesen Sie das Protokoll und die Aufgaben 14–18. Welche Antwort (a, b oder c) passt am besten?</div><div style="text-align: justify;">Markieren Sie Ihre Lösungen auf dem Antwortbogen.</div>
     ```
     (діапазон `14–18` — з обов'язковим тире-мінусом `–`, а не дефісом `-`).
   * Не допускаються сирі символи нового рядка `\n` без HTML-обгортки — саме так виглядає найпоширеніший дефект Teil 4 у корпусі (`...am besten?\nMarkieren Sie...`).
2. **`questionText`:** один блок із темою питання, `<div style="text-align: justify;">{Тема}</div>`. Тема — короткий іменниковий зворот **без власної крапки** (крапку несе хвіст опції).
3. **Опції (`options[].text`):**
   * Формат — `"a) {хвіст речення}."`: маленька літера, закриваюча дужечка `)`, **один ASCII-пробіл** (0x20, не `&nbsp;`, не подвійний пробіл), далі хвіст речення з **обов'язковою крапкою в кінці**.
   * `questionText` + хвіст опції мусять утворювати граматично цілісне німецьке речення (`Das Protokoll` + `c) wird heute von Frau Schäfer geschrieben.`). Опції — це **продовження** одного речення, а не самостійні речення.
   * Заборонено дублювати тему питання всередині опції (вона вже стоїть у `questionText`).
4. **Спільний стимул (`groupTextStimuli[].content`) — протокол:**
   * Обов'язкові атрибути: `id` (UUID), `name: "Text 1"`.
   * **Пласкі абзаци (канон Teil 4):** кожен блок протоколу — **окремий**, зі **власним** `style`, і вирівнювання не успадковується від спільної обгортки. Значення `text-align` залежить від ролі блоку: `justify` — абзаци тіла й підписи шапки (I1/I6), `left` — заголовки `TOP N` (I7).
   * **Вкладена `justify`-обгортка заборонена (I5):** форма `<div style="text-align: justify;"><div>...</div>...</div>` — **дефект**, попри те що в браузері вона виглядає правильно (CSS успадковує `text-align`). Редактор адмінки матеріалізує кожен абзац окремим вузлом і успадкування не зберігає. Перевірено round-trip'ом редактора на реальному стимулі `original-test-1` (39 блоків): на вході `text-align: justify` 1 раз; на виході перший блок стає `<p style="text-align: justify;"><br></p>` (зайва порожня строка на початку протоколу), а **всі змістовні абзаци виходять без `text-align`** — правий край стає рваним («обгризені края»). Жирність при цьому НЕ втрачається (`<b>` 6 разів -> 6 разів), тож «нежирні заголовки» цим дефектом не пояснюються — підписи шапки справді не були жирними в контенті (окремий дефект, правило I6). Додатково зовнішня обгортка дає зайвий 8px нижній відступ (`.preview-html div { margin-bottom: 8px }` діє і на неї).
   * **Структура документа (порядок блоків):**
     1. шапка: дата/час, місце, `Anwesende:`, перелік учасників із ролями, `Gast:`, `Sitzungsleitung:`, `Protokollantin:`;
     2. розділювач `<div><br></div>`;
     3. `Tagesordnungspunkte` та нумерований перелік пунктів (обов'язково з крапкою: `1. Begrüßung...` ... `6. Sonstiges`);
     4. розділювач `<div><br></div>`;
     5. далі по кожному пункту: жирний заголовок, вирівняний по **лівому** краю — `<div style="text-align: left;"><b>TOP N. {Назва}</b></div>` (I7), після нього — абзац(и) протоколу, між сусідніми пунктами — розділювач `<div><br></div>`.
   * **Голий заголовок тіла (`TOP 3` без назви) — дефект, назву беруть із переліку.** У `original-test-10/11/12` заголовки тіла були без назв (`TOP 1`, `TOP 2`, …), тоді як відповідні пункти `Tagesordnungspunkte` назву мали (`1 Begrüßung, Genehmigung des Protokolls vom Februar`). Канонізувати так: `TOP 1. Begrüßung, Genehmigung des Protokolls vom Februar` — назва копіюється з однойменного пункту переліку (виправлено 2026-09-22).
   * **Межа переліку й тіла — розділювач.** Перелік `Tagesordnungspunkte` завжди закривається `<div><br></div>`, і саме за ним починається тіло. Розрізняти пункт переліку від заголовка тіла потрібно **позиційно**, а не за формою рядка: у `original-test-4/5/7` перелік і тіло містять текстово ідентичні рядки (`TOP 1 Begrüßung` в переліку та `TOP 1 – Begrüßung` в тілі), тож форма сама по собі їх не розрізняє. Пункт переліку → `1. Begrüßung` (justify, не жирний); заголовок тіла → `TOP 1. Begrüßung` (left, жирний).
   * **Обов'язкова жирність (I3):** усі заголовки `TOP N. ...` **жирні** (`<b>`/`<strong>`). Нежирний заголовок пункту зливається з тілом протоколу і не відрізняється від абзацу — це дефект.
   * **Обов'язкова жирність підписів шапки (I6):** усі підписи-заголовки шапки протоколу **жирні** (`<b>`/`<strong>`). Жирним виділяється **лише підпис** — значення лишається звичайним текстом (так само, як `Richtige Antwort:` у поясненні):
     - підпис окремим рядком — жирний увесь рядок: `<div style="text-align: justify;"><b>Anwesende:</b></div>`, `<div style="text-align: justify;"><b>Tagesordnungspunkte</b></div>`;
     - пара «підпис: значення» на одному рядку — жирний лише підпис: `<div style="text-align: justify;"><b>Gast:</b> Wanda Lubic (WL, IT-Beauftragte)</div>`, так само `<b>Sitzungsleitung:</b> ...`, `<b>Protokollantin:</b> ...`;
     - те саме для будь-яких інших підписів шапки, що трапляються в корпусі: `Entschuldigt:`, `Abwesende:`, `Protokoll:`, `Protokollführung:`, `Teilnehmer*innen:`;
     - **не** жирняться: рядок дати/часу, рядок місця та нумерований перелік пунктів під `Tagesordnungspunkte` (`1. Begrüßung ...` ... `6. Sonstiges`) — це не підписи, а зміст;
     - нежирний підпис шапки зливається з тілом протоколу: не видно, де закінчується шапка і починається перелік пунктів — це дефект.
   * **Заголовки `TOP N.` — по лівому краю (I7):** заголовок пункту це заголовок, а не абзац тіла, тож `justify` на ньому заборонений — канон `<div style="text-align: left;"><b>TOP N. {Назва}</b></div>`. Причина видима, а не теоретична: довгі заголовки (`TOP 1. Begrüßung und Genehmigung des letzten Protokolls`, `TOP 4. Neue Mitarbeiterinnen und Mitarbeiter`) переносяться на другий рядок, і `justify` розтягує **перший** рядок до повної ширини — між словами з'являються великі пробіли, заголовок виглядає «розсипаним». Дія стосується саме заголовків `TOP N.`; короткі однорядкові підписи шапки (`Anwesende:`, `Gast:`, `Sitzungsleitung:`, `Protokollantin:`, `Tagesordnungspunkte`) лишаються з `justify` (I6) — на них вирівнювання не діє, бо абзац в один рядок не розтягується.
     - `left` ставиться **явно**, а не прибирається мовчки: `text-align` успадковується, тож порожній `style` віддав би блок назад батьківській обгортці (`htmlSanitizer.ts:7-11`). Кнопка **Align Left** у редакторі (`RichTextEditor.tsx:215-224`) ставить саме `text-align: left`, і санітайзер його зберігає (`extractTextAlign` тримає `left` поруч із `justify`).
     - Жирність і вирівнювання незалежні: `left` **не** замінює I3. Канонічний блок має і `<b>`, і `left`.
   * **Розділювачі:** порожній рядок — `<div><br></div>` (**без** `style`; порожній блок вирівнювання не несе). **Не** `<br><br>`.
   * **Заборона «стіни тексту» (I2):** сусідні абзаци протоколу в межах одного `TOP` розділяються `<div><br></div>`, а не зливаються у два послідовні `<div>` без розділювача (саме цей дефект мав TOP 5 живого еталона до 2026-09-18 — див. примітку в розділі еталона).
   * **Єдиний стандарт нумерації (обов'язкове правило проєкту):**
     - Якщо число/цифра — **обов'язково з крапкою**: номери в переліку `Tagesordnungspunkte` строго `1.`, `2.`, `3.`, `4.`, `5.`, `6.` (голі цифри `1` без крапки заборонені), заголовки `TOP 1.`, `TOP 2.` тощо, посилання на номери завдань `14.`, `15.` тощо.
     - Якщо літера — **обов'язково із закриваючою дужечкою** (відкриваюча дужка не ставиться): посилання в розборі `Antwort a) ist falsch`, ідіома `Zu 14. c):`. Форми `Zu 14. (c)` і `Zu 14. (c))` — **дефект**: перша не має дужечки взагалі, друга дає подвійну дужку.
     - Це правило діє **скрізь**: у стимулі, варіантах відповідей, прикладах відповідей та поясненнях.
5. **`explanation` — вирівнювання (I1):** пояснення — довгий абзац, тож другий блок обов'язково має `style="text-align: justify;"` (правий край рівний); перший блок короткий, і `justify` на ньому косметично байдужий, але канон еталона — зберігати обидва з `justify`.
   * **`class="tight"` у поясненні заборонений (I4):** він дає 0px нижній відступ і ламає однаковий міжрядковий інтервал між вправами (так само, як це зафіксовано для Teil 1 і Teil 2). Саме цим живий `original-test-1` Teil 4 відрізнявся від канону **до 2026-09-18** — див. примітку в розділі еталона.
6. **Заборона сторонніх тегів:** у жодному текстовому полі Teil 4 не допускаються `<em>`, Markdown-символи (`**`, `##`) та `<br><br>`. Дозволені контейнери — `<div>` (канон еталона) і `<p>` (канон редактора); жирний — `<b>` (канон еталона) або `<strong>`.
7. **Ізоляція та парність тегів:** кожен блок закривається своїм закриваючим тегом; жодних незакритих блоків, **вкладених абзаців** (`<div>`/`<p>` у `<div>`/`<p>` — заборонено за I5) чи злитих абзаців в одному контейнері.
8. **Стабільність під редактором (I5) — обов'язкова перевірка:** стимул мусить бути **фіксованою точкою** round-trip'у редактора адмінки. Практично: після відкриття й збереження вправи в адмінці вміст не повинен змінюватися (з точністю до нормалізації `div`<->`p` та `b`<->`strong`, яку робить сам редактор і яка дефектом не є). Ознаки порушення: поява блоку `<p style="text-align: justify;"><br></p>` (або схожого порожнього) на початку стимулу та втрата `text-align` у решти абзаців.
   * **Швидка статична ознака:** якщо в усьому стимулі рівно **один** `text-align: justify` на багато абзаців — це вкладена обгортка, тобто дефект I5. Канон: кількість `text-align` (`justify` + `left`) ~ кількості непорожніх блоків (у виправленому еталоні — 38 блоків: 28 змістовних, кожен зі своїм `text-align` — 22 `justify` на абзацах і підписах шапки + 6 `left` на заголовках `TOP 1–6`, — і 10 розділювачів `<div><br></div>` без `style`).
* **Критерій завершення:** Усі HTML-теги перевірено на парність; **кожен змістовний блок має власний `text-align`** (`justify` — абзаци протоколу й підписи шапки, `left` — заголовки `TOP N`) і жодного вкладеного абзацу (I5); **усі заголовки `TOP N` жирні (I3) і вирівняні по лівому краю (I7)**; **усі підписи шапки (`Anwesende:`, `Gast:`, `Sitzungsleitung:`, `Protokollantin:`, `Tagesordnungspunkte`) жирні (I6)**; довгі абзаци протоколу й `explanation` мають `text-align: justify`; розділювачі — `<div><br></div>` без `style`; відсутні `class="tight"`, `<em>`, `<br><br>`, Markdown і сирі `\n`.

---

### Крок 4. Логіка, повнота завдання та взаємне блокування
Перевірити змістовну та методичну коректність завдання B2 Beruf:
1. **Повнота стимулу:**
   * Протокол має шапку (дата, місце, учасники, протоколант), перелік `Tagesordnungspunkte` та повний текст кожного `TOP` — жодних обірваних речень, дублів, злитих слів, зайвих розділових знаків (приклад реального дефекту корпусу — зайва кома в кінці рядка: `Gast: Wanda Lubic (WL, IT-Beauftragte),`; у живому еталоні її виправлено 2026-09-18).
   * Обидва блоки шапки узгоджені: `Protokollantin` і `Sitzungsleitung` названі в переліку `Anwesende` (або як `Gast`).
2. **Тип відповіді (E1):** кожна вправа — `multiple_choice` з рівно 3 опціями; `correctAnswerIndexes` — масив з **одного** числа з `{0,1,2}`.
3. **Однозначність та логічна відповідність (E6):**
   * Правильна відповідь прямо випливає з конкретного `TOP` протоколу; кожен хибний варіант спростовується текстом (або прямо цитованим фрагментом, або відсутністю згадки).
   * Жодна вправа не має двох правильних опцій і жодна — нуля правильних.
   * Питання **не дублюють** одне одного: кожне з 5 питань стосується різного `TOP`/теми.
4. **Відсутність правила «різних літер»:** на відміну від Teil 1, у Teil 4 **немає** вимоги, щоб 5 відповідей були різними. Живий еталон має всі п'ять відповідей `c`. Повторення букви відповіді між вправами — **не дефект**.
* **Критерій завершення:** Звірено, що кожна відповідь виводиться зі стимулу, дистрактори спростовуються, а питання не дублюються.

---

### Крок 5. Ключі відповідей та оформлення пояснень (Explanations)
Перевірити поле `explanation` для кожної з 5 вправ:
1. **Наявність:** Кожна вправа (14..18) зобов'язана мати заповнене поле `explanation`.
2. **Збіг індексу та літери (правило E5):**
   * `correctAnswerIndexes`: масив з одного числа `0..2`; `0 -> a)`, `1 -> b)`, `2 -> c)`.
   * У `Richtige Antwort:` наводиться літера з дужечкою **разом із повним текстом хвоста** обраної опції — точно як у `options[i].text` (літера + дужечка + пробіл + хвіст + крапка: напр. `c) wird heute von Frau Schäfer geschrieben.`). Розбіжність хоч в одному символі — дефект.
3. **Канонічний формат `explanation` — уніфікований (еталон: `Lesen - Teil 2 - Gruppe 1 - Übung 6`):**
   ```html
   <div style="text-align: justify;"><b>Richtige Antwort:</b> {letter}) {хвіст опції}.</div><div style="text-align: justify;"><b>Erklärung:</b> Zu {N}. {letter}): {Текст пояснення}</div>
   ```
   * Рівно **два** послідовні блоки:
     - перший — рядок відповіді: **без** `class="tight"`;
     - другий — абзац пояснення: обов'язковий `style="text-align: justify;"`, теж **без** `class="tight"`.
   * Другий блок починається з ідіоми `Zu {N}. {letter}):`, де `{N}.` — номер вправи з крапкою (14.–18.), а `{letter})` — буква відповіді із закриваючою дужечкою **без відкриваючої**: канон `Zu 14. c):`. Це відрізняє Teil 4 від Teil 2 (там префікса `Zu N (x):` немає).
   * `<br>`-розділювач між «Richtige Antwort» і «Erklärung» **не** використовується — це окремі абзаци, а не один.
   * **`class="tight"` у поясненні заборонений (I4):** він дає 0px нижній відступ і ламає однаковий міжрядковий інтервал між вправами.
   * **Уніфікація (обов'язково):** усі 5 пояснень модуля структурно ідентичні — однакові теги, однакова кількість абзаців, однакові відступи (8px між `Richtige Antwort` і `Erklärung`), однаковий регістр заголовків. Будь-яка відмінність (зайвий `class="tight"`, `<br>`, інша обгортка) — дефект.
   * **Поширений дефект корпусу (не канон):** пояснення, злите в **один** блок через `<br>` (`<div><b>Richtige Antwort:</b> ...<br><b>Erklärung:</b> ...</div>`) — окремі тести зберігають саме так. Це дефект: губиться 8px-відступ і порушується уніфікація.
4. **Змістовна якість пояснення:**
   * Пояснення посилається на конкретний `TOP` і цитує фрагмент протоколу.
   * Для кожної вправи вказано, **чому інші дві опції хибні** (у живому еталоні це зроблено для кожної вправи — напр. «Antwort b ist falsch, da ...»). Відсутність розбору дистракторів — дефект якості.
* **Критерій завершення:** Кожне пояснення звірено з індексом відповіді, перевірено на відповідність уніфікованому шаблону (два блоки, `<b>`-заголовки, `text-align: justify`, відсутність `class="tight"` і `<br>`) та оцінено на змістовну повноту.

---

### Крок 6. Формування вердикту та звіту

#### Підсумкова таблиця перевірки (обов'язкова в обох варіантах)
Після вердикту **завжди** виводиться зведена таблиця: один рядок на критерій, статус — зелена галочка ✅ (пройдено) або червоний хрестик ❌ (не пройдено). Кольори дають самі emoji ✅/❌. Рядок стає ❌ за будь-якого дефекту в межах критерію. Вердикт «Все окей ✅» — лише коли **всі** рядки ✅.

```markdown
| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 5 вправ (14–18), тип multiple_choice, group-1, points = 3 кожна (всього 15), один спільний стимул з однаковим `id` | ✅ |
| 2 | Опції: у кожній вправі рівно 3 (`a)`/`b)`/`c)` з дужечкою + пробіл + хвіст із крапкою) | ✅ |
| 3 | Оформлення (I1/I2/I3/I5/I6/I7) та нумерація: пласкі абзаци з власним `text-align`, жирні заголовки `TOP N.`, вирівняні по лівому краю, жирні підписи шапки (`Anwesende:`, `Tagesordnungspunkte`, ...), пункти `1.`–`6.` з крапкою, розділювачі `<div><br></div>`, без сирих `\n` | ❌ |
| 4 | Логіка: відповідь випливає з `TOP`, дистрактори спростовуються, питання не дублюються | ✅ |
| 5 | Ключі: `correctAnswerIndexes` збігаються з `Richtige Antwort` (літера з дужечкою + повний хвіст опції) | ✅ |
| 6 | Пояснення: уніфікований двоблоковий формат (`Zu N. (x)):`), без `class="tight"` і `<br>` | ❌ |
```

#### Варіант А: Все гаразд
Якщо всі критерії кроків 2–5 виконано без зауважень, вивести підсумок:
```markdown
### Результат перевірки: Lesen - Teil 4

**Вердикт: Все окей ✅**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 5 вправ (14–18), тип multiple_choice, group-1, points = 3 кожна (всього 15), один спільний стимул з однаковим `id` | ✅ |
| 2 | Опції: у кожній вправі рівно 3 (`a)`/`b)`/`c)` з дужечкою + пробіл + хвіст із крапкою) | ✅ |
| 3 | Оформлення (I1/I2/I3/I5/I6/I7) та нумерація: пласкі абзаци з власним `text-align`, жирні заголовки `TOP N.`, вирівняні по лівому краю, жирні підписи шапки (`Anwesende:`, `Tagesordnungspunkte`, ...), пункти `1.`–`6.` з крапкою, розділювачі `<div><br></div>`, без сирих `\n` | ✅ |
| 4 | Логіка: відповідь випливає з `TOP`, дистрактори спростовуються, питання не дублюються | ✅ |
| 5 | Ключі: `correctAnswerIndexes` збігаються з `Richtige Antwort` (літера з дужечкою + повний хвіст опції) | ✅ |
| 6 | Пояснення: уніфікований двоблоковий формат (`Zu N. (x)):`), без `class="tight"` і `<br>` | ✅ |
```

#### Варіант Б: Виявлено дефекти (Формат «UI Action Checklist»)
Якщо є хоча б одна невідповідність, агент обов'язково формує звіт, орієнтований на **ручне виправлення користувачем через UI адмінки**. Агент не повинен вимагати від користувача редагування сирого коду чи вставки JSON у базу даних. Кожен дефект супроводжується зрозумілим візуальним описом та покроковим списком дій мишкою і клавіатурою:

```markdown
### Результат перевірки: Lesen - Teil 4

**Вердикт: Виявлено дефекти ❌**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура | ✅ |
| 2 | Опції | ✅ |
| 3 | Оформлення (I1/I2/I3/I5/I6/I7) | ✅ |
| 4 | Логіка | ✅ |
| 5 | Ключі | ✅ |
| 6 | Пояснення (уніфікований формат) | ❌ |

#### Defect Card 1: {Зрозумілий опис проблеми, напр.: Пояснення Ü15 має `class="tight"`, тому міжрядковий інтервал відрізняється від канону Teil 1/2}
- **Локація в UI:** {Назва блоку та поля, напр. Блок Lesen → Teil 4 → Gruppe 1 → Explanation (Ü15)}
- **Критерій:** {Код критерію, напр. I4 або E5}

##### 👁️ Візуальний стан в UI (що бачить користувач):
- **Web Preview:** {як це виглядає у веб-перегляді: зайвий/відсутній розрив, вирівнювання, розмір шрифту}
- **Мобільний додаток (Flutter):** {як це відображається або поводиться на смартфоні}
- **Що зміниться після виправлення:** {як саме покращиться вигляд сторінки}

##### 🖱️ Покроковий чеклист виправлення в UI (дії користувача):
1. **Відкрити редактор:** Перейти за посиланням `http://localhost:3000/test/{test-id}`
2. **Знайти елемент:** У дереві тесту вибрати блок **Lesen** → **Teil 4** → **Gruppe 1** → відповідну вправу та поле.
3. **Виконати правку мишкою та клавіатурою:**
   - {Чітка дія, напр.: поставити курсор у перший абзац пояснення «Richtige Antwort» і натиснути кнопку **«Вузький рядок (без відступу знизу)»**, щоб зняти `class="tight"` — тоді інтервал стане як в еталоні Teil 2 → Ü6}
   - {Напр.: у стимулі встановити курсор між двома абзацами TOP 5 і натиснути `Enter`, щоб утворився порожній рядок `<div><br></div>`, як в інших TOP}
   - {Напр.: прибрати зайвий `<br>` між «Richtige Antwort» і «Erklärung», розділивши їх на два окремі абзаци}
4. **Зберегти:** Натиснути кнопку **Save** у верхньому меню.
5. **Перевірити:** Повторно запустити команду `/lesen-teil4-check http://localhost:3000/test/{test-id}`.

##### 📋 Технічні подробиці (для довідки):
- **Поле:** `path.to.field`
- **Фактичний стан:** `{короткий фрагмент}`
- **Очікуваний стан:** `{короткий фрагмент}`
```

---

## 🏛️ Канонічний макет еталона (`original-test-1`)

Фрагмент живого еталона частини `Lesen - Teil 4` для орієнтиру та звірки:

```json
{
  "name": "Teil 4",
  "text": "Mehrfachwahl",
  "order": 3,
  "timeMinutes": 14,
  "id": "uuid-teil-4",
  "exercises": [
    {
      "continuousIndex": 14,
      "order": 0,
      "group": "group-1",
      "pathLabel": "Lesen - Teil 4 - Gruppe 1 - Übung 14",
      "skill": "lesen",
      "type": "multiple_choice",
      "points": 3,
      "text": "<div style=\"text-align: justify;\">Lesen Sie das Protokoll und die Aufgaben 14–18. Welche Antwort (a, b oder c) passt am besten?</div><div style=\"text-align: justify;\">Markieren Sie Ihre Lösungen auf dem Antwortbogen.</div>",
      "questionText": "<div style=\"text-align: justify;\">Das Protokoll</div>",
      "correctAnswerIndexes": [2],
      "options": [
        { "id": "uuid-opt-14a", "text": "a) der letzten Sitzung ist nach Überarbeitung genehmigt." },
        { "id": "uuid-opt-14b", "text": "b) nennt die Teilnehmer der Januar-Sitzung." },
        { "id": "uuid-opt-14c", "text": "c) wird heute von Frau Schäfer geschrieben." }
      ],
      "explanation": "<div style=\"text-align: justify;\"><b>Richtige Antwort:</b> c) wird heute von Frau Schäfer geschrieben.</div><div style=\"text-align: justify;\"><b>Erklärung:</b> Zu 14. c): Im Kopf des Protokolls steht unter den Anwesenden explizit: „Protokollantin: Volha Schäfer“. Das bedeutet, sie verfasst den Text der heutigen Sitzung. Antwort a) ist falsch, da das Protokoll vom 15.01. ohne Änderungen genehmigt wurde.</div>",
      "groupContentOrder": ["26bb97b3-2ae4-4926-9f3c-7a85857c0a4a"],
      "groupTextStimuli": [
        {
          "id": "26bb97b3-2ae4-4926-9f3c-7a85857c0a4a",
          "name": "Text 1",
          "content": "<div style=\"text-align: justify;\">Februar 20XX, 10.00–11.45 Uhr</div><div style=\"text-align: justify;\">Konferenzraum 7, Ort: Neuburger Allee 28, 87341 Ballhausen</div><div><br></div><div style=\"text-align: justify;\"><b>Anwesende:</b></div><div style=\"text-align: justify;\">Maria Loppinet (ML, Geschäftsführung), Lukas Meier (LM, Leitung Einkauf), Magda Nauner (MN, Leitung Personal), Gert Schrader (GS, Leitung Produktion), Peter Schuldt (PS, Leitung Verkauf), Katja Stevens (KS, Leitung Qualitätskontrolle), Volha Schäfer (VS, Leitung Finanzen)</div><div style=\"text-align: justify;\"><b>Gast:</b> Wanda Lubic (WL, IT-Beauftragte)</div><div style=\"text-align: justify;\"><b>Sitzungsleitung:</b> Magda Nauner</div><div style=\"text-align: justify;\"><b>Protokollantin:</b> Volha Schäfer</div><div><br></div><div style=\"text-align: justify;\"><b>Tagesordnungspunkte</b></div><div style=\"text-align: justify;\">1. Begrüßung und Genehmigung des letzten Protokolls</div><div style=\"text-align: justify;\">2. Stand des Projekts „Fertigungsanlage“</div><div style=\"text-align: justify;\">3. Berichte</div><div style=\"text-align: justify;\">4. Neue Mitarbeiterinnen und Mitarbeiter</div><div style=\"text-align: justify;\">5. Update der Software</div><div style=\"text-align: justify;\">6. Sonstiges</div><div><br></div><div style=\"text-align: left;\"><b>TOP 1. Begrüßung und Genehmigung des letzten Protokolls</b></div><div style=\"text-align: justify;\">MN begrüßt Frau Loppinet und alle Leiterinnen und Leiter zur heutigen Sitzung. Sie bittet um Genehmigung des Protokolls der letzten Sitzung. Nach Handzeichen wird das Protokoll der Sitzung vom 15.01. ohne weitere Änderungen und Ergänzungen einstimmig genehmigt.</div><div><br></div><div style=\"text-align: left;\"><b>TOP 2. Stand des Projekts „Fertigungsanlage“</b></div><div style=\"text-align: justify;\">LM gibt einen Überblick zum Projekt „Fertigungsanlage“. Er berichtet über den Auftrag an eine Firma aus Italien, die bereits ähnliche Anlagen hergestellt und aufgebaut hat. Die italienische Firma kommt nächsten Monat, um sich vor Ort ein Bild von unseren Werkshallen II und IV zu machen, wo die Anlage stehen soll. Der genaue Termin steht noch nicht fest. Wenn Werkshalle II oder IV als geeignet erscheint, wird unmittelbar mit der Herstellung der Fertigungsanlage in Italien begonnen. Die Montage der Anlage ist dann einige Monate später. Wie geplant soll die neue Fertigungsanlage im folgenden Frühjahr betriebsbereit sein. Sollte keine der beiden Werkshallen für den Aufbau der Fertigungsanlage groß genug sein, müssten wir zuerst eine komplett neue Werkshalle auf dem südlichen Werksgelände errichten lassen. Dadurch könnte sich die Inbetriebnahme einer neuen Fertigungsanlage um mindestens 8 bis 9 Monate verschieben.</div><div><br></div><div style=\"text-align: left;\"><b>TOP 3. Berichte</b></div><div style=\"text-align: justify;\">GS berichtet über die ohne große Probleme laufende Produktion der Metallkästen und Metallgehäuse, die sehr nachgefragt sind. Bei noch größerer Nachfrage nach Metallgehäusen könnte jedoch die derzeitige Fertigungsanlage nicht ausreichen. GS freut sich daher über die Planung einer neuen Fertigungsanlage.</div><div><br></div><div style=\"text-align: justify;\">PS legt neue Verkaufszahlen vor, die im letzten Quartal 20 Prozent über dem vergleichbaren Quartal des Vorjahrs liegen. Besonders die Metallgehäuse für den Hochbau zeigen sehr gute Verkaufszahlen. PS erwähnt hier einen großen Auftrag aus Kasachstan, der für das hohe Auftragsvolumen ausschlaggebend ist.</div><div><br></div><div style=\"text-align: left;\"><b>TOP 4. Neue Mitarbeiterinnen und Mitarbeiter</b></div><div style=\"text-align: justify;\">MN nennt die Namen von fünf neuen Mitarbeiterinnen und Mitarbeitern, drei Frauen und zwei Männern, die ab dem 1. des Monats im Betrieb in Vollzeit tätig sind.</div><div><br></div><div style=\"text-align: left;\"><b>TOP 5. Update der Software</b></div><div style=\"text-align: justify;\">WL spielt am kommenden Freitag ab 19 Uhr ein Software-Update auf unser Computersystem. Daher darf am Freitag ab 19 Uhr niemand am Computer arbeiten.</div><div><br></div><div style=\"text-align: justify;\">Die leicht überarbeitete Software hat einige Neuerungen. Allen Mitarbeiterinnen und Mitarbeitern werden diese Neuerungen in einem halbtägigen Info-Workshop demonstriert. Es wird zeitversetzte Workshops geben. Die Termine dafür werden noch bekannt gegeben.</div><div><br></div><div style=\"text-align: left;\"><b>TOP 6. Sonstiges</b></div><div style=\"text-align: justify;\">ML berichtet über den Stand der Planung eines Sommerfests, das etwas größer als in den vergangenen Jahren sein soll. Alle wichtigen Kunden und großen Lieferanten werden eingeladen. ML bittet alle Leiterinnen und Leiter, sich den 31. Juli freizuhalten. Der Ort steht auch schon fest. ML möchte ihn aber noch nicht nennen. Es soll eine Überraschung für alle sein, da der 31. Juli auch ihr 60. Geburtstag ist, den sie mit allen feiern möchte.</div>"
        }
      ],
      "textStimuli": [],
      "mediaStimuli": [],
      "groupMediaStimuli": [],
      "contentOrder": []
    }
  ]
}
```

> У прикладі для Ü15–Ü18 показано скорочено; у живому документі `groupTextStimuli` присутній в **усіх п'яти** вправах з тим самим `id` і тим самим `content`.
>
> **Примітки щодо живого еталона:** станом на **2026-09-18** і **2026-09-20** живий документ `original-test-1` приведено до канону (правки внесено **в контент Firestore**, код не чіпався). Нижче — перелік відхилень, які він мав раніше. Вони лишаються корисними як **каталог реальних дефектів корпусу**, але **не** як канон:
> 1. Усі 5 пояснень мали `class="tight"` на блоці «Richtige Antwort» — порушення I4 (0px замість 8px відступу між «Richtige Antwort» і «Erklärung»).
> 2. У TOP 5 два сусідні абзаци (`...am Computer arbeiten.` і `Die leicht überarbeitete Software...`) були злиті без розділювача `<div><br></div>` — порушення I2 («стіна тексту»).
> 3. У шапці була зайва кома: `Gast: Wanda Lubic (WL, IT-Beauftragte),`.
> 4. Стимул мав **вкладену** `justify`-обгортку замість пласких абзаців — порушення I5 (Крок 3, п. 4). Саме це давало «обгризені края» після збереження в адмінці.
> 5. Шапка мала **нежирні** підписи `Anwesende:`, `Gast:`, `Sitzungsleitung:`, `Protokollantin:` і `Tagesordnungspunkte` — порушення I6 (правило чинне з **2026-09-20**; тоді ж виправлено в усіх 5 копіях). Жирними були лише `TOP 1–6`.
> 6. Заголовки `TOP 1–6` мали `text-align: justify` — порушення I7 (правило чинне з **2026-09-20**; тоді ж замінено на `text-align: left` в усіх 5 копіях). Виправлено **в контенті Firestore**, код не чіпався.
>
> Поточний стан стимулу (для швидкої звірки): 4966 символів, `text-align: justify` 22 рази, `text-align: left` 6 разів (усі заголовки `TOP 1–6`), `<b>` 11 разів (по одному на кожен `TOP 1–6` плюс 5 підписів шапки), розділювачів `<div><br></div>` 10 разів, вкладених обгорток немає.
>
> Єдине відхилення, яке лишається і **вимогою не є**: у шапці немає рядка-заголовка `Protokoll` — документ починається одразу з дати. В інших тестах корпусу цей рядок є; для нового контенту канонічно починати протокол із заголовка.

---

## 🚫 Чого НЕ вважати дефектом (Архітектурні винятки)

1. **Однакова буква відповіді в кількох вправах:** у Teil 4 немає правила «різних літер» (на відміну від Teil 1). Живий еталон має всі п'ять відповідей `c` — це норма.
2. **`questionText` наявний і є іменниковою темою:** у Teil 4 він обов'язковий, і це не дубль стимулу. Тема без дієслова — канон, а не обірване речення.
3. **Повторення спільного стимулу в усіх 5 вправах:** `groupTextStimuli` дублюється навмисно; вимога — однаковий `id` → однаковий `content` (D3).
4. **Вкладена `justify`-обгортка стимулу — ЦЕ ДЕФЕКТ (I5), а не канон.** Раніше скіл описував її як канон; це було помилкою. Обгортка виглядає правильно лише в браузері (CSS успадковує `text-align`), але редактор адмінки її руйнує — див. Крок 3, п. 4. **Не** виправдовувати її тим, що санітайзер не розгортає обгортку зі `style`: санітайзер справді лишає її як є, і саме тому дефект доходить до редактора неушкодженим.
5. **`justify` на однорядкових блоках** (інструкція, `questionText`, підписи шапки): нешкідливий — вирівнювання по ширині не діє на останній рядок абзацу. Відсутність `justify` на довгому багаторядковому абзаці — навпаки, дефект. **Виняток — заголовки `TOP N`:** там канонічний саме `left`, а не `justify` (I7).
6. **Легасі-розмітка:** еталон зберігає Teil 4 у `<div>`/`<b>`; канонічний запис редактора — `<p>`/`<strong>`. Обидві форми рендеряться ідентично, тож розбіжність тегів (`div`<->`p`, `b`<->`strong`) **сама по собі** дефектом не є. Дефект — це втрата самої стильової ознаки: **відсутній `text-align: justify`** на довгому абзаці, **`justify` на заголовку `TOP N`** замість `left` (I7), **нежирний заголовок** `TOP N` (I3) або **нежирний підпис шапки** (I6), зайвий **`class="tight"`** у поясненні.
7. **Порожні `textStimuli` / `mediaStimuli` / `groupMediaStimuli` / `contentOrder`:** семантично порожньо; головне — `groupTextStimuli` з правильним стимулом.
8. **Порядок ключів у JSON-об'єкті:** порядок властивостей не має значення, якщо самі ключі та їх типи валідні.
9. **UUID-ідентифікатори:** значення UUID для `id` вправ, опцій та стимулів мають бути унікальними новими UUIDv4 (не копіями з `original-test-1`). Один і той самий `id` стимулу в усіх 5 вправах — навмисно і коректно.
10. **Нумерований перелік пунктів під `Tagesordnungspunkte` — не жирний.** `1. Begrüßung ...` ... `6. Sonstiges` — це зміст, а не підпис; вимога I6 на них не поширюється. Проте за стандартом нумерації пункти обов'язково повинні містити крапку після цифри (`1.`, `2.` тощо; голі цифри без крапки є дефектом). Так само не жирняться рядок дати/часу й рядок місця. Жирними мусять бути лише підписи (`Anwesende:`, `Gast:`, `Sitzungsleitung:`, `Protokollantin:`, `Tagesordnungspunkte`) і заголовки `TOP N.`.
11. **`text-align: left` на заголовку `TOP N` — канон, а не «зайвий стиль».** Не флагувати й не прибирати як надлишковий: рендериться він ідентично до повної відсутності стилю, але явний `left` — єдина форма, що переживає round-trip редактора (`text-align` успадковується, тож порожній `style` віддав би заголовок батьківській обгортці).
12. **Дужка `a)` — обов'язкова й для довгих опцій; подвійний маркер у рендері — прийнята норма.** Рішення Gefolgwar **2026-09-21**: скіл є джерелом істини, дані приводяться до нього. `web-app/src/components/admin/preview/exercises/OptionRow.tsx` і `lib/ui/exercises/exercise_card.dart` **не зрізають із тексту опції нічого** (правило 2026-09-22: рендер показує рівно те, що набрав автор; бейдж-літера малюється окремо). Тож `"a) Text"` малюється як **`A   a) Text`**, а `"a Text"` — як `A   a Text` — і у Веб-перегляді, і на телефоні (доведено React-SSR-пробником на реальному `OptionRow`).
    * **Не флагувати це як дефект контенту і не «лагодити» зняттям дужки** — дужка канонічна, а подвійний маркер прийнято як норму рендера. Стосується лише **довгих** опцій; короткі (усі `text.trim().length <= 3`) рендеряться квадратом-сіткою і теж показують авторський текст дослівно: `a)` лишається `a)` (до 2026-09-22 квадрат робив `.toUpperCase()` і давав `A)`).
