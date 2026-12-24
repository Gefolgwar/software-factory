---
name: hoeren-teil1-check
description: Валідація та QA-аудит модуля Hören - Teil 1 у тестах Deutsch B2 Beruf ExamDE (структура, аудіо-стимули, транскрипція в groupExplanation, ключі, логіка, пояснення).
disable-model-invocation: true
---

# Валідація модуля `Hören - Teil 1` (`/hoeren-teil1-check`, `/horen-teil1-check`)

Цей скіл виконує вичерпний QA-аудит виключно для частини **Hören — Teil 1** (вправи з `continuousIndex` 22–27, тип завдання: `Situationen zuordnen` / аудіо-діалоги: 3 групи по 2 вправи — `Richtig/Falsch` + `Multiple Choice`).

Скіл повністю автономний: містить усі критерії, правила розмітки, інваріанти та канонічний макет еталона (`original-test-1`). Він не потребує зовнішніх скриптів чи допоміжних файлів.

---

## 🎯 Мета та кінцевий результат

Агент аналізує надані дані тесту (JSON, шлях до файлу або ID тесту), перевіряє кожне поле модуля `Hören - Teil 1` за 6 рівнями перевірки, і видає один із двох вердиктів:
1. **«Все окей ✅»** — якщо всі поля, розмітка, аудіо-стимули, транскрипція, логіка, ключі та пояснення відповідають стандартам.
2. **Звіт про дефекти у форматі «UI Action Checklist»** — якщо знайдено будь-які розбіжності, агент видає зрозуміле пояснення візуального впливу в UI (Web Preview та Mobile Flutter) і покроковий чеклист дій мишкою та клавіатурою для виправлення безпосередньо в редакторі адмінки (без редагування коду додатку чи сирого JSON).

> ⚠️ **Важливе правило проєкту:** Редагувати код застосунку заборонено. Ми виконуємо роль контент-редактора/користувача — перевіряємо та коригуємо виключно контент через вебредактор тестів (`http://localhost:3000/test/{test-id}`).

---

## ⚙️ Специфіка та відмінності структури `Hören - Teil 1`

На відміну від модулів читання (`Lesen`), аудіомодуль `Hören - Teil 1` має принципові структурні та змістовні відмінності:

1. **Відсутність текстового стимулу (`groupTextStimuli`):**
   У завданнях на аудіювання первинним стимулом є звуковий файл, тому масив `groupTextStimuli` залишається порожнім або відсутнім.
2. **Аудіо-стимул (`groupMediaStimuli`):**
   Кожна група завдань містить посилання на власний аудіозапис (`type: "audio"`, `url: "media/t1/Hören t1_N.mp3"`). Цей аудіофайл має бути налаштований для групи.
3. **Транскрипція аудіофайлу винесена в `groupExplanation`:**
   Повний текст діалогу (транскрипт аудіозапису) зберігається в полі **«Пояснення групи (Erklärung)»** (`groupExplanation`) на рівні групи завдань. У мобільному інтерфейсі та Web Preview транскрипція рендериться **один раз на початку шторки відповідей** у спеціальному блоці під заголовком `Пояснення до групи`.
4. **Індивідуальні пояснення (`exercise.explanation`):**
   Кожна вправа (22–27) має власне поле пояснення, де наводиться ключ (`Richtige Antwort:`) та коротке обґрунтування (`Erklärung:`), що посилається на конкретну репліку діалогу. **Заборонено дублювати всю транскрипцію всередині пояснення окремої вправи** — це створює надлишкове захаращення інтерфейсу картки.

---

## 📋 Покроковий процес аудиту (Execution Pipeline)

Кожен крок має чіткий критерій завершення (**Completion Criterion**). Не переходьте до наступного кроку, доки не виконано поточний.

### Крок 1. Отримання та виділення даних (Ingestion)
1. Отримати дані цільового тесту з вхідного повідомлення:
   * якщо передано JSON об'єкт/фрагмент — використати його;
   * якщо передано шлях до файлу (наприклад, у `D:/TMP/` або в репозиторії) — прочитати його через `Read`;
   * якщо передано ID тесту або URL (наприклад, `http://localhost:3000/test/original-test-1` або `original-test-1`) — знайти відповідний актуальний JSON-файл тесту.
2. Локалізувати модуль: блок `Hören` (`title: "Hören"`, `order: 2`), частина `Teil 1` (`name: "Teil 1"`, `text: "Situationen zuordnen"`, `order: 0`), вправи `continuousIndex: 22..27`.
* **Критерій завершення:** Знайдено об'єкт `Teil 1` блоку `Hören` та масив із 6 вправ (індекси 22, 23, 24, 25, 26, 27).

---

### Крок 2. Структурні інваріанти та метадані
Перевірити базові константи згідно зі специфікацією B2 Beruf:
1. **Кількість вправ:** Рівно 6 вправ (`continuousIndex` від 22 до 27, `order` від 0 до 5).
2. **Параметри частини:** `name: "Teil 1"`, `text: "Situationen zuordnen"`, `order: 0`, `timeMinutes: 6` (або позитивне число).
3. **Групи:** Рівно 3 групи, по 2 вправи в кожній:
   - `group-1`: вправи 22 та 23;
   - `group-2`: вправи 24 та 25;
   - `group-3`: вправи 26 та 27.
4. **Тип та навичка:** Кожна вправа має `type: "multiple_choice"`, `skill: "hören"`. `single_choice` — дефект: у групі він блокує опцію з тим самим індексом в іншій вправі пари, тож `richtig` у RF-вправі блокує `a)` у MC-вправі.
5. **Бали:** Кожна з 6 вправ має рівно `points: 3` (сумарно за Teil 1 — рівно 18 балів).
6. **Опції за типами вправ:**
   - **Вправи 22, 24, 26 (True/False):** рівно 2 опції — `"richtig"` та `"falsch"` (маленькими літерами, без розділових знаків). `correctAnswerIndexes`: `[0]` або `[1]`.
   - **Вправи 23, 25, 27 (Multiple Choice):** рівно 3 опції у форматі `"a) {хвіст}."`, `"b) {хвіст}."`, `"c) {хвіст}."` (маленька літера з дужечкою `)` + один пробіл + продовження речення з обов'язковою крапкою в кінці). `correctAnswerIndexes`: `[0]`, `[1]` або `[2]`.
   - Кожна опція має унікальний `id`.
7. **Аудіо-стимули (`groupMediaStimuli`) — один аудіофайл на дві вправи:**
   - У кожній із трьох груп присутній рівно **один спільний аудіозапис на дві вправи групи** (`type: "audio"`, `url: "media/t1/Hören t1_N.mp3"`):
     - Group 1 (Ü22–23): `media/t1/Hören t1_1.mp3`
     - Group 2 (Ü24–25): `media/t1/Hören t1_2.mp3`
     - Group 3 (Ü26–27): `media/t1/Hören t1_3.mp3`
   - Стимул є спільним для обох вправ групи (RF + MC) і підключається на рівні групи (зберігається на першій вправі або дублюється в обох, звідки компонент `collectGroupMedia` зчитує його для відтворення всього блоку).
8. **Мітки шляху:** `pathLabel: "Hören - Teil 1 - Gruppe 1 - Übung 22"` ... `"Hören - Teil 1 - Gruppe 3 - Übung 27"`.
9. **Порожні текстові стимули:** `textStimuli: []`, `mediaStimuli: []`, `groupTextStimuli: []`.
* **Критерій завершення:** Усі структурні поля, типи завдань, групи, бали, опції та аудіо-стимули перевірено на відповідність контракту.

---

### Крок 3. Оформлення та верстка інструкцій, питань та опцій (Typography, HTML та UI)
1. **Інструкція завдання (`text` вправи):**
   - Канонічний текст інструкції однаковий для кожної пари вправ, але адаптований за номерами завдань:
     - Для Gruppe 1 (Ü22–23): `Markieren Sie Ihre Lösungen für die Aufgaben 22–23 auf dem Antwortbogen.`
     - Для Gruppe 2 (Ü24–25): `Markieren Sie Ihre Lösungen für die Aufgaben 24–25 auf dem Antwortbogen.`
     - Для Gruppe 3 (Ü26–27): `Markieren Sie Ihre Lösungen für die Aufgaben 26–27 auf dem Antwortbogen.`
   - Діапазони вправ пишуться через коротке тире `–` (en-dash, 22–23), а не дефіс `-`.
   - Текст інструкції — компактний монолітний блок без сторонніх розривів всередині речень і без сирих `\n`.
2. **Текст запитання (`questionText`):**
   - **Для вправ 22, 24, 26 (True/False):**
     Повне стверджувальне речення щодо змісту діалогу. Обов'язкова крапка в кінці. Коротка фраза не повинна розтягуватися неприродно з вирівнюванням по ширині (`justify`), якщо це спричиняє «дірки» між словами.
   - **Для вправ 23, 25, 27 (Multiple Choice):**
     Іменниковий початок речення (Satzanfang), наприклад: `Raphael`, `Während des Oktoberfests benötigt die Notaufnahme`, `Die Firma UniTech möchte`.
     **БЕЗ крапки в кінці**, оскільки опції граматично продовжують це речення і самі несуть завершальну крапку.
3. **Опції відповідей:**
   - MC-опції починаються з маленької літери з дужечкою `)`, містять один пробіл (`a) `, `b) `, `c) `) та обов'язково закінчуються крапкою.
4. **Єдиний стандарт нумерації (Числа з крапкою, літери з дужечкою):**
   - **Числа/цифри:** якщо в тексті стимулів, транскрипції, інструкцій, номерів чи прикладів є цифрова нумерація — обов'язково використовується крапка після числа (`1.`, `2.`, `22.`, `23.`).
   - **Літери:** якщо літерна нумерація (варіанти відповідей, пункти розбору дистракторів, посилання) — обов'язково закриваюча дужка `)` (`a)`, `b)`, `c)`). Жодних варіантів без дужки (`a `, `a.`)!
* **Критерій завершення:** Інструкції звірено за номерами вправ і тире; перевірено наявність завершальних крапок у RF-питаннях та їх відсутність у Satzanfang для MC; дотримано єдиний стандарт нумерації (`1.` і `a)`).

---

### Крок 4. Оформлення транскрипції в `groupExplanation` (Special Focus: Transcription QA)
Поле `groupExplanation` є ключовим елементом частини Hören. Воно відображає стенограму аудіозапису для користувача після завершення вправи.

1. **Наявність та розміщення:**
   - Кожна з трьох груп обов'язково має заповнене поле `groupExplanation`.
   - Обидві вправи кожної групи містять ідентичний вміст транскрипції.
2. **Заголовок транскрипції:**
   - Починається з жирного заголовка: `<div style="text-align: left;"><b>Transkription:</b></div>` або `<p style="text-align: left;"><strong>Transkription:</strong></p>`.
   - Заголовок вирівняний **ліворуч** — це коротка шапка, а не текст для читання. Деталі — в пункті 6 (правило T3).
   - Заголовок відділений від першої репліки відступом (окремий блок).
3. **Структура реплік діалогу:**
   - Кожна репліка спікера — це окремий логічний блок:
     `<div>{Спікер}: {Текст репліки}</div>` або `<p>{Спікер}: {Текст репліки}</p>`.
     (наприклад: `Sprecher 1: ...`, `Raphael: ...`, `Andrea: ...`, `Pavel: ...`, `Frau Martini: ...`, `Verkäufer: ...`).
   - Між різними репліками спікерів обов'язково стоїть розділювач: `<div><br></div>` або `<p><br></p>`.
4. **Заборона розірваних речень та артефактів OCR/верстки (Правило T1):**
   - **Категорично неприпустимо** розривати репліку одного спікера порожніми блоками або розділювачами `<div><br></div>` посеред речення!
   - Приклади грубих дефектів верстки транскрипту:
     - Розрив імен/ролей спікера: `<div>Frau</div><div><br></div><div>Martini: Hallo...</div>` (слово «Frau» відірване від прізвища!).
     - Розрив фрази з утворенням псевдо-спікера:
       `...für unsere beiden neuen</div><div><br></div><div>Kollegen: Nächste Woche...` (фраза «neuen Kollegen» розірвана порожнім рядком, а «Kollegen:» виглядає як ім'я спікера!).
     - Розрив чисел та часу:
       `...Schicht von 22:00</div><div><br></div><div>Uhr bis morgens um 6:00 Uhr...` (час «22:00 Uhr» розбито через `<br>`).
   - Усі репліки одного висловлювання спікера мають бути об'єднані в один цілісний блок.
5. **Відсутність `class="tight"` у транскрипції (Правило T2):**
   - У `groupExplanation` заборонено використовувати `class="tight"`, щоб не притискати репліки одна до одної з нульовим відступом.
6. **Вирівнювання транскрипції (Правило T3, канон `groupExplanation`) — заголовок ліворуч, репліки по ширині:**
   - **Заголовок `Transkription:` — `text-align: left`** (коротка шапка, не текст для читання).
   - **Кожна репліка спікера — `text-align: justify`:** `<p style="text-align: justify;">{Спікер}: {Текст}</p>` (або `<div style="text-align: justify;">`). Те саме для таймкодованих абзаців монологової форми.
   - **Порожні розділювачі між репліками лишаються голими** — `<div><br></div>` / `<p><br></p>`, без `style`. Тексту в них немає, вирівнювати нічого.
   - **Чому `justify` на коротких репліках нешкідливий:** `text-align: justify` не розтягує **останній рядок** абзацу, а кожна репліка — окремий блок. Однорядкова репліка («Ja, klar.», «Mache ich.») є водночас останнім рядком і не розтягується взагалі; вирівнюються лише незавершальні рядки довгих реплік — рівний правий край у Web Preview та Flutter.
   - **Той самий канон, що й у `Hören - Teil 3`** (`/hoeren-teil3-check`, правило T3) — обидві частини тримають транскрипт у `groupExplanation` і вирівнюють його однаково.
   - **Стан корпусу (перевірено 2026-09-20):** до міграції `justify` мав **лише `original-test-1`** (і то разом із заголовком і розділювачами), а решта 11 тестів не мали жодного `text-align`. Мігровано всі 12: 36 заголовків → `left`, 335 реплік → `justify`, 26 розділювачів → голі. Відсутність `justify` на репліці — дефект.
* **Критерій завершення:** Усі три транскрипції перевірено на наявність заголовка (вирівняний **ліворуч**), цілісність реплік без розривів посеред слів/речень, коректність імен спікерів, наявність розділювачів між репліками (голих, без `style`) та обов'язкове вирівнювання **реплік** по ширині (`text-align: justify`).

---

### Крок 5. Логіка, повнота завдання та взаємна узгодженість
1. **Змістовна відповідність аудіо:**
   - Твердження у вправах 22, 24, 26 (RF) прямо випливають зі змісту діалогу та однозначно підтверджуються або спростовуються репліками транскрипту.
   - Питання у вправах 23, 25, 27 (MC) мають лише один однозначно правильний варіант відповіді, а два інші є спростовними дистракторами.
2. **Відсутність штучного дублювання транскрипту в `explanation`:**
   - Поле `explanation` конкретної вправи повинно містити лише обґрунтування відповіді, а не копіювати весь діалог.
* **Критерій завершення:** Підтверджено фактологічну однозначність відповідей та якість дистракторів на основі транскрипту.

---

### Крок 6. Ключі відповідей та оформлення пояснень (Explanations)
Перевірити поле `explanation` для кожної з 6 вправ (22..27):
1. **Наявність:** Кожна вправа зобов'язана мати заповнене поле `explanation`.
2. **Збіг індексу та літери/значення (Правило E5):**
   - Для RF (Ü22, Ü24, Ü26):
     `correctAnswerIndexes: [0]` відповідає `richtig`.
     `correctAnswerIndexes: [1]` відповідає `falsch`.
     Рядок `Richtige Antwort: {richtig|falsch}` мусить ідеально збігатися з цим значенням.
   - Для MC (Ü23, Ü25, Ü27):
     `correctAnswerIndexes: [0]` -> `a)`, `[1]` -> `b)`, `[2]` -> `c)`.
     У `Richtige Antwort:` вказується **літера з дужечкою разом із повним текстом варіанта** (точно як у відповідній опції: напр. `c) soll sich mit den Regeln für Arbeitsschutz vertraut machen.`).
3. **Канонічний уніфікований формат `explanation`:**
   - **Для RF-вправ (Ü22, Ü24, Ü26):**
     ```html
     <p><strong>Richtige Antwort:</strong> {richtig|falsch}</p><p style="text-align: justify;"><strong>Erklärung:</strong> {Текст пояснення з посиланням на транскрипт}</p>
     ```
     (Легасі-еквівалент: `<div><b>Richtige Antwort:</b> ...</div><div style="text-align: justify;"><b>Erklärung:</b> ...</div>`).
     - Перший блок: короткий рядок відповіді, **без** `class="tight"`, **без** `justify`.
     - Другий блок: обґрунтування, обов'язковий `style="text-align: justify;"`, **без** `class="tight"`.
   - **Для MC-вправ (Ü23, Ü25, Ü27):**
     ```html
     <p><strong>Richtige Antwort:</strong> {letter}) {текст опції}</p><p style="text-align: justify;"><strong>Erklärung:</strong> Zu a): {Пояснення}</p><p style="text-align: justify;">Zu b): {Пояснення}</p><p style="text-align: justify;">Zu c): {Пояснення}</p>
     ```
     (або єдиний абзац `Erklärung:` з вирівнюванням `text-align: justify;`, де розбір оформлено як `Zu a): ... Zu b): ... Zu c): ...`).
     - **Порядок блоків `Zu` — завжди алфавітний: `Zu a):` → `Zu b):` → `Zu c):`, а `Erklärung:` стоїть на блоці `Zu a):`** — незалежно від того, яка літера правильна. Правильний варіант позначається словом `Richtig` у своєму блоці (`Zu b): Richtig. …`), а не виносом угору. Це канон усього корпусу (`original-test-1..3`): виніс правильного варіанта на перше місце читається як порушення стандарту, навіть якщо формально всі три блоки на місці.
     - **Категорична заборона `class="tight"` (Правило I4):**
       Ані перший блок «Richtige Antwort», ані блоки «Zu a)/b)/c)» не повинні містити `class="tight"`. За наявності `class="tight"` абзаци злипаються з нульовим відступом (`margin-bottom: 0`), що візуально ламає охайність картки в UI.
   - **Заборона злиття через `<br>`:** «Richtige Antwort» та «Erklärung» — це окремі блокові абзаци, а не один абзац із розділювачем `<br>`.
4. **Змістовна якість пояснення:**
   - Пояснення посилається на конкретні репліки або цитати співрозмовників із транскрипції.
   - Для MC-вправ обов'язково прокоментовано не лише правильний варіант, а й пояснено, чому інші два є хибними.
   - Кожен із трьох блоків `Zu x):` починається зі слова `Richtig` або `Falsch` із крапкою — це маркер, за яким перевіряється відповідність ключу.
* **Критерій завершення:** Усі 6 пояснень перевірено на відповідність ключам, алфавітний порядок блоків `Zu` та повноту розбору дистракторів, а також на відсутність дефекту злипання `class="tight"`.

---

### Крок 7. Формування вердикту та звіту

#### Підсумкова таблиця перевірки (обов'язкова в обох варіантах)
Після вердикту **завжди** виводиться зведена таблиця: один рядок на критерій, статус — зелена галочка ✅ (пройдено) або червоний хрестик ❌ (не пройдено). Рядок стає ❌ за будь-якого дефекту в межах критерію. Вердикт «Все окей ✅» можливий лише коли **всі** рядки ✅.

```markdown
| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 6 вправ (22–27), 3 групи, навичка hören, points = 3 кожна (всього 18), 1 спільний аудіофайл на 2 вправи групи (`groupMediaStimuli`) | ✅ |
| 2 | Опції: RF (richtig/falsch), MC (a)/b)/c) з дужечкою, пробілом і крапкою); єдиний стандарт нумерації | ✅ |
| 3 | Оформлення завдань: діапазони 22–23/24–25/26–27 з тире `–`, питання RF з крапкою, MC — без | ✅ |
| 4 | Транскрипція (`groupExplanation`): заголовок `Transkription:` ліворуч, цілісність реплік (без розривів слів/речень на кшталт Frau/Martini чи neuen/Kollegen), голі розділювачі між спікерами, вирівнювання реплік по ширині (`text-align: justify`) | ❌ |
| 5 | Логіка: відповіді підтверджуються діалогом, дистрактори спростовуються | ✅ |
| 6 | Ключі: `correctAnswerIndexes` збігаються з `Richtige Antwort` (буква/слово + повний хвіст) | ✅ |
| 7 | Пояснення (`explanation`): уніфікований формат без `class="tight"`, без дублювання транскрипту | ❌ |
```

#### Варіант А: Все гаразд
Якщо всі критерії кроків 2–6 виконано без зауважень, вивести підсумок:
```markdown
### Результат перевірки: Hören - Teil 1

**Вердикт: Все окей ✅**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 6 вправ (22–27), 3 групи, навичка hören, points = 3 кожна (всього 18), аудіо на місці | ✅ |
| 2 | Опції: RF (richtig/falsch), MC (a)/b)/c) з дужечкою, пробілом і крапкою); єдиний стандарт нумерації | ✅ |
| 3 | Оформлення завдань: діапазони з тире `–`, пунктуація питань | ✅ |
| 4 | Транскрипція: цілісні репліки в `groupExplanation`, без розривів, заголовок ліворуч, репліки по ширині (`justify`) | ✅ |
| 5 | Логіка: однозначність та обґрунтованість відповідей | ✅ |
| 6 | Ключі: точний збіг індексів та тексту відповідей | ✅ |
| 7 | Пояснення: уніфікований формат без `class="tight"` | ✅ |
```

#### Варіант Б: Виявлено дефекти (Формат «UI Action Checklist»)
Якщо є хоча б одна невідповідність, агент формує звіт для **ручного виправлення користувачем через вебредактор адмінки**. Кожен дефект супроводжується описом його візуального прояву в UI та покроковим чеклистом:

```markdown
### Результат перевірки: Hören - Teil 1

**Вердикт: Виявлено дефекти ❌**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура | ✅ |
| 2 | Опції | ✅ |
| 3 | Оформлення завдань | ✅ |
| 4 | Транскрипція (`groupExplanation`) | ❌ |
| 5 | Логіка | ✅ |
| 6 | Ключі | ✅ |
| 7 | Пояснення вправ (`explanation`) | ❌ |

#### Defect Card 1: {Зрозумілий опис проблеми, напр.: Розрив репліки спікера та розбиття імені в транскрипції Gruppe 3}
- **Локація в UI:** Блок Hören → Teil 1 → Gruppe 3 → поле «Пояснення групи (Erklärung)»
- **Критерій:** Критерій 4 (Транскрипція, Правило T1)

##### 👁️ Візуальний стан в UI (що бачить користувач):
- **Web Preview:** {як це виглядає у веб-перегляді: ім'я «Frau» висить окремим рядком, потім порожній рядок, а далі рядок «Martini:...»}
- **Мобільний додаток (Flutter):** {у шторці «Пояснення до групи» репліка візуально розпадається на два шматки, погіршуючи сприйняття діалогу}
- **Що зміниться після виправлення:** {репліка стане монолітною: «Frau Martini: ...» з чітким розділювачем лише перед наступним співрозмовником}

##### 🖱️ Покроковий чеклист виправлення в UI (дії користувача):
1. **Відкрити редактор:** Перейти за посиланням `http://localhost:3000/test/{test-id}`.
2. **Знайти елемент:** У дереві тесту вибрати блок **Hören** → **Teil 1** → розгорнути **Gruppe 3** → поле **«Пояснення групи (Erklärung)»**.
3. **Виконати правку мишкою та клавіатурою:**
   - Встановити курсор після слова «Frau» та натиснути `Delete` (або `Backspace` перед «Martini»), щоб об'єднати рядок у `Frau Martini: Hallo...`.
   - Переконатися, що між репліками різних спікерів стоїть один порожній рядок (натискання `Enter`).
4. **Зберегти:** Натиснути кнопку **Save** у верхньому меню.
5. **Перевірити:** Повторно запустити команду `/hoeren-teil1-check http://localhost:3000/test/{test-id}`.

##### 📋 Технічні подробиці (для довідки):
- **Поле:** `blocks[2].teils[0].exercises[4].groupExplanation`
- **Фактичний стан:** `<div>Frau</div><div><br></div><div>Martini: ...</div>`
- **Очікуваний стан:** `<div>Frau Martini: ...</div>`
```

---

## 🏛️ Канонічний макет еталона (`original-test-1`)

Фрагмент живого еталона частини `Hören - Teil 1` для орієнтиру та звірки:

```json
{
  "name": "Teil 1",
  "text": "Situationen zuordnen",
  "order": 0,
  "timeMinutes": 6,
  "exercises": [
    {
      "continuousIndex": 22,
      "order": 0,
      "group": "group-1",
      "pathLabel": "Hören - Teil 1 - Gruppe 1 - Übung 22",
      "skill": "hören",
      "type": "multiple_choice",
      "points": 3,
      "text": "Sie hören drei Gespräche. Zu jedem Gespräch gibt es zwei Aufgaben. Ist die Aussage dazu richtig oder falsch und welche Antwort (a, b oder c) passt am besten? Markieren Sie Ihre Lösungen für die Aufgaben 22–23 auf dem Antwortbogen. Sie hören die Gespräche einmal.",
      "questionText": "Der Vorgesetzte erklärt Rafael seine heutigen Aufgaben.",
      "correctAnswerIndexes": [1],
      "options": [
        { "id": "opt-rf-1", "text": "richtig" },
        { "id": "opt-rf-2", "text": "falsch" }
      ],
      "explanation": "<p><strong>Richtige Antwort:</strong> falsch</p><p style=\"text-align: justify;\"><strong>Erklärung:</strong> Der Vorgesetzte erklärt Raphael nicht die spezifischen Aufgaben für heute, sondern seine generelle Zuständigkeit (seinen Posten) in der Küche, nämlich das Gemüse, die Beilagen und die Eierspeisen.</p>",
      "groupMediaStimuli": [
        {
          "id": "media-g1",
          "url": "media/t1/Hören t1_1.mp3",
          "type": "audio"
        }
      ],
      "groupExplanation": "<p style=\"text-align: justify;\"><strong>Transkription:</strong></p><p style=\"text-align: justify;\">Sprecher 1: Okay, Raphael. Unsere Küche hast du ja schon gesehen. Hier rechts wird nur Fleisch zubereitet. Dort drüben Fisch und hier, wo wir sind, da wird das Gemüse gewaschen. Jeder von uns hat ja seinen festen Zuständigkeitsbereich, also seinen Posten. Du bist für das Gemüse und die Beilagen verantwortlich.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Raphael: Ja, das haben wir im Vorstellungsgespräch so geklärt. Und ich soll auch Eierspeisen zubereiten.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Sprecher 1: Richtig. Die Posten der anderen Kollegen erkläre ich dir dann später. Ach, das Wichtigste ist, dass du dich selbst um deine Geräte kümmern musst. Also ich meine die Pflege und die Instandhaltung von Messern, Schüsseln und so weiter. Und wenn du neue Geräte brauchst, meld dich bitte sofort.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Raphael: Ja, okay. Muss ich mich eigentlich auch um die Vorräte kümmern oder macht jemand anders den Einkauf?</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Sprecher 1: Das macht der Küchenchef persönlich. Er überprüft jeden Mittag auch die Bestände der frischen Lebensmittel wie Gemüse und Obst, und er erledigt die Bestellungen.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Raphael: Alles klar. Ich nehme an, dass wir jeden Morgen eine Einsatzbesprechung haben?</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Sprecher 1: Ja, klar. Die ist immer um halb neun und dauert ungefähr 20 Minuten. Um spätestens neun müssen wir mit der Arbeit anfangen, damit zur Mittagszeit alle Speisen fertig sind.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Raphael: Das macht Sinn. Das Essen muss ja pünktlich auf die Tische.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Sprecher 1: Eben. Ach, und noch eine wichtige Sache. Darüber hatten wir ja schon kurz gesprochen: Wie verhält man sich, wenn ein Feuer ausbricht? In einer Küche kann ja immer mal was passieren. Ich habe die Hinweise für dich ausgedruckt. Lies dir das bitte unbedingt aufmerksam durch. Da stehen auch noch andere wichtige Infos und Vorschriften zur Sicherheit und zum gesunden Arbeiten drin.</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Raphael: Mache ich. Bei Fragen kann ich mich doch an dich wenden?</p><p style=\"text-align: justify;\"><br></p><p style=\"text-align: justify;\">Sprecher 1: Na klar. Immer.</p>",
      "textStimuli": [],
      "mediaStimuli": [],
      "groupTextStimuli": []
    },
    {
      "continuousIndex": 23,
      "order": 1,
      "group": "group-1",
      "pathLabel": "Hören - Teil 1 - Gruppe 1 - Übung 23",
      "skill": "hören",
      "type": "multiple_choice",
      "points": 3,
      "text": "Sie hören drei Gespräche. Zu jedem Gespräch gibt es zwei Aufgaben. Ist die Aussage dazu richtig oder falsch und welche Antwort (a, b oder c) passt am besten? Markieren Sie Ihre Lösungen für die Aufgaben 22–23 auf dem Antwortbogen. Sie hören die Gespräche einmal.",
      "questionText": "Raphael",
      "correctAnswerIndexes": [2],
      "options": [
        { "id": "opt-mc-1", "text": "a) ist verantwortlich für die Lagerbestände der frischen Lebensmittel." },
        { "id": "opt-mc-2", "text": "b) muss seine eigenen Arbeitsgeräte mitbringen." },
        { "id": "opt-mc-3", "text": "c) soll sich mit den Regeln für Arbeitsschutz vertraut machen." }
      ],
      "explanation": "<p><strong>Richtige Antwort:</strong> c) soll sich mit den Regeln für Arbeitsschutz vertraut machen.</p><p style=\"text-align: justify;\"><strong>Erklärung:</strong> Zu a): Falsch. Der Küchenchef persönlich kümmert sich um die Lagerbestände und den Einkauf.</p><p style=\"text-align: justify;\">Zu b): Falsch. Er muss sich zwar um die Pflege und Instandhaltung seiner Arbeitsgeräte kümmern, aber es wird nicht gesagt, dass er sie selbst mitbringen muss (im Gegenteil: er soll sich melden, wenn er neue Geräte braucht).</p><p style=\"text-align: justify;\">Zu c): Richtig. Der Vorgesetzte gibt ihm einen Ausdruck mit Hinweisen zum Verhalten bei Feuer sowie zu Sicherheits- und Gesundheitsvorschriften („Lies dir das bitte unbedingt aufmerksam durch“).</p>",
      "groupMediaStimuli": [
        {
          "id": "media-g1",
          "url": "media/t1/Hören t1_1.mp3",
          "type": "audio"
        }
      ],
      "groupExplanation": "{ідентичний вміст транскрипції, як у Übung 22}"
    }
  ]
}
```

> **Стан живого еталона (`original-test-1`):**
> Еталон `original-test-1` повністю відповідає всім критеріям: репліки транскрипції в `groupExplanation` монолітні, заголовок `Transkription:` вирівняний ліворуч, репліки — по ширині (`text-align: justify;`), розділювачі голі, `class="tight"` у поясненнях вправ відсутній, аудіостимули коректно підключені.
>
> **Уніфікація корпусу (2026-09-20):** правило T3 поширено на всі 12 тестів. Було: `justify` лише в `original-test-1` (разом із заголовком і розділювачами), решта 11 — без жодного `text-align`. Стало однаково в усіх: 36 заголовків → `left`, 335 реплік → `justify`, 26 розділювачів → голі. Бекапи — `D:/TMP/_backup_original-test-{1..12}_t1justify_*.json`, скрипт `D:/TMP/t1-justify-canon.mjs` (dry-run за замовчуванням, `--write` для запису).

---

## 🚫 Чого НЕ вважати дефектом (Архітектурні винятки)

1. **Один аудіофайл на дві вправи групи (`groupMediaStimuli`):** У кожній групі один аудіозапис обслуговує обидва завдання (RF + MC). Збереження аудіостимулу на рівні групи (присутній на першій вправі пари, звідки його зчитує `collectGroupMedia` для побудови спільного відеоплеєра) є штатним архітектурним контрактом, а **НЕ** дефектом.
2. **Відсутність текстового стимулу (`groupTextStimuli: []` або відсутній):** Це специфіка розділу аудіювання — стимулом є файл у `groupMediaStimuli`, а не текст.
3. **Легасі-розмітка `<div>`/`<b>` vs `<p>`/`<strong>`:** Обидві форми рендеряться санітайзером і браузером однаково. Дефектом є лише стильові порушення (наявність небажаного `class="tight"` у поясненнях, розриви тексту всередині реплік або злиття реплік без розділювача), а не назва тега.
4. **Різні літери відповідей між вправами:** На відміну від Lesen Teil 1, для частин з MC/RF розподіл правильних відповідей залежить виключно від змісту запису.
5. **Порядок ключів у JSON:** Порядок ключів ролі не грає, якщо їхні типи валідні.
6. **UUID:** Усі нові об'єкти повинні мати валідні унікальні UUID.
