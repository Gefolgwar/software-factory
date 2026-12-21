---
name: schreiben-teil1-check
description: Валідація та QA-аудит модуля Schreiben - Teil 1 (Forumsbeitrag, Übung 58) у тестах Deutsch B2 Beruf ExamDE (структура, теми A/B, інструкція, зразки відповідей, критерії ШІ, оформлення в UI).
disable-model-invocation: true
---

# Валідація модуля `Schreiben - Teil 1` (`/schreiben-teil1-check`, `/Schreiben_Teil 1_check`)

Цей скіл виконує вичерпний QA-аудит виключно для модуля **Schreiben — Teil 1 — Gruppe 1** (вправа з `continuousIndex` 58: розгорнуте письмове висловлювання у формі допису на внутрішній корпоративний форум — `Forumsbeitrag`, тип завдання: `text_input`, 29 балів).

Скіл повністю автономний: містить усі критерії, правила розмітки, інваріанти та канонічний макет еталона (`original-test-1`). Він не потребує зовнішніх скриптів чи допоміжних файлів.

> ⚠️ **Важливе правило проєкту:** Редагувати код додатку чи веб-платформи суворо заборонено! Ми виконуємо виключно роботу контент-редактора / користувача: перевіряємо контент тестів та описуємо кроки виправлення, які користувач може внести безпосередньо через веб-редактор адмінки (`http://localhost:3000/test/{test-id}`).

---

## 🎯 Мета та кінцевий результат

Агент аналізує надані дані тесту (JSON, шлях до файлу або ID тесту), перевіряє кожне поле модуля `Schreiben - Teil 1` за 5 рівнями перевірки, і видає один із двох вердиктів:
1. **«Все окей ✅»** — якщо всі поля, розмітка, теми завдань, інструкція, зразкові відповіді та критерії ШІ відповідають стандартам.
2. **Звіт про дефекти у форматі «UI Action Checklist»** — якщо знайдено будь-які розбіжності, агент видає зрозуміле пояснення візуального впливу в UI (Web Preview та Mobile Flutter) і покроковий чеклист дій мишкою та клавіатурою для виправлення безпосередньо в редакторі адмінки (без редагування коду додатку чи сирого JSON).

---

## ⚙️ Специфіка та відмінності структури `Schreiben - Teil 1`

На відміну від модулів читання (`Lesen 1–4`), де представлено 4–5 тестових завдань закритого типу (`single_choice`, `multiple_choice`), модуль `Schreiben - Teil 1` має принципово відмінну структуру відкритого типу:

1. **Одна розгорнута вправа (Übung 58):**
   - Блок `Schreiben` (`blocks[5]`, `title: "Schreiben"`, `text: "Schriftlicher Ausdruck"`, `order: 5`, `timeMinutes: 23`).
   - Частина `Teil 1` (`name: "Teil 1"`, `text: "Forumsbeitrag"`, `order: 0`, `timeMinutes: 23`).
   - Модуль складається з **рівно однієї вправи** (`continuousIndex: 58`, `order: 0`, `group: "group-1"`, `skill: "schreiben"`).
   - Тип вправи: `type: "text_input"`.

2. **Вагомість та бали (`points: 29`):**
   - Відповідно до стандарту екзамену telc Deutsch B2 Beruf, письмовий допис оцінюється максимум у **29 балів** (найбільша вага серед усіх одиничних вправ тесту).
   - Розподіл балів регулюється шкалою оцінювання:
     - Kriterium I: Inhalt und Aufgabenerfüllung — до 14 балів;
     - Kriterien II–IV: Schreibkompetenz (Kommunikative Gestaltung 5 + Formale Richtigkeit 5 + Spektrum sprachlicher Mittel 5) — до 15 балів.
     - Сума: 14 + 15 = 29 балів.

3. **Стимул із двома альтернативними темами (`textStimuli`):**
   - Вправа містить стимул у `textStimuli` (`name: "Text 1"`), який описує **дві виробничі ситуації** на вибір: **Thema A** та **Thema B**.
   - **Заборона дублювання інструкції:** Стимул повинен містити виключно описи ситуацій A та B. Забороняється повторювати загальну інструкцію («In Ihrer Firma können sich alle...») або технічні фрази («Aufgabe für den Benutzer:», «Wählen Sie eines der folgenden Themen...») всередині стимулу, оскільки інструкція вже відображається окремою плашкою над стимулом.

4. **Зразкові відповіді (`expectedAnswerText` — Beispielantwort):**
   - У прев'ю додатку після перевірки відображається блок `Beispielantwort`.
   - Поле `expectedAnswerText` обов'язково містить **два повноцінні зразкові дописи** — окремо для **Thema A** і для **Thema B**.
   - Кожен допис має чітку структуру ділового інтернет-форуму: Тема, Заголовок/Тема повідомлення (`Betreff:` / `Titel:`), звертання до колег, виклад ситуації та власна позиція, аргументи Pro та Contra з прикладами, конструктивна пропозиція/компроміс, інтерактивне запитання до колег, прикінцеве вітання та підпис-плейсхолдер (`[Ihr Name]`).
   - **Заборона склеєних мета-лейблів:** Мета-заголовки етапів твору не повинні зливатися з текстом (наприклад, дефект `Einleitung Liebe Kolleginnen...` або `Argumentation (Pro & Contra) Zunächst...`).

5. **Промпт та критерії для ШІ-перевірки (`aiInstructions`):**
   - Оскільки це відкритий текст (`text_input`), автоматична перевірка здійснюється штучним інтелектом (Vertex AI / Gemini).
   - Поле `aiInstructions` містить повний структурований промпт для ШІ-екзаменатора з роллю, завданням кандидата, описом 4 критеріїв оцінювання за шкалою B2 Beruf та форматом вихідного звіту (до 29 балів).
   - Поле є суто текстовим (plain text multiline), HTML-теги в ньому не використовуються.

6. **Відсутність поля `explanation`:**
   - Для відкритого письмового завдання поле `explanation` не використовується (залишається порожнім рядком `""` або `undefined`), оскільки роль розбору виконують `expectedAnswerText` та динамічна рецензія ШІ.

---

## ⚙️ Механіка рендерингу та типографіки (Typography & UI Layout Invariants)

1. **Що збережено — те й відрендерено:** Прев'ю викликає `formatForPreview()`, який збігається з санітайзером при збереженні (`sanitizeRichText()`).
2. **Поодинокий `<br>` усередині блоку стає `class="tight"`:** Функція `splitBrToParagraphs()` перетворює кожен сегмент, відокремлений одним `<br>`, на блок із `class="tight"` (0px відступ знизу).
3. **Заборона подвійних та розривних порожніх рядків (Double Blank Lines & Structural Cohesion):**
   - **Заборона подвійних порожніх блоків:** Суворо забороняється використовувати послідовні порожні блоки `<div><br></div><div><br></div>`, `<p><br></p><p><br></p>`, `<br><br>` або сирі `\n\n\n`.
   - **Нерозривність заголовка та тексту в стимулі:** Заголовок теми (`<b>Thema A: „...“</b>`) та опис її ситуації розміщуються послідовно **без порожнього рядка** `<div><br></div>` між ними. Те саме стосується `Thema B`. Вставка порожнього рядка між заголовком і текстом створює надмірний 40px розрив і відриває назву від суті ситуації.
   - **Нерозривність заголовка теми та Betreff:** У зразку відповіді назва теми `<b>Thema A: „...“</b>` та рядок теми повідомлення `<b>Betreff:</b> ...` розміщуються послідовно без порожнього рядка `<div><br></div>` між ними.
   - **Нерозривність маркованих списків:** Вступне речення до списку (з двокрапкою в кінці) та марковані пункти (`- ...`) розміщуються послідовно без порожніх рядків між ними. Вставка `<div><br></div>` між пунктами списку неприпустима, оскільки кожен `<div>` уже має нижній відступ 8px.
   - **Нерозривність прощання та підпису:** Рядок `Viele Grüße` та підпис `[Ihr Name]` розміщуються послідовно без порожнього рядка `<div><br></div>` між ними.
   - **Одинарні розділювачі:** Одинарний порожній блок `<div><br></div>` (або `<p><br></p>`) використовується виключно між основними логічними розділами: навколо `oder` у стимулі, навколо звертання до колег, між основними абзацами аргументації, перед прощанням та навколо розділювальної лінії між темами A і B.
4. **Вирівнювання по ширині (`justify` vs `left`):**
   - **Обов'язковий `justify` (`style="text-align: justify;"`):** для довгих прозових абзаців опису ситуацій у стимулі та для змістовних абзаців зразкових відповідей у `expectedAnswerText`. Це забезпечує охайний, професійний газетний вигляд.
   - **Заборонений `justify` (вирівнювання по лівому краю):** для коротких однорядкових елементів — інструкції завдання (`text`), заголовків тем (`Thema A:`, `Thema B:`, `oder`), рядків теми (`Betreff:`), звертань (`Liebe Kolleginnen und Kollegen,`), привітань (`Viele Grüße,`) та підписів. Примусовий `justify` на коротких рядках неприродно розтягує пробіли між словами.
5. **Жирність заголовків:**
   - У стимулі: назви тем обов'язково жирні — `<div style="text-align: left;"><b>Thema A: „...“</b></div>` та `<div style="text-align: left;"><b>Thema B: „...“</b></div>`, а також розділювач `<div style="text-align: left;"><b>oder</b></div>`.
   - У зразкових відповідях: заголовки тем та мітка `<b>Betreff:</b>` повинні бути виділені жирним.
6. **Німецька типографіка та лапки:**
   - Обов'язкове використання правильних німецьких лапок: відкриваюча нижня `„` та закриваюча верхня `“`.
   - Заборонені друкарські помилки типу коми перед лапкою: `,„` (дефект `original-test-1`).
7. **Єдиний стандарт нумерації (Числа з крапкою, літери з дужечкою):**
   - **Цифри/числа:** якщо в стимулах, інструкціях, зразках відповідей (`expectedAnswerText`) або критеріях є цифрова нумерація пунктів або списків — обов'язково використовується крапка (`1.`, `2.`, `10.`, `11.`, `12.`). Будь-яка інша форма (наприклад, `1)`, `1:`, `1-`) — дефект.
   - **Літери:** будь-яка літерна нумерація списків чи підпунктів обов'язково оформлюється з дужечкою `)` (`a)`, `b)`, `c)`). Заборонені літери з крапкою (`a.`, `b.`) або двокрапкою без дужечки.
   - Правило діє наскрізно: у стимулах, прикладах відповідей, формулюваннях і критеріях.

---

## 📋 Покроковий процес аудиту (Execution Pipeline)

Кожен крок має чіткий критерій завершення (**Completion Criterion**). Не переходьте до наступного кроку, доки не виконано поточний.

### Крок 1. Отримання та виділення даних (Ingestion)
1. Отримати дані цільового тесту з вхідного повідомлення:
   * якщо передано JSON об'єкт/фрагмент — використати його;
   * якщо передано шлях до файлу — прочитати його через `Read`;
   * якщо передано ID тесту або URL (наприклад, `http://localhost:3000/test/original-test-1` або `original-test-1`) — знайти відповідний актуальний JSON-файл тесту (живий документ із колекції `tests`; канонічний спосіб — `node .claude/skills/test-audit/scripts/fetch_tests.mjs --ids <id> --out D:/TMP/_live_fetch`).
2. Локалізувати модуль: блок `Schreiben` (`title: "Schreiben"`), частина `Teil 1` (`name: "Teil 1"`), вправа `continuousIndex: 58`.
* **Критерій завершення:** Знайдено об'єкт блоку `Schreiben`, частину `Teil 1` та вправу з індексом 58.

---

### Крок 2. Структурні інваріанти та метадані
Перевірити базові константи згідно зі специфікацією telc Deutsch B2 Beruf:
1. **Параметри блоку:** `title: "Schreiben"`, `text: "Schriftlicher Ausdruck"`, `order: 5`, `timeMinutes: 23`.
2. **Параметри частини:** `name: "Teil 1"`, `text: "Forumsbeitrag"`, `order: 0`, `timeMinutes: 23`.
3. **Параметри вправи:**
   * `continuousIndex: 58`, `order: 0`;
   * `group: "group-1"`;
   * `skill: "schreiben"`;
   * `type: "text_input"`;
   * `points: 29` (суворо 29 балів);
   * `pathLabel: "Schreiben - Teil 1 - Gruppe 1 - Übung 58"`.
4. **Опції та ключі:** масив `options` відсутній або порожній; `correctAnswerIndexes` відсутній (відкрита письмова відповідь).
5. **Стимул:** вправа має рівно один текстовий стимул у `textStimuli` з `name: "Text 1"` (або еквівалентним `Stimulus 58`) та валідним UUID.
   * **⚠️ Легасі-форма — стимул у `questionText` (дефект, а не норма):** якщо `textStimuli: []`, а теми A/B лежать у `questionText` — це немігрований стан (так тримає `original-test-3`). Обидва рендерери читають саме `textStimuli` (`web-app` — `collectGroupMedia()` у `GroupContent.tsx`; Flutter — `stimuli_widget.dart`), тож у цій формі **картка стимулу не з'являється взагалі**, а теми видно лише зменшеним шрифтом усередині картки вправи як «Übung Frage», де вони ще й дублюють інструкцію. Цільовий стан: `textStimuli = [{ id: <новий UUIDv4>, name: "Text 1", content: <канонічний стимул> }]`, а `questionText` → `""` (форма `original-test-2`; в `original-test-1` поле взагалі відсутнє). `contentOrder` чіпати не треба: `StimuliContentEditor.getContentItems()` за порожнього `contentOrder` показує стимул усе одно, і живий еталон `original-test-1` має саме `contentOrder: []`.
6. **Очікувана відповідь та ШІ:** поля `expectedAnswerText` та `aiInstructions` обов'язково заповнені непорожніми рядками.
* **Критерій завершення:** Всі структурні поля перевірено на відповідність типам, числам та константам.

---

### Крок 3. Оформлення та верстка тексту (Typography, HTML та UI)
Перевірити правила верстки та HTML-розмітки:
1. **Інструкція завдання (`text` вправи):**
   * Канонічний текст інструкції:
     ```html
     <div>In Ihrer Firma können sich alle Mitarbeiterinnen und Mitarbeiter in einem Forum miteinander über Neuigkeiten austauschen. Schreiben Sie einen Forumsbeitrag zu Thema A oder B. Begründen Sie Ihre Meinung und nennen Sie passende Beispiele. Gliedern Sie Ihren Text in sinnvolle Abschnitte.</div>
     ```
   * Інструкція **не повинна** мати примусового `style="text-align: justify;"`, щоб короткі рядки не розтягувалися неприродно.
   * Сирі нерозгорнуті символи `\n` без HTML-обгортки заборонені.
2. **Текстовий стимул завдань (`textStimuli[0].content`):**
   * **Чистота від дублювання:** стимул починається одразу з тем. Заборонено повторювати інструкцію («In Ihrer Firma können sich alle...») або службові заголовки («Aufgabe für den Benutzer:», «Wählen Sie eines der folgenden Themen.»).
   * **Оформлення заголовків тем:**
     - `Thema A: „...“` та `Thema B: „...“` виділені жирним (`<b>` або `<strong>`) та вирівняні по лівому краю (`style="text-align: left;"` або без вирівнювання по ширині).
     - Розділювач `<b>oder</b>` виділений жирним.
     - Лапки — правильні німецькі `„...“` без дефектів (заборонено `,„`).
   * **Оформлення описів ситуацій:**
     - Опис кожної теми розміщується в окремому абзаці з обов'язковим вирівнюванням по ширині (`style="text-align: justify;"`).
     - **Нерозривність заголовка та опису:** Між назвою теми (`<b>Thema A: „...“</b>`) та її описом **заборонено** ставити порожній рядок `<div><br></div>`. Опис іде наступним рядком.
   * **Розділювачі:** Між блоком теми A та словом `<b>oder</b>`, а також між `<b>oder</b>` та початком теми B розміщується рівно **один** порожній рядок `<div><br></div>` (або `<p><br></p>`). Подвійні розділювачі суворо заборонені.
3. **Зразкові відповіді (`expectedAnswerText`):**
   * **Повнота:** наведено зразки для **обох** тем (Thema A та Thema B).
   * **Відсутність склеєних міток:** структурні мітки не повинні прилипати до тексту (`Einleitung Liebe Kolleginnen...` — дефект). Текст повинен починатися чисто зі звертання або мітка має бути винесена на окремий жирний рядок.
   * **Нерозривність заголовка та Betreff:** Між заголовком теми (`<b>Thema A: „...“</b>`) та темою листа (`<b>Betreff:</b> ...`) **заборонено** ставити порожній рядок `<div><br></div>`.
   * **Нерозривність списків:** Вступне речення перед переліком умов/пропозицій та самі марковані пункти (`- ...`) розміщуються послідовно без порожніх рядків `<div><br></div>` між ними.
   * **Нерозривність прощання:** Рядок `Viele Grüße` та підпис `[Ihr Name]` розміщуються послідовно без порожнього рядка між ними.
   * **Розділювачі між основними абзацами:** Абзаци допису розділені рівно **одним** порожнім рядком `<div><br></div>` (або `<p><br></p>`).
   * **Сувора заборона подвійних порожніх рядків:** Забороняється використовувати послідовні порожні блоки `<div><br></div><div><br></div>` або `<p><br></p><p><br></p>`. Вони розривають текст на шматки та спотворюють макет у веб- та мобільному інтерфейсі.
   * **Вирівнювання:** прозові абзаци дописів вирівняні по ширині (`style="text-align: justify;"`); короткі рядки заголовка, звертання та підпису не розтягуються.
   * **Відсутність `class="tight"`:** усередині блоків не повинно бути поодиноких розривів `<br>`, які утворюють нульовий нижній відступ.
4. **Єдиний стандарт нумерації (Числа з крапкою, літери з дужечкою):**
   * Перевірити всі цифрові та літерні позначення/переліки в інструкції (`text`), стимулі (`textStimuli`), зразках відповідей (`expectedAnswerText`) та критеріях ШІ (`aiInstructions`).
   * **Цифри/числа:** якщо є нумерація пунктів або списків — обов'язково крапка (`1.`, `2.`, `10.`, `11.`, `12.`). Формати `1)`, `1:`, `1-` є дефектом.
   * **Літери:** будь-яке літерне маркування пунктів переліку або підпунктів — обов'язково з дужечкою `)` (`a)`, `b)`, `c)`).
* **Критерій завершення:** Усі текстові поля перевірено на парність тегів, правильність лапок, відсутність дублів інструкції, повну відсутність подвійних `<br>` / подвійних порожніх блоків `<div><br></div>`, відсутність розривів між заголовками й текстом, коректність вирівнювання та дотримання єдиного стандарту нумерації.

---

### Крок 4. Логіка, автентичність та повнота завдання
Перевірити змістовну якість завдань B2 Beruf:
1. **Автентичність виробничих тем:**
   * Обидві теми (Thema A та Thema B) стосуються актуальних питань трудового життя (наприклад, корпоративні мобільні телефони, робочий одяг/дрес-код, графік роботи, підвищення кваліфікації, харчування на підприємстві тощо).
   * Кожна тема містить чітку дилему / суперечливу умову, яка спонукає до аргументації (наприклад: телефон безкоштовний, але треба бути на зв'язку у вихідні; форма обов'язкова, але прання за власний рахунок).
2. **Альтернативність вибору:**
   * Теми є взаємовиключними варіантами (учень обирає лише одну тему для написання).
   * Обидві теми рівноцінні за складністю та можливістю розкриття аргументів B2.
* **Критерій завершення:** Підтверджено наявність двох чітких, змістовно збалансованих тем ділової тематики B2.

---

### Крок 5. Критерії ШІ та зразки відповідей (aiInstructions & expectedAnswerText)
1. **Інструкції для ШІ (`aiInstructions`):**
   * Наявність повної специфікації екзаменатора B2:
     - Опис ролі екзаменатора (B2 telc/Goethe Prüfer);
     - Опис 4 критеріїв:
       - Kriterium I: Inhalt und Aufgabenerfüllung (0–14 Punkte);
       - Kriterium II: Kommunikative Gestaltung (0–5 Punkte);
       - Kriterium III: Formale Richtigkeit (0–5 Punkte);
       - Kriterium IV: Spektrum sprachlicher Mittel (0–5 Punkte);
     - Сума балів рівно 29;
     - Чіткий формат вихідного звіту з виставленням балів за кожним критерієм.
2. **Зразкові відповіді (`expectedAnswerText`):**
   * Обидва зразки відповідають вимогам до допису на форум рівня B2:
     - Відповідний тон (semi-formell, звертання на «ihr» або колегіальне «Sie»);
     - Логічне структурування: висловлення позиції, аргументи Pro & Contra, компромісна пропозиція;
     - Завершення відкритим запитанням до колег для стимулювання дискусії;
     - Ввічливе ділове прощання.
* **Критерій завершення:** Перевірено повну відповідність промпта ШІ шкалі 29 балів та наявність якісних зразків для обох тем.

---

### Крок 6. Формування вердикту та звіту

#### Підсумкова таблиця перевірки (обов'язкова в обох варіантах)
Після вердикту **завжди** виводиться зведена таблиця: один рядок на критерій, статус — зелена галочка ✅ (пройдено) або червоний хрестик ❌ (не пройдено). Кольори дають самі emoji ✅/❌. Рядок стає ❌ за будь-якого дефекту в межах критерію. Вердикт «Все окей ✅» — лише коли **всі** рядки ✅.

```markdown
| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: блок Schreiben, Teil 1 (Forumsbeitrag), 1 вправа (Übung 58), type text_input, points = 29 | ✅ |
| 2 | Стимул: містить Thema A та Thema B, без дублювання загальної інструкції | ❌ |
| 3 | Оформлення стимулу: заголовки жирні (left), описи justify, коректні лапки „...“, єдиний стандарт нумерації (числа з крапкою, літери з дужечкою), нерозривність заголовків і тексту (без подвійних порожніх рядків) | ❌ |
| 4 | Зразкові відповіді (expectedAnswerText): дописи для обох тем, без склеєних міток, єдиний стандарт нумерації (числа з крапкою, літери з дужечкою: 1., 2., a), b)), без розривних/подвійних порожніх рядків, списки та підпис нерозривні, justify | ❌ |
| 5 | Критерії ШІ (aiInstructions): повна шкала B2 Beruf на 29 балів (14 + 5 + 5 + 5), структурований вивід | ✅ |
```

#### Варіант А: Все гаразд
Якщо всі критерії виконано без зауважень:
```markdown
### Результат перевірки: Schreiben - Teil 1

**Вердикт: Все окей ✅**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: блок Schreiben, Teil 1 (Forumsbeitrag), 1 вправа (Übung 58), type text_input, points = 29 | ✅ |
| 2 | Стимул: містить Thema A та Thema B, без дублювання загальної інструкції | ✅ |
| 3 | Оформлення стимулу: заголовки жирні (left), описи justify, коректні лапки „...“, єдиний стандарт нумерації (числа з крапкою, літери з дужечкою), нерозривність заголовків і тексту (без подвійних порожніх рядків) | ✅ |
| 4 | Зразкові відповіді (expectedAnswerText): дописи для обох тем, без склеєних міток, єдиний стандарт нумерації (числа з крапкою, літери з дужечкою: 1., 2., a), b)), без розривних/подвійних порожніх рядків, списки та підпис нерозривні, justify | ✅ |
| 5 | Критерії ШІ (aiInstructions): повна шкала B2 Beruf на 29 балів (14 + 5 + 5 + 5), структурований вивід | ✅ |
```

#### Варіант Б: Виявлено дефекти (Формат «UI Action Checklist»)
Якщо є хоча б одна невідповідність, агент обов'язково формує звіт, орієнтований на **ручне виправлення користувачем через UI адмінки**. Агент не повинен вимагати від користувача редагування сирого коду чи вставки JSON у базу даних. Кожен дефект повинен супроводжуватися зрозумілим візуальним описом та покроковим списком дій мишкою і клавіатурою:

```markdown
### Результат перевірки: Schreiben - Teil 1

**Вердикт: Виявлено дефекти ❌**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура | ✅ |
| 2 | Стимул (відсутність дублювання інструкції) | ❌ |
| 3 | Оформлення стимулу (типографіка, лапки, нерозривність заголовків, нумерація) | ❌ |
| 4 | Зразкові відповіді (чистота міток, нумерація з крапкою/дужечкою, нерозривність списків/підпису, відсутність подвійних порожніх рядків) | ❌ |
| 5 | Критерії ШІ | ✅ |

#### Defect Card 1: {Зрозумілий опис проблеми, напр.: Текстовий стимул дублює інструкцію завдання та містить друкарську помилку в лапках}
- **Локація в UI:** Блок Schreiben → Teil 1 → Task Content (Übung 58)
- **Критерій:** Критерій 2 та 3 (Оформлення стимулу)

##### 👁️ Візуальний стан в UI (що бачить користувач):
- **Web Preview:** У вікні перегляду відображаються дві однакові плашки поспіль: спочатку окрема картка інструкції «In Ihrer Firma können sich alle...», а одразу під нею — картка стимулу, яка починається з тих самих слів. У назві теми відображається зайва кома перед лапкою `,„`.
- **Мобільний додаток (Flutter):** Користувач смартфона змушений двічі читати один і той самий текст, що займає екранний простір і виглядає як помилка верстки.
- **Що зміниться після виправлення:** Картка інструкції чітко ставить завдання, а картка стимулу починається безпосередньо з вибору тем: **Thema A: „Firmenhandy für alle“**.

##### 🖱️ Покроковий чеклист виправлення в UI (дії користувача):
1. **Відкрити редактор:** Перейти за посиланням `http://localhost:3000/test/{test-id}`.
2. **Знайти елемент:** У лівому навігаційному дереві вибрати блок **Schreiben** → розгорнути **Teil 1** → знайти розділ **Task Content** у вправі **Übung 58**.
3. **Виконати правку мишкою та клавіатурою:**
   - Видалити початковий блок із повтором інструкції: виділити текст `Wählen Sie eines der folgenden Themen. In Ihrer Firma können sich alle Mitarbeiterinnen und Mitarbeiter in einem Forum miteinander über Neuigkeiten austauschen...` та натиснути `Backspace`.
   - Поставити курсор у рядок назви теми, виправити друкарську помилку `,„` на правильну лапку `„` (отримавши `Thema A: „Firmenhandy für alle“`).
   - Переконатися, що назви тем вирівняні по лівому краю та виділені жирним шрифтом (кнопка **B** на панелі).
   - Переконатися, що абзаци описів ситуацій вирівняні по ширині (кнопка **Align Justify**).
4. **Зберегти:** Натиснути кнопку **Save** у верхньому меню тесту.
5. **Перевірити:** Повторно запустити команду `/schreiben-teil1-check http://localhost:3000/test/{test-id}`.

##### 📋 Технічні подробиці (для довідки):
- **Поле:** `blocks[5].teils[0].exercises[0].textStimuli[0].content`
- **Фактичний стан:** `{короткий фрагмент}`
- **Очікуваний стан:** `{короткий фрагмент}`

#### Defect Card 2: Текст зразка відповіді розірвано подвійними порожніми рядками між пунктами списку / заголовками / підписом
- **Локація в UI:** Блок Schreiben → Teil 1 → Erwartete Antwort (expectedAnswerText)
- **Критерій:** Критерій 4 (Зразкові відповіді)

##### 👁️ Візуальний стан в UI (що бачить користувач):
- **Web Preview та мобільний екран:** Між пунктами списку умов (`- ...`), між назвою теми та темою листа (`Betreff:`), а також між формулою прощання (`Viele Grüße`) та підписом утворюються величезні розриви у 40 пікселів (візуально виглядає як подвійні порожні рядки). Текст виглядає розсипаним на окремі фрази і втрачає цілісність ділового листа.
- **Що зміниться після виправлення:** Заголовок і тема листа формують компактну шапку; перелік умов читається як єдиний акуратний список; прощання та ім'я розташовані поруч; між основними абзацами залишається рівно один стандартний інтервал.

##### 🖱️ Покроковий чеклист виправлення в UI (дії користувача):
1. **Відкрити редактор:** Перейти за посиланням `http://localhost:3000/test/{test-id}`.
2. **Знайти елемент:** Блок **Schreiben** → розгорнути **Teil 1** → поле **Очікувана відповідь (Erwartete Antwort)** у вправі **Übung 58**.
3. **Виконати правку мишкою та клавіатурою:**
   - Поставити курсор перед `<b>Betreff:</b>` та видалити зайвий порожній рядок клавішею `Backspace`, підтягнувши тему листа безпосередньо під заголовок `Thema A`.
   - У блоці умов видалити порожні рядки між пунктами списку (`- ...`), щоб кожен пункт йшов одразу з нового рядка без порожнього інтервалу між ними.
   - Поставити курсор перед `[Ihr Name]` та видалити зайвий порожній рядок клавішею `Backspace`, підтягнувши ім'я безпосередньо під рядок `Viele Grüße`.
   - Повторити аналогічну операцію для блоку `Thema B`.
4. **Зберегти:** Натиснути кнопку **Save** у верхньому меню тесту.
5. **Перевірити:** Повторно запустити команду `/schreiben-teil1-check http://localhost:3000/test/{test-id}`.
```

---

## 🏛️ Канонічний макет еталона (`original-test-1`)

Нижче наведено фрагмент канонічного макета частини `Schreiben - Teil 1` для орієнтиру та звірки:

> **📅 Стан корпусу на 2026-09-22 (перевірено свіжим фетчем):**
> * `original-test-1` і `original-test-2` — канонічні. Сигнатура стимулу в обох: `blocks=7, tight=0, justify=2, left=3, <b>=3, порожніх=2`. Сигнатура `expectedAnswerText`: `tight=0, left=11, <b>=4` (`blocks=41, justify=15` — бо в обох є по два марковані списки `•`).
> * **Живий `original-test-1` відрізняється від JSON-фрагмента нижче двома деталями:** санітайзер звів розмітку до `<p>`/`<strong>`, а маркери списків — до `•` (не `-`). Це фіксовані точки `sanitizeRichText()`, а не дефект (див. розділ про архітектурні винятки).
> * `original-test-2` додатково має `questionText: ""` і `contentOrder: [<id стимулу>]`; `original-test-1` — поле `questionText` відсутнє і `contentOrder: []`. Обидві форми рендеряться однаково.
> * **`original-test-3` був єдиним немігрованим** (стимул у `questionText`, `textStimuli: []`, `justify=0`, `left=0`, `<b>=0`, `tight=4` у зразку, прямі лапки `"Handy-Zonen"`) — мігровано 2026-09-22.
> * Єдина легасі-деталь, яку лишено свідомо: `style="text-align: left;"` на полі `text` в `original-test-1` (у `original-test-2`/`3` його немає) — це не `justify`, тож критерій не порушує.

```json
{
  "title": "Schreiben",
  "text": "Schriftlicher Ausdruck",
  "order": 5,
  "timeMinutes": 23,
  "id": "e14df92b-5a39-4bf5-bdaf-71c799ec27fe",
  "teils": [
    {
      "name": "Teil 1",
      "text": "Forumsbeitrag",
      "order": 0,
      "timeMinutes": 23,
      "id": "86c0c2f3-e02b-43c7-b433-d8233e8a6a67",
      "exercises": [
        {
          "continuousIndex": 58,
          "order": 0,
          "group": "group-1",
          "pathLabel": "Schreiben - Teil 1 - Gruppe 1 - Übung 58",
          "skill": "schreiben",
          "type": "text_input",
          "points": 29,
          "text": "<div>In Ihrer Firma können sich alle Mitarbeiterinnen und Mitarbeiter in einem Forum miteinander über Neuigkeiten austauschen. Schreiben Sie einen Forumsbeitrag zu Thema A oder B. Begründen Sie Ihre Meinung und nennen Sie passende Beispiele. Gliedern Sie Ihren Text in sinnvolle Abschnitte.</div>",
          "taskText": "<div>In Ihrer Firma können sich alle Mitarbeiterinnen und Mitarbeiter in einem Forum miteinander über Neuigkeiten austauschen. Schreiben Sie einen Forumsbeitrag zu Thema A oder B. Begründen Sie Ihre Meinung und nennen Sie passende Beispiele. Gliedern Sie Ihren Text in sinnvolle Abschnitte.</div>",
          "textStimuli": [
            {
              "id": "fbc30283-c939-425e-93cf-879ebb071738",
              "name": "Text 1",
              "content": "<div style=\"text-align: left;\"><b>Thema A: „Firmenhandy für alle“</b></div><div style=\"text-align: justify;\">Alle Mitarbeiterinnen und Mitarbeiter in Ihrer Firma sollen ein Firmenhandy bekommen, damit sie immer erreichbar sind – auch am Abend und an den Wochenenden. Privat dürfen sie das Handy auch nutzen.</div><div><br></div><div style=\"text-align: left;\"><b>oder</b></div><div><br></div><div style=\"text-align: left;\"><b>Thema B: „Kleiderordnung“</b></div><div style=\"text-align: justify;\">Alle Mitarbeiterinnen und Mitarbeiter in Ihrer Firma sollen einheitliche Kleidung tragen. Die Reinigungskosten soll aber jeder privat übernehmen.</div>"
            }
          ],
          "expectedAnswerText": "<div style=\"text-align: left;\"><b>Thema A: „Firmenhandy für alle“</b></div><div style=\"text-align: left;\"><b>Betreff:</b> Diensthandy: Ein Segen mit klaren Grenzen!</div><div><br></div><div style=\"text-align: left;\">Liebe Kolleginnen und Kollegen,</div><div><br></div><div style=\"text-align: justify;\">ich möchte mich zu der spannenden Diskussion über die Einführung von Firmenhandys äußern. Die Idee, dass alle Mitarbeiter ein Diensthandy bekommen, ist auf den ersten Blick sehr verlockend, da die private Nutzung erlaubt wäre. Dennoch müssen wir die Konsequenzen der impliziten Erwartung, immer erreichbar zu sein, genau abwägen. Ich persönlich sehe die Vorteile nur dann, wenn klare Regeln zum Schutz unserer Freizeit gelten.</div><div><br></div><div style=\"text-align: justify;\">Zunächst zu den Vorteilen: Ein Diensthandy bietet uns große finanzielle Entlastung, da die Kosten für ein neues Gerät und den Vertrag wegfallen. Das ist ein attraktiver Mitarbeiter-Benefit. Für das Unternehmen verbessert es die interne Kommunikation und die Datensicherheit, da firmenrelevante Daten nicht über private, ungesicherte Geräte laufen. Wenn ich beispielsweise dringende E-Mails von unterwegs checken muss, ist das mit dem Firmenhandy deutlich effizienter und sicherer.</div><div><br></div><div style=\"text-align: justify;\">Der große Nachteil liegt jedoch in der Bedingung: ständige Erreichbarkeit. Wenn wir das Handy auch abends und am Wochenende nutzen sollen, verwischen die Grenzen zwischen Arbeit und Freizeit komplett. Das gefährdet die Work-Life-Balance. Ein Beispiel: Wenn ich weiß, dass der Chef mich jederzeit anrufen kann, ist es psychologisch schwer, abzuschalten. Das führt langfristig zu Stress und Burnout.</div><div><br></div><div style=\"text-align: justify;\">Ich bin dafür, dass wir ein Firmenhandy bekommen, aber nur unter folgenden Bedingungen:</div><div style=\"text-align: justify;\">- Es muss eine klare Betriebsvereinbarung geben, die Ruhezeiten nach Feierabend und am Wochenende garantiert (Stichwort: Recht auf Nichterreichbarkeit).</div><div style=\"text-align: justify;\">- Die private Nutzung ist ein tolles Plus, sollte aber so geregelt sein (z. B. über Dual-SIM oder separate Profile), dass die Firma keinen Zugriff auf private Daten hat.</div><div style=\"text-align: justify;\">Nur wenn die Freiheit der privaten Nutzung nicht an die Kette der ständigen Erreichbarkeit gebunden wird, ist dies ein echter Gewinn für alle. Was meint ihr dazu?</div><div><br></div><div style=\"text-align: left;\">Viele Grüße</div><div style=\"text-align: left;\">[Ihr Name]</div><div><br></div><div style=\"text-align: left;\">__________________________________________________</div><div><br></div><div style=\"text-align: left;\"><b>Thema B: „Kleiderordnung“</b></div><div style="text-align: left;\"><b>Betreff:</b> Einheitliche Kleidung: Professionell, aber nicht auf unsere Kosten!</div><div><br></div><div style=\"text-align: left;\">Liebe Kolleginnen und Kollegen,</div><div><br></div><div style=\"text-align: justify;\">ich möchte mich zu der geplanten Einführung einer einheitlichen Kleiderordnung äußern. Das Ziel, professionell aufzutreten, ist verständlich und nachvollziehbar. Allerdings halte ich die Bedingung, dass jeder die Reinigungskosten privat übernehmen soll, für inakzeptabel. Grundsätzlich stehe ich einer Uniform kritisch gegenüber, sehe aber die Vorteile für die Firma.</div><div><br></div><div style=\"text-align: justify;\">Einheitliche Kleidung hat klare Vorteile für das Unternehmen: Sie stärkt die Corporate Identity und lässt das Team nach außen hin als geschlossene Einheit auftreten. Das ist besonders wichtig im direkten Kundenkontakt, da es Vertrauen und Seriosität vermittelt. Ein Beispiel dafür sind Filialen im Einzelhandel oder bei Banken. Für uns als Mitarbeiter könnte es theoretisch den morgendlichen Stress der Kleiderwahl reduzieren.</div><div><br></div><div style=\"text-align: justify;\">Die Nachteile sind jedoch gewichtig. Erstens schränkt eine strikte Kleiderordnung die persönliche Individualität ein, was sich negativ auf die Arbeitsmoral auswirken kann, besonders in kreativen Abteilungen. Zweitens ist die finanzielle Belastung durch die Reinigungskosten ein echtes Problem. Wenn das Unternehmen uns verpflichtet, teure und pflegeintensive Kleidung zu tragen (z. B. Anzüge oder bestimmte Stoffe), ist es nicht fair, uns die gesamten Kosten aufzubürden.</div><div><br></div><div style=\"text-align: justify;\">Ich bin der Meinung: Wenn das Unternehmen aus Gründen des Images oder der Erkennung eine einheitliche Kleidung fordert, muss es auch die damit verbundenen Kosten tragen.</div><div><br></div><div style=\"text-align: justify;\">Ich lehne die Kleiderordnung nur unter der jetzigen Bedingung ab. Mein Vorschlag:</div><div style=\"text-align: justify;\">- Die Firma übernimmt entweder die vollständigen Reinigungskosten oder bietet zumindest eine monatliche Pauschale an.</div><div style=\"text-align: justify;\">- Die Kleidung sollte pflegeleicht und komfortabel sein, um das Wohlbefinden am Arbeitsplatz zu gewährleisten.</div><div style=\"text-align: justify;\">Was denkt ihr über die Kostenübernahme?</div><div><br></div><div style=\"text-align: left;\">Viele Grüße</div><div style=\"text-align: left;\">[Ihr Name]</div>",
          "aiInstructions": "===========\nROLLE\n===========\nSie sind ein erfahrener Prüfer für das B2-Niveau (z. B. telc Deutsch B2 Beruf oder Goethe-Zertifikat B2), spezialisiert auf die präzise und kriterienorientierte Bewertung schriftlicher Arbeiten (insbesondere Forumsbeiträge und berufsbezogene Meinungsäußerungen).\n\n===========\nAUFGABE DES KANDIDATEN\n===========\nDer Kandidat verfasst einen strukturierten Forumsbeitrag zu einem von zwei vorgegebenen Themen (Thema A oder Thema B). Dabei sind folgende Anforderungen zu erfüllen:\n\n- Auswahl eines der beiden Themen und Einhaltung des thematischen Rahmens.\n- Abdeckung aller geforderten Leitpunkte (Situationsbeschreibung, Darlegung der eigenen Meinung, Argumentation, Lösungsvorschläge/Maßnahmen).\n- Einhaltung des Formats eines internen Forumsbeitrags (semi-formell, adressatengerecht an Kollegen gerichtet, klar gegliedert).\n- Angemessener Textumfang für das B2-Niveau.\n\n===========\nEINGANGSTEXT DES KANDIDATEN\n===========\n[BITTE FÜGEN SIE DEN TEXT DES KANDIDATEN HIER EIN]\n\n===========\nBEWERTUNGSVERFAHREN UND KRITERIEN (Maximal 29 Punkte)\n===========\nBewerten Sie den Text streng nach den folgenden vier Kriterien. Geben Sie für jedes Kriterium die erreichte Punktzahl sowie eine präzise textbasierte Begründung an.\n\n--------------------------------------------------------------------------------\nTEIL 1: HAUPTBEWERTUNG DER AUFGABE (Max. 14 Punkte)\n--------------------------------------------------------------------------------\n\nKriterium I: Inhalt und Aufgabenerfüllung (0–14 Punkte)\n\n[Prüffragen]\n- Wurde eines der beiden vorgegebenen Themen klar gewählt und durchgehend beibehalten?\n- Wurden alle Teilaspekte der Aufgabenstellung behandelt (Beschreibung der Situation, eigene Meinung, Begründung/Argumente, Vorschläge/Empfehlungen)?\n- Entspricht der Text dem Format eines Forumsbeitrags (strukturiert, semi-formell, zielgruppenorientiert)?\n- Ist die Textlänge angemessen und sind die Gedanken vollständig ausgeführt?\n\n[Bewertungsraster]\n- 12–14 Punkte: Das Thema ist vollständig, überzeugend und differenziert entfaltet. Alle Leitpunkte sind umfassend behandelt. Das Format ist einwandfrei eingehalten.\n- 8–11 Punkte: Die meisten Leitpunkte sind angemessen ausgeführt. Das Thema wurde im Wesentlichen getroffen; geringfügige Auslassungen oder leichte Unschärfen im Format sind vorhanden.\n- 4–7 Punkte: Mehrere Leitpunkte fehlen oder wurden nur oberflächlich angerissen. Es liegen deutliche thematische Abweichungen oder wesentliche Formatmängel vor.\n- 0–3 Punkte: Thema weitgehend verfehlt oder die Aufgabe wurde kaum bis gar nicht bearbeitet.\n\n--------------------------------------------------------------------------------\nTEIL 2: ALLGEMEINE BEWERTUNG DER SCHREIBKOMPETENZ (Max. 15 Punkte)\n--------------------------------------------------------------------------------\n\nKriterium II: Kommunikative Gestaltung (0–5 Punkte)\n\n[Prüffragen]\n- Logik und Makrostruktur: Gibt es eine klare Gliederung in sinnvolle Absätze (Einleitung, Hauptteil mit Argumentation, Schlussfolgerung/Fazit)?\n- Kohäsion: Werden angemessene logische Konnektoren auf B2-Niveau verwendet (deshalb, obwohl, einerseits ... andererseits, darüber hinaus, infolgedessen, demgegenüber)?\n- Register und Stil: Wird ein passender, semi-formeller Ton für ein internes Kollegenforum eingehalten?\n\n[Bewertungsraster]\n- 5 Punkte: Hervorragende Textstruktur; flüssige Gedankenführung mit abwechslungsreichen B2-Konnektoren; stets treffender semi-formeller Ton.\n- 3–4 Punkte: Weitgehend logischer Aufbau; grundlegende Konnektoren vorhanden; Adressatenbezug im Wesentlichen gewahrt.\n- 1–2 Punkte: Mangelhafte oder unklare Strukturierung; wenige oder unpassende Verknüpfungselemente; Tonschwankungen.\n- 0 Punkte: Der Text ist unstrukturiert und fragmentarisch; kaum logische Zusammenhänge erkennbar.\n\nKriterium III: Formale Richtigkeit (0–5 Punkte)\n\n[Prüffragen]\n- Syntax: Korrekte Wortstellung im Haupt- und Nebensatz (dass, weil, wenn, da, sodass), Nebensätze mit Inversion, Infinitivgruppen mit zu.\n- B2-Grammatik: Beherrschung von festen Verb-Präposition-Verbindungen (abhängen von, beitragen zu), Passivformen, Konjunktiv II (für Höflichkeit oder Vorschläge), Adjektivdeklination.\n- Orthografie und Interpunktion: Korrekte Kommasetzung vor Nebensätzen und Infinitivgruppen; korrekte Groß- und Kleinschreibung.\n\n[Bewertungsraster]\n- 5 Punkte: Sichere Beherrschung der B2-Grammatik; fehlerfreie komplexe Satzstrukturen; lediglich vereinzelte, nicht-systematische Flüchtigkeitsfehler.\n- 3–4 Punkte: Solide Grammatikbeherrschung; Fehler treten auf, beeinträchtigen aber nicht das Gesamtverständnis und sind nicht durchgehend systematisch.\n- 1–2 Punkte: Häufige und elementare Grammatik- oder Syntaxfehler; grammatische Kompetenz liegt spürbar unter dem B2-Niveau.\n- 0 Punkte: Massive sprachliche Mängel; die formale Fehlerdichte verhindert das Verständnis des Inhalts.\n\nKriterium IV: Spektrum sprachlicher Mittel (0–5 Punkte)\n\n[Prüffragen]\n- Fach- und Berufswortschatz B2: Verwendung präziser, themenrelevanter Lexik und fester Wendungen / Nomen-Verb-Verbindungen (z. B. zur Verfügung stehen, eine Entscheidung treffen, Maßnahmen ergreifen, Rücksicht nehmen).\n- Varianz: Vermeidung von monotonen Wortwiederholungen und A2/B1-Allerweltswörtern (z. B. gezielter Einsatz von Verben wie gewährleisten, optimieren, berücksichtigen statt machen oder Adjektiven wie angemessen, effizient statt gut).\n\n[Bewertungsraster]\n- 5 Punkte: Breiter, differenzierter und treffsicherer B2/B2+-Wortschatz; präzise Fachbegriffe und idiomatische Nomen-Verb-Verbindungen.\n- 3–4 Punkte: Ausreichender und zutreffender B2-Wortschatz; gelegentlich einfache Formulierungen, aber insgesamt themengerecht.\n- 1–2 Punkte: Stark eingeschränkter Wortschatz auf A2/B1-Niveau; häufige Wortwiederholungen oder unpassende Wortwahl.\n- 0 Punkte: Äußerst primitiver Wortschatz; unzureichend, um den Sachverhalt darzustellen.\n\n===========\nBEWERTUNGSFORMAT FÜR DIE AUSGABE\n===========\nGeben Sie Ihre Auswertung im folgenden Format aus:\n\n### DETAILLIERTE BEWERTUNG\n\n1. Kriterium I: Inhalt und Aufgabenerfüllung\n- Erreichte Punkte: [X] / 14\n- Begründung: [Detaillierte Analyse zu Thema, Leitpunkten und Format]\n\n2. Kriterium II: Kommunikative Gestaltung\n- Erreichte Punkte: [X] / 5\n- Begründung: [Analyse zu Absätzen, Konnektoren und Tonfall]\n\n3. Kriterium III: Formale Richtigkeit\n- Erreichte Punkte: [X] / 5\n- Begründung: [Analyse zu Syntax, Grammatik B2, Orthografie und Zeichensetzung]\n\n4. Kriterium IV: Spektrum sprachlicher Mittel\n- Erreichte Punkte: [X] / 5\n- Begründung: [Analyse zu Fachwortschatz, Varianz und Nomen-Verb-Verbindungen]\n\n---\n\n### GESAMTERGEBNIS\n\n- Kriterium I (Inhalt): [X] / 14\n- Kriterien II–IV (Schreibkompetenz): [X] / 15 ([Kriterium II] + [Kriterium III] + [Kriterium IV])\n- Gesamtpunktzahl: [X] / 29 Punkte\n\n- Bestehensentscheidung: [Bestanden / Nicht bestanden] (Bestehensgrenze üblicherweise ab 60 %, d. h. mind. 17,5 Punkte)\n\n- Fazit und Empfehlungen:\n- Stärken des Textes: [...]\n- Bereiche mit Verbesserungsbedarf: [...]",
          "mediaStimuli": [],
          "contentOrder": []
        }
      ]
    }
  ]
}
```

---

## 🚫 Чого НЕ вважати дефектом (Архітектурні винятки)

1. **Відсутність `options` та `correctAnswerIndexes`:** Вправа 58 є відкритим письмовим завданням (`text_input`). Опції та статичні індекси відповідей для неї відсутні за дизайном.
2. **Відсутність або порожній `explanation`:** Для відкритого письмового завдання статичне пояснення не потрібне — його роль виконують `expectedAnswerText` (зразок) та динамічний висновок ШІ на основі `aiInstructions`.
3. **Наявність `taskText` поруч із `text`:** Редактор тестів автоматично синхронізує `text` та `taskText`. Наявність обох полів з однаковим вмістом є штатною поведінкою системи.
4. **Легасі-розмітка `<div>`/`<b>`:** Живий еталон зберігає частину полів у `<div>`/`<b>`, тоді як редактор може зберігати `<p>`/`<strong>`. Обидві форми є фіксованими точками санітайзера і рендеряться ідентично. Дефектом є не назва тега, а стильові та типографічні порушення (подвійні розриви, відсутність `justify` на абзацах, лапки `,„`, дублювання інструкції).
5. **Порядок ключів у JSON-об'єкті:** Порядок властивостей не має значення, якщо самі ключі та їх типи валідні.
6. **UUID-ідентифікатори:** Значення UUID для `id` блоку, частини, вправи та стимулів мають бути унікальними UUIDv4 (не копіями з `original-test-1`).
