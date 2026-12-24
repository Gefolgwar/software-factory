---
name: lesen-teil1-check
description: Валідація та QA-аудит модуля Lesen - Teil 1 - Gruppe 1 у тестах Deutsch B2 Beruf ExamDE (структура, оформлення, ключі, логіка, пояснення).
disable-model-invocation: true
---

# Валідація модуля `Lesen - Teil 1 - Gruppe 1` (`/lesen-teil1-check`)

Цей скіл виконує вичерпний QA-аудит виключно для частини **Lesen — Teil 1 — Gruppe 1** (вправи з `continuousIndex` 1–5, тип завдання: `Zuordnungsaufgabe`). 

Скіл повністю автономний: містить усі критерії, правила розмітки, інваріанти та канонічний макет еталона (`original-test-1`). Він не потребує зовнішніх скриптів чи допоміжних файлів.

---

## 🎯 Мета та кінцевий результат

Агент аналізує надані дані тесту (JSON, шлях до файлу або ID тесту), перевіряє кожне поле модуля `Lesen - Teil 1 - Gruppe 1` за 5 рівнями перевірки, і видає один із двох вердиктів:
1. **«Все окей ✅»** — якщо всі поля, розмітка, логіка, ключі та пояснення відповідають стандартам.
2. **Звіт про дефекти у форматі «UI Action Checklist»** — якщо знайдено будь-які розбіжності, агент видає зрозуміле пояснення візуального впливу в UI (Web Preview та Mobile) і покроковий чеклист дій мишкою та клавіатурою для виправлення безпосередньо в редакторі адмінки (без редагування коду чи JSON).

---

## 📋 Покроковий процес аудиту (Execution Pipeline)

Кожен крок має чіткий критерій завершення (**Completion Criterion**). Не переходьте до наступного кроку, доки не виконано поточний.

### Крок 1. Отримання та виділення даних (Ingestion)
1. Отримати дані цільового тесту з вхідного повідомлення:
   * якщо передано JSON об'єкт/фрагмент — використати його;
   * якщо передано шлях до файлу (наприклад, у `D:/TMP/` або в репозиторії) — прочитати його через `Read`;
   * якщо передано ID тесту або URL (наприклад, `http://localhost:3000/test/original-test-2` або `original-test-2`) — знайти відповідний актуальний JSON-файл тесту.
2. Локалізувати модуль: блок `Lesen` (`title: "Lesen"`), частина `Teil 1` (`name: "Teil 1"`), вправи `continuousIndex: 1..5`.
* **Критерій завершення:** Знайдено об'єкт `Teil 1` та масив із 5 вправ (індекси 1, 2, 3, 4, 5).

---

### Крок 2. Структурні інваріанти та метадані
Перевірити базові константи згідно зі специфікацією B2 Beruf:
1. **Кількість вправ:** Рівно 5 вправ (`continuousIndex` від 1 до 5, `order` від 0 до 4).
2. **Параметри частини:** `name: "Teil 1"`, `text: "Zuordnungsaufgabe"`, `order: 0`, `timeMinutes: 11` (або позитивне число). `text` — **чистий рядок без HTML**: поле редагується в адмінці як `<textarea>` («Інструкція до частини»), і до першого `onBlur` там видно рівно те, що збережено. Запис `<div>Zuordnungsaufgabe</div>` (так було в `original-test-10`, `original-test-11`, `original-test-12`) показує адміністратору літеральні теги; рендер у Preview при цьому однаковий (теги зрізає `sanitizePlainTextMultiline`), тому дефект видно лише в редакторі — але це дефект збереження, а не оформлення.
3. **Група:** Кожна вправа має `group: "group-1"`.
4. **Тип та навичка:** Кожна вправа має `type: "single_choice"`, `skill: "lesen"`.
5. **Бали:** Кожна з 5 вправ має рівно `points: 3` (сумарно за Teil 1 — рівно 15 балів).
6. **Опції та нумерація:** Кожна вправа має рівно 8 опцій у форматі літери з закриваючою круглою дужкою: `"a)"`, `"b)"`, `"c)"`, `"d)"`, `"e)"`, `"f)"`, `"g)"`, `"h)"` (строго літера + дужка, без крапок: `"a)"`, `"b)"` тощо). Кожна опція має унікальний `id`.
7. **Мітки шляху:** `pathLabel: "Lesen - Teil 1 - Gruppe 1 - Übung 1"` ... `"Lesen - Teil 1 - Gruppe 1 - Übung 5"` (згідно з контрактом `locationAddress`).
8. **Порожні поля:** `questionText` відсутній або порожній (це специфіка Zuordnung — ситуації знаходяться у спільному стимулі); `textStimuli: []`, `mediaStimuli: []`, `groupMediaStimuli: []`. `contentOrder` — або `[]`, або поле відсутнє: обидва стани рівноправні в корпусі (`[]` у тестів 1, 3; відсутнє в решти), бо порожній масив і відсутній ключ рендеряться однаково.
* **Критерій завершення:** Всі структурні поля перевірено на відповідність типам, числам та константам.

---

### Крок 3. Оформлення та верстка тексту (Typography, HTML та UI)
Перевірити правила оформлення текстових полів відповідно до стандартів I1/I2 та їхньої поведінки в інтерфейсі (Web Preview і Flutter Mobile):
1. **Інструкція завдання (`text` вправи):**
   * Повинна містити канонічний текст інструкції, розбитий по `<div>`:
     ```html
     <div>Sie lesen online in einer Wirtschaftszeitung und möchten Ihren Freunden einige Artikel schicken.</div><div>Entscheiden Sie, welcher Artikel a–h zu welcher Person 1–5 passt.</div><div>Markieren Sie Ihre Lösungen auf dem Antwortbogen</div>
     ```
   * `<div>` тут — родина тегів, а не догма: `<p>` рендериться **побайтово ідентично** (`.preview-html p, .preview-html div` в `globals.css` дають однаковий `margin-bottom`; `stimuli_widget.dart` обробляє `p` і `div` однією гілкою). У корпусі `<p>`-інструкції — не рідкість (≈110 полів, зокрема Lesen Teil 2 тестів 1–2 і більшість тестів 4–9). Тому родина тегів інструкції **не є дефектом**; дефект — це змінений **текст**, сирий `\n` без обгортки або примусовий `text-align: justify;`.
   * Не допускаються сирі нерозгорнуті символи нового рядка `\n` без HTML-обгортки.
   * Рядки інструкції не повинні мати примусового `text-align: justify;`, щоб короткі рядки не розтягувалися неприродно з великими розривами між словами.
2. **Спільний стимул (`groupTextStimuli`):**
   * Має бути присутній у вправах групи (або транслюватися через спільний ID).
   * Повинен мати `id` (UUID), `name: "Text 1"`.
   * **Структура ситуацій 1–5:** Кожна ситуація — окремий блок `<div><b>N.</b> Текст ситуації</div>` (де N = 1, 2, 3, 4, 5 — цифра **обов'язково з крапкою**: `1.`, `2.`, `3.`, `4.`, `5.`; голі цифри без крапки `<b>1</b>` або цифри з дужкою `1)` суворо заборонені).
   * **Розділювач:** Між блоком ситуацій та блоком статей обов'язково стоїть порожній рядок-розділювач: `<div><br></div>`.
   * **Структура статей a–h (Газетний стиль — одна тісна одиниця):** Рівно 8 коротких статей/анотацій. Кожна стаття є однією монолітною логічною одиницею: заголовок і тіло розміщуються як окремі, незалежно вирівняні рядки **без блочного вертикального розриву між ними** (завдяки `class="tight"` на рядку заголовка):
     1. **Жирний заголовок статті (вузький рядок, вирівнювання по лівому краю):** Літера з дужкою `<strong>{letter})</strong>` та жирний заголовок `<strong>{Заголовок статті}</strong>` оформлюються в канонічному вузькому блоці `class="tight"` з вирівнюванням **по лівому краю**:
        ```html
        <p style="text-align: left;" class="tight"><strong>{letter})</strong> <strong>{Заголовок статті}</strong></p>
        ```
        (Легасі-еквівалент: `<div style="text-align: left;" class="tight"><b>{letter})</b> <b>{Заголовок статті}</b></div>`). Літера **обов'язково** має закриваючу дужку (`a)`, `b)`, `c)`, `d)`, `e)`, `f)`, `g)`, `h)`; голі літери без дужки `a` чи літери з крапкою `a.` заборонені).
        Завдяки `class="tight"` заголовок має нульовий відступ знизу (`margin-bottom: 0`), тому основний текст прилягає до нього безпосередньо.
     2. **Основний текст статті (вирівнювання по ширині):** Текст статті (з маркером `mehr ...`) оформлюється наступним рядком з обов'язковим вирівнюванням **по ширині**:
        ```html
        <p style="text-align: justify;">{Основний текст статті} mehr ...</p>
        ```
        (Легасі-еквівалент: `<div style="text-align: justify;">{Основний текст статті} mehr ...</div>`).
        **Маркер `mehr ...` обов'язковий і має рівно таку форму** — слово `mehr`, один пробіл, три окремі крапки, і він стоїть останнім у тілі статті. Дефекти: розріджена форма `mehr . . .` (крапки через пробіли — так було в 8 тілах `original-test-6`) і злита форма `mehr...` (без пробілу — 8 тіл `original-test-7`). Обидві рендеряться в Preview як є, тож рядок виглядає не так, як у решти корпусу. Якщо маркера немає зовсім (8 тіл у `original-test-8`, `original-test-10`, `original-test-11`), він дописується в кінець тіла — саме так, як він стоїть у канонічних тестах 1–5, 9, 12. Тіло, що закінчується знаком питання, теж приймає маркер (`Kann der Chef das verbieten? mehr ...` — `original-test-9`, стаття d).
     3. **Розділювачі між статтями:** Між сусідніми статтями обов'язково розміщено порожній рядок-розділювач: `<p><br></p>` (або легасі `<div><br></div>`).
   * **Заборона розірваної форми (Split form defect):** Забороняється оформлювати заголовок як звичайний параграф без `class="tight"`. Без `class="tight"` між заголовком і текстом статті виникає зайвий 8px вертикальний розрив, який розбиває компактний газетний макет статті.
   * **Заборона злитої форми (Merged form defect):** Забороняється тримати заголовок і тіло в одному блоці, розділені `<br>`: `<div style="text-align: justify;"><b>a</b> <b>Заголовок</b><br>Текст…</div>` (так було в усіх 8 статтях `original-test-10`, `original-test-11`, `original-test-12`). Через спільний `text-align: justify;` заголовок розтягується по ширині — саме те, що забороняє I1, — а сам заголовок не має ані власного `left`, ані `class="tight"`. Така форма розкладається на два блоки: канонічний заголовок + тіло з `justify`.
   * **Правила вирівнювання (I1):**
     - **Заголовки статей (жирні):** Обов'язково вирівнюються **по лівому краю** (`style="text-align: left;"`). Забороняється розтягувати заголовок по ширині (`justify`), щоб між короткими словами назви статті не утворювалися неприродні пробіли.
     - **Тіло статті:** Обов'язково має вирівнювання **по ширині** (`style="text-align: justify;"`), щоб правий край був рівним і охайним («газетна колонка»).
   * **Розділювачі між статтями:** Між сусідніми статтями обов'язково розміщено `<p><br></p>` (або `<div><br></div>`).
   * **Заборона «стіни тексту» (I2):** Абзаци не повинні зливатися через `<br><br>` всередині одного блоку. Кожен рядок/абзац — свій `<p>`/`<div>`, порожній рядок — `<p><br></p>`/`<div><br></div>`.
   * **Ізоляція та парність тегів:** Кожен тег `<p>`/`<div>` повинен обов'язково закриватися `</p>`/`</div>` перед наступним блоком чи розділювачем. Неприпустимо відкривати блок і залишати його незакритим.
   * **Єдиний стандарт нумерації (обов'язкове правило проєкту):**
     - Якщо число/цифра — **обов'язково з крапкою**: наприклад, `1.`, `2.`, `3.`, `4.`, `5.`.
     - Якщо літера — **обов'язково з дужечкою (закриваючою дужкою)**: наприклад, `a)`, `b)`, `c)`, `d)`, `e)`, `f)`, `g)`, `h)`.
     - Це правило діє **скрізь**: у стимулах (номери ситуацій `1.`–`5.`, заголовки статей `a)`–`h)`), у прикладах відповідей (Beispiel), у самих варіантах відповідей (`options[].text`: `"a)"` ... `"h)"`), а також у поясненнях (`explanation`).
* **Критерій завершення:** Усі HTML-теги перевірено на коректність, парність, відсутність Markdown-символів (`**`, `##`) та відповідність правилам абзаців і вирівнювання.

---

### Крок 4. Логіка, повнота завдання та взаємне блокування
Перевірити змістовну та методичну коректність завдання B2 Beruf:
1. **Повнота стимулу:**
   * У стимулі присутні описи проблем/інтересів рівно для 5 людей: `1`, `2`, `3`, `4`, `5`.
   * У стимулі присутні описи рівно 8 статей: `a`, `b`, `c`, `d`, `e`, `f`, `g`, `h`. Кожна містить заголовок, текст і маркер `mehr ...`.
2. **Взаємне блокування (Mutual Exclusivity, правило E4):**
   * Жодна стаття `a–h` не може бути правильною відповіддю для двох різних людей.
   * Масив правильних відповідей по 5 вправах повинен містити **5 різних літер**.
   * Рівно **3 статті є дистракторами** (зайвими статтями), які не підходять жодній із 5 осіб.
3. **Однозначність та логічна відповідність (правило E6):**
   * Для кожної людини 1–5 призначена стаття повинна прямо й без двозначності задовольняти її конкретну потребу чи запитання.
   * Жоден із 3 дистракторів не повинен підходити будь-якій особі 1–5 краще, ніж обрана правильна стаття.
* **Критерій завершення:** Звірено унікальність розподілу статей між особами 1–5; підтверджено відсутність дублювання відповідей та однозначність вибору.

---

### Крок 5. Ключі відповідей та оформлення пояснень (Explanations)
Перевірити поле `explanation` для кожної з 5 вправ:
1. **Наявність:** Кожна вправа (1..5) зобов'язана мати заповнене поле `explanation`.
2. **Збіг індексу та букви (правило E5):**
   * `correctAnswerIndexes`: масив з одного числа від `0` до `7`.
   * `0 -> a)`, `1 -> b)`, `2 -> c)`, `3 -> d)`, `4 -> e)`, `5 -> f)`, `6 -> g)`, `7 -> h)`.
   * Текст у `Richtige Antwort: {letter})` мусить **ідеально збігатися** з варіантом відповіді `options[index].text` (літера обов'язково з закриваючою круглою дужкою: `a)`, `b)` тощо).
3. **Канонічний формат `explanation` — уніфікований (еталон: `Lesen - Teil 2 - Gruppe 1 - Übung 6`):**
   ```html
   <p><strong>Richtige Antwort:</strong> {letter})</p><p style="text-align: justify;"><strong>Erklärung:</strong> Text {letter}): {Текст пояснення}</p>
   ```
   * Рівно **два** послідовні `<p>`-блоки:
     - перший — короткий рядок відповіді: **без** `style` і **без** `class="tight"`;
     - другий — довгий абзац пояснення: обов'язковий `style="text-align: justify;"`, теж **без** `class="tight"`.
   * Назва статті `Text {letter}:` стоїть на початку другого абзацу, далі — текст пояснення в тому самому абзаці (без `<br>`-розділювача).
   * `<br>`-розділювач між «Richtige Antwort» і «Erklärung» **не** використовується — це окремі абзаци.
   * `class="tight"` у поясненні **заборонений**: він дає 0px нижній відступ і ламає однаковий міжрядковий інтервал між вправами.
   * Жирні заголовки — `<strong>Richtige Antwort:</strong>` та `<strong>Erklärung:</strong>`.
   * **Уніфікація (обов'язково):** усі 5 пояснень модуля структурно ідентичні — однакові теги, однакова кількість абзаців, однакові відступи (8px між `Richtige Antwort` і `Erklärung`), однаковий регістр заголовків. Будь-яка відмінність (зайвий `class="tight"`, `<br>`, інша обгортка) — дефект.
   * Легасі-`<div>`/`<b>` рендериться ідентично, тож сам по собі не є дефектом, але канонічний запис — двоабзацний `<p>`/`<strong>`.
   * **Форми-попередники, які трапляються в корпусі** (усі приводяться до канону в тому ж прогоні, бо інакше міжрядковий інтервал і структура різняться між вправами):
     - три `<p class="tight">`-блоки: `Richtige Antwort: {letter}` (гола літера), потім `Erklärung: {Ім'я}: Lösung {letter}`, потім тіло — `original-test-6`; середній блок тут **чисте дублювання** відповіді й відкидається;
     - те саме, але середній блок — `Erklärung: {N}: {letter}` (`original-test-9`);
     - чотири `<p>`-блоки, де третій — `Passender Artikel: {letter} ({Заголовок})` (`original-test-7`): інформативний, тому вливається в абзац як є, а не відкидається;
     - два `<p>`-блоки, де другий — `Erklärung: {N}. {Ім'я} & Artikel {letter}: {текст}` (`original-test-8`): номер і префікс `{Ім'я} & Artikel {letter}:` знімаються, їх заступає канонічний `Text {letter}): `;
     - один `<div>` з `<br>`-розривами (`original-test-10`, `original-test-11`, `original-test-12`): номер ситуації в префіксі може бути **відсутній** (У1 `original-test-10`) — це не привід вважати форму невідомою.
   * **Лапки в поясненні — типографські**: `„…“`, як у стимулі й у канонічних тестах 1–5. Прямі `"…"` (Ü5 `original-test-11`; усі 5 пояснень `original-test-12`) — дефект набору, який видно в Preview як різнобій зі стимулом того ж тесту. Решта пояснень цих тестів лапок не містить узагалі — це норма, а не привід щось доточувати.
   * **Друкарські покручі в поясненні** — дефект змісту, а не стилю: `einen rein functionates Arbeitsplatz` (`original-test-9`, Ü4) читається як німецьке слово, але ним не є.
4. **Змістовна якість пояснення:**
   * Пояснення повинно чітко зв'язувати ситуацію людини (її ім'я, сумніви чи цілі) зі змістом та заголовком статті.
* **Критерій завершення:** Кожне пояснення звірено з індексом відповіді, перевірено на відповідність уніфікованому шаблону (два `<p>`-блоки, `<strong>`-заголовки, `text-align: justify` на другому абзаці, відсутність `class="tight"`) та оцінено на змістовну повноту.

---

### Крок 6. Формування вердикту та звіту

#### Підсумкова таблиця перевірки (обов'язкова в обох варіантах)
Після вердикту **завжди** виводиться зведена таблиця: один рядок на критерій, статус — зелена галочка ✅ (пройдено) або червоний хрестик ❌ (не пройдено). Кольори дають самі emoji ✅/❌. Рядок стає ❌ за будь-якого дефекту в межах критерію. Вердикт «Все окей ✅» — лише коли **всі** рядки ✅.

```markdown
| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 5 вправ (1–5), тип single_choice, group-1, points = 3 кожна (всього 15) | ✅ |
| 2 | Опції: у кожній вправі 8 опцій a)–h) (літера з дужечкою: `"a)"`...`"h)"`) | ✅ |
| 3 | Оформлення (I1/I2) та нумерація: ситуації 1.–5. з крапкою, статті a)–h) з дужкою, заголовок `class="tight"` ліворуч + тіло justify, розділювачі на місці | ❌ |
| 4 | Логіка: 5 осіб, 8 статей, взаємне блокування (5 різних статей, 3 дистрактори) | ✅ |
| 5 | Ключі: `correctAnswerIndexes` збігаються з `Richtige Antwort` (літера з дужкою) | ✅ |
| 6 | Пояснення: уніфікований двоабзацний формат (`<p>` + `<p style="text-align: justify;">`), без `class="tight"` | ❌ |
```

#### Варіант А: Все гаразд
Якщо всі критерії кроків 2–5 виконано без зауважень, вивести підсумок:
```markdown
### Результат перевірки: Lesen - Teil 1 - Gruppe 1

**Вердикт: Все окей ✅**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 5 вправ (1–5), тип single_choice, group-1, points = 3 кожна (всього 15) | ✅ |
| 2 | Опції: у кожній вправі 8 опцій a)–h) (літера з дужечкою: `"a)"`...`"h)"`) | ✅ |
| 3 | Оформлення (I1/I2) та нумерація: ситуації 1.–5. з крапкою, статті a)–h) з дужкою, заголовок `class="tight"` ліворуч + тіло justify, розділювачі на місці | ✅ |
| 4 | Логіка: 5 осіб, 8 статей, взаємне блокування (5 різних статей, 3 дистрактори) | ✅ |
| 5 | Ключі: `correctAnswerIndexes` збігаються з `Richtige Antwort` (літера з дужкою) | ✅ |
| 6 | Пояснення: уніфікований двоабзацний формат (`<p>` + `<p style="text-align: justify;">`), без `class="tight"` | ✅ |
```

#### Варіант Б: Виявлено дефекти (Формат «UI Action Checklist»)
Якщо є хоча б одна невідповідність, агент обов'язково формує звіт, орієнтований на **ручне виправлення користувачем через UI адмінки**. Агент не повинен вимагати від користувача редагування сирого коду чи вставки JSON у базу даних. Кожен дефект повинен супроводжуватися зрозумілим візуальним описом та покроковим списком дій мишкою і клавіатурою:

```markdown
### Результат перевірки: Lesen - Teil 1 - Gruppe 1

**Вердикт: Виявлено дефекти ❌**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура | ✅ |
| 2 | Опції | ✅ |
| 3 | Оформлення (I1/I2) | ✅ |
| 4 | Логіка | ✅ |
| 5 | Ключі | ✅ |
| 6 | Пояснення (уніфікований формат) | ❌ |

#### Defect Card 1: {Зрозумілий опис проблеми, наприклад: Пояснення Ü3 має `class="tight"`, тому міжрядковий інтервал відрізняється від Ü6-еталона}
- **Локація в UI:** {Назва блоку та поля, напр. Блок Lesen → Teil 1 → Task Content / Text 1}
- **Критерій:** {Код критерію, напр. I1/I2 або E5}

##### 👁️ Візуальний стан в UI (що бачить користувач):
- **Web Preview:** {як це виглядає у веб-перегляді: зайвий блочний розрив 8px між заголовком і тілом статті або заголовок розтягнутий по ширині}
- **Мобільний додаток (Flutter):** {як це відображається або поводиться на смартфоні: розрив між назвою статті та її текстом порушує компактний газетний вигляд}
- **Що зміниться після виправлення:** {заголовок статті стоїть впритул над текстом без вертикального розриву як єдина монолітна одиниця, заголовок вирівняний ліворуч, а текст — по ширині}

##### 🖱️ Покроковий чеклист виправлення в UI (дії користувача):
1. **Відкрити редактор:** Перейти за посиланням `http://localhost:3000/test/{test-id}`
2. **Знайти елемент:** У дереві тесту вибрати блок **Lesen** → **Teil 1** → відкрити поле **Task Content** (або відповідну вправу).
3. **Виконати правку мишкою та клавіатурою:**
   - Встановити курсор у рядок заголовка статті (напр. «a Vom Geben und Nehmen») і натиснути кнопку **«Вузький рядок (без відступу знизу)»** на панелі інструментів (або при введенні з клавіатури натиснути `Shift + Enter` наприкінці заголовка), щоб прибрати вертикальний відступ між заголовком і текстом статті.
   - Переконатися, що рядок заголовка вирівняний **по лівому краю** (кнопка «Align Left»).
   - Встановити курсор у текст статті та переконатися, що він вирівняний **по ширині** (кнопка «Align Justify»).
4. **Зберегти:** Натиснути кнопку **Save** у верхньому меню.
5. **Перевірити:** Повторно запустити команду `/lesen-teil1-check http://localhost:3000/test/{test-id}`.

##### 📋 Технічні подробиці (для довідки):
- **Поле:** `path.to.field`
- **Фактичний стан:** `{короткий фрагмент}`
- **Очікуваний стан:** `{короткий фрагмент}`
```

---

## 🏛️ Канонічний макет еталона (`original-test-1`)

Нижче наведено фрагмент живого еталона частини `Lesen - Teil 1` для орієнтиру та звірки:

```json
{
  "name": "Teil 1",
  "text": "Zuordnungsaufgabe",
  "order": 0,
  "timeMinutes": 11,
  "id": "e6196b06-7dd6-440a-8963-db542dffd716",
  "exercises": [
    {
      "continuousIndex": 1,
      "order": 0,
      "group": "group-1",
      "pathLabel": "Lesen - Teil 1 - Gruppe 1 - Übung 1",
      "skill": "lesen",
      "type": "single_choice",
      "points": 3,
      "text": "<div>Sie lesen online in einer Wirtschaftszeitung und möchten Ihren Freunden einige Artikel schicken.</div><div>Entscheiden Sie, welcher Artikel a–h zu welcher Person 1–5 passt.</div><div>Markieren Sie Ihre Lösungen auf dem Antwortbogen</div>",
      "correctAnswerIndexes": [5],
      "options": [
        { "id": "uuid-opt-a", "text": "a)" },
        { "id": "uuid-opt-b", "text": "b)" },
        { "id": "uuid-opt-c", "text": "c)" },
        { "id": "uuid-opt-d", "text": "d)" },
        { "id": "uuid-opt-e", "text": "e)" },
        { "id": "uuid-opt-f", "text": "f)" },
        { "id": "uuid-opt-g", "text": "g)" },
        { "id": "uuid-opt-h", "text": "h)" }
      ],
      "explanation": "<p><strong>Richtige Antwort:</strong> f)</p><p style=\"text-align: justify;\"><strong>Erklärung:</strong> Text f): Elena ist unsicher über die Zeit nach der Ausbildung. Text f) („So gelingt der Berufseinstieg“) bietet Tipps von einem Karriereberater genau für diese Phase – also wie man nach dem Studium oder der Ausbildung den richtigen Job findet.</p>",
      "groupContentOrder": ["3fe7e13f-1c74-4d0a-95c5-37f02b47cccd"],
      "groupTextStimuli": [
        {
          "id": "3fe7e13f-1c74-4d0a-95c5-37f02b47cccd",
          "name": "Text 1",
          "content": "<div><b>1.</b> Elena weiß nicht, wie es nach ihrer Ausbildung weitergeht.</div><div><b>2.</b> Joaquin überlegt, welche Weiterbildung er als Nächstes machen kann.</div><div><b>3.</b> Katrin interessiert sich für erfolgreiche Familienunternehmen.</div><div><b>4.</b> Monika fragt sich, ob sie zu hilfsbereit ist.</div><div><b>5.</b> Timo will eine eigene Firma gründen.</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>a)</b> <b>Vom „Geben und Nehmen\"</b></div><div style=\"text-align: justify;\">Das neue Buch des amerikanischen Erfolgsautors Philip Vaughn wurde sehnsüchtig erwartet. Nun ist es da. „Vom Geben und Nehmen\" heißt es und erklärt uns, warum man beim Netzwerken nicht nur an sich selbst denken sollte, sondern auch das Geben, also anderen zu helfen, eine wichtige Rolle spielt. mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>b)</b> <b>Gleichberechtigung nicht einmal beim Urlaubsgeld</b></div><div style=\"text-align: justify;\">Sogar beim Urlaubsgeld, das viele Unternehmen ihren Mitarbeiterinnen und Mitarbeitern mittlerweile zur Sommerzeit zahlen, gibt es Unterschiede zwischen Frauen und Männern. Männer erhalten deutlich öfter Urlaubsgeld als Frauen. Warum? mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>c)</b> <b>Beruflich erfolgreicher mit Weiterbildungen</b></div><div style=\"text-align: justify;\">Durch die schnell fortschreitende Digitalisierung fallen Berufe und ganze Branchen weg oder verändern sich stark. Wer hier nicht verlieren möchte, sollte berufliche Weiterbildungen nach der Ausbildung nutzen. Welche genau, erfahren Sie hier. mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>d)</b> <b>„Ich wollte allen zeigen, was ich kann\"</b></div><div style=\"text-align: justify;\">Sie hat die Schule ohne Abschluss abgebrochen und gehört nun zu den erfolgreichsten Gründerinnen Europas. Lydia van Elten spricht mit uns über Lehrer, die nicht an sie geglaubt haben, über ihr junges Unternehmen und ihren Willen, nie aufzugeben. mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>e)</b> <b>Mahlzeit! 30 leckere Rezepte für die Mittagspause</b></div><div style=\"text-align: justify;\">Der Starkoch Vincent Hohmann hat sich etwas ganz Besonderes einfallen lassen. 30 Rezepte für ein Mittagessen, das einfach und schnell in zehn Minuten am Morgen vorbereitet werden kann. Die Zutaten dazu finden sich in jeder Küche. Lecker, günstig und – empfehlenswert. mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>f)</b> <b>So gelingt der Berufseinstieg</b></div><div style=\"text-align: justify;\">Direkt nach dem Studium oder der Ausbildung einen Job zu finden, der zu einem passt, ist gar nicht so einfach, wie viele denken. Der Karriereberater Jost Hout gibt Tipps, wie der Einstieg in die Berufswelt gelingt, und zeigt, welche Stolperfallen auf die Bewerberinnen und Bewerber warten. mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>g)</b> <b>Tattoos am Arbeitsplatz tabu?</b></div><div style=\"text-align: justify;\">Hier ein kleines Herz am Handgelenk, dort ein großes Bild auf dem Oberarm – viele Chefs sehen diese Körperverschönerungen nicht gerne. Aber darf der Arbeitgeber seinen Angestellten verbieten, sich tätowieren zu lassen? mehr ...</div><div><br></div><div style=\"text-align: left;\" class=\"tight\"><b>h)</b> <b>Hempelmann hat große Pläne</b></div><div style=\"text-align: justify;\">Der Familienbetrieb Hempelmann möchte seine Produkte zukünftig nicht nur in Deutschland, sondern weltweit verkaufen. Dafür braucht er starke Partner. Der Junior-Geschäftsführer Tom Arnold schreibt in einem Gastbeitrag über diese neue Herausforderung. mehr ...</div>"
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

> **Примітка щодо канонічної форми:** Заголовки статей `a`–`h` мають `class="tight"` та `text-align: left;`, завдяки чому прилягають безпосередньо до тексту статті без вертикального розриву (0px bottom gap). Раніше збережені документи в базі без `class="tight"` рендеряться без збоїв, але для нових та відредагованих завдань обов'язковою є канонічна tight-форма.

---

## 🚫 Чого НЕ вважати дефектом (Архітектурні винятки)

1. **Відсутність або порожній `questionText`:** У Zuordnung (1–5) завдання для кожної особи описано безпосередньо в тексті спільного стимулу `groupTextStimuli` під номерами 1–5. Окремий `questionText` на кожній вправі не потрібен.
2. **Порядок ключів у JSON-об'єкті:** Порядок властивостей не має значення, якщо самі ключі та їх типи валідні.
3. **UUID-ідентифікатори:** Значення UUID для `id` вправ, опцій та стимулів мають бути унікальними новими UUIDv4 (не копіями з `original-test-1`).
4. **Порожній `text` у вправах 2–5 групи:** Інструкція групи може зберігатися або на всіх п'яти вправах, або лише на першій. Обидва варіанти — рівноправна норма корпусу (приблизно навпіл: тести 1–4 і 10–12 дублюють інструкцію на кожній вправі, тести 5–9 тримають її лише на першій). Групові рендерери (`grouped_exercise_screen.dart`, `GroupContent.tsx`) дедуплікують інструкцію за `instructionTextKey` і показують її **один раз**, тож візуальної різниці немає. Дефект — лише коли інструкції немає **в жодній** вправі групи або коли її текст не канонічний.
5. **Родина тегів у стимулі (`<div>`/`<b>` проти `<p>`/`<strong>`):** Скіл подає канонічний запис як `<p>`/`<strong>`, але легасі-`<div>`/`<b>` рендериться ідентично, тож сам по собі родиною тегів дефектом не є. Дефект — це `justify` замість `left` на заголовку статті, гола літера без дужки або гола цифра без крапки.
