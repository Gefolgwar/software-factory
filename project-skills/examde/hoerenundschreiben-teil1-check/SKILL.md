---
name: hoerenundschreiben-teil1-check
description: Валідація та QA-аудит модуля Hören und Schreiben - Teil 1 у тестах Deutsch B2 Beruf ExamDE (структура, аудіо-стимул, Notizenvorlage, транскрипція в groupExplanation, ключі, логіка, пояснення).
disable-model-invocation: true
---

# Валідація модуля `Hören und Schreiben - Teil 1` (`/hoerenundschreiben-teil1-check`, `/hoerenundschreiben-check`, `/hoerenundshreiben_Teil 1_check`)

Цей скіл виконує вичерпний QA-аудит виключно для комбінованого модуля **Hören und Schreiben — Teil 1 — Gruppe 1** (вправи з `continuousIndex` 41–45: завдання на телефонне повідомлення — вибір причини дзвінка `Grund für den Anruf` + складання телефонної нотатки `Notizen schreiben` за бланком `Notizenvorlage` + 3 нумераційні заглушки).

Скіл повністю автономний: містить усі критерії, правила розмітки, інваріанти та канонічний макет еталона (`original-test-1`). Він не потребує зовнішніх скриптів чи допоміжних файлів.

> ⚠️ **Важливе правило проєкту:** Редагувати код додатку чи веб-платформи суворо заборонено! Ми виконуємо виключно роботу контент-редактора / користувача: перевіряємо контент тестів та описуємо кроки виправлення, які користувач може внести безпосередньо через веб-редактор адмінки (`http://localhost:3000/test/{test-id}`).

---

## 🎯 Мета та кінцевий результат

Агент аналізує надані дані тесту (JSON, шлях до файлу або ID тесту), перевіряє кожне поле модуля `Hören und Schreiben - Teil 1` за 6 рівнями перевірки, і видає один із двох вердиктів:
1. **«Все окей ✅»** — якщо всі поля, розмітка, аудіо-стимул, бланк нотаток, транскрипція, логіка, ключі та пояснення відповідають стандартам.
2. **Звіт про дефекти у форматі «UI Action Checklist»** — якщо знайдено будь-які розбіжності, агент видає зрозуміле пояснення візуального впливу в UI (Web Preview та Mobile Flutter) і покроковий чеклист дій мишкою та клавіатурою для виправлення безпосередньо в редакторі адмінки (без редагування коду додатку чи сирого JSON).

---

## ⚙️ Специфіка та відмінності структури `Hören und Schreiben - Teil 1`

На відміну від модулів суто читання (`Lesen`) чи суто аудіювання (`Hören`), модуль `Hören und Schreiben - Teil 1` має унікальну гібридну архітектуру, пов'язану зі стандартом іспиту telc Deutsch B2 Beruf:

1. **Гібридний характер (Hören + Schreiben):**
   - Модуль розташований в окремому блоці `Hören und Schreiben` (`blocks[3]`, `order: 3`).
   - Частина `Teil 1` (`name: "Teil 1"`, `text: "Telefonnotiz"`, `timeMinutes: 5`, `order: 0`).
   - Складається з однієї групи `group-1`, яка об'єднує завдання на аудіювання та письмову фіксацію інформації.

2. **Композиція вправ (41–45):**
   - **Вправа 41 (`single_choice`, 3 бали, навичка `hören`):** Розуміння загального змісту дзвінка (`Grund für den Anruf`). Має рівно 3 канонічні варіанти відповіді з дужечкою: `"a) Angebot"`, `"b) Bestellung/Buchung"`, `"c) Beschwerde"`.
   - **Вправа 42 (`text_input`, 9 балів, навичка `schreiben`):** Складання письмової телефонної нотатки (`42–45 Notizen schreiben`). Оцінює здатність зафіксувати 4 ключові поля: Name, Telefonnummer, Weitere Informationen, Zu erledigen (сумарно 9 балів за критеріями B2 Beruf). Має прикріплений текстовий стимул — бланк `Notizenvorlage`.
   - **Вправи 43, 44, 45 (`single_choice`, 0 балів, `hidden: true`):** Службові вправи-заглушки (numbering keepers), створені для збереження наскрізної офіційної нумерації завдань екзамену (42..45) у системі. Містять єдину опцію `"Ich habe verstanden"`.

3. **Аудіо-стимул (`groupMediaStimuli`):**
   - Первинним стимулом є один спільний аудіофайл на весь модуль: `type: "audio"`, `url: "media/t{N}/Hören und Schreiben.mp3"`.
   - Задається на рівні групи (прикріплений до вправи 41 або транслюється через групу).

4. **Текстовий стимул — бланк `Notizenvorlage` (`textStimuli`):**
   - Присутній виключно у вправі 42: `name: "Text 1"`.
   - Служить візуальним зразком структури нотатки, за яким користувач заповнює текстове поле.
   - ⚠️ **Сувора заборона редагування (Поле S settings):** Текстовий стимул (вікно налаштувань стимулу по кнопці **«S»** у панелі редактора) із бланком `Notizenvorlage` є недоторканним. Його контент **редагувати не можна**. Він залишається точно в тому вигляді, у якому він є, і не підлягає зміні чи ручному редагуванню.

5. **Особлива роль транскрипції аудіофайлу в `groupExplanation`:**
   - Повний текст телефонного повідомлення зберігається в полі **«Пояснення групи (Erklärung - опціонально)»** (`groupExplanation`) на рівні групи.
   - У мобільному додатку (Flutter) та Web Preview транскрипція рендериться **один раз на початку шторки відповідей** у спеціальній панелі під заголовком `Пояснення до групи`.
   - Транскрипція вимагає обов'язкового вирівнювання по ширині (`style="text-align: justify;"`) для охайного газетного вигляду та абсолютної цілісності тексту без обірваних речень.

6. **Індивідуальні пояснення (`explanation`):**
   - **Вправа 41:** Має коротке поле відповіді та детальне обґрунтування з посиланням на слова спікера з аудіо. **Заборонено дублювати всю транскрипцію в `explanation` Ü41**, оскільки вона вже є в `groupExplanation`.
   - **Вправа 42:** Для `text_input` поле `explanation` залишається порожнім / undefined, оскільки оцінювання проводиться за шкалою через `aiInstructions` та зразок `expectedAnswerText`.
   - **Вправи 43–45:** Мають уніфіковане службове пояснення-заглушку без дефектних класів.

---

## ⚙️ Механіка рендерингу та типографіки (Typography & Layout Invariants)

1. **Що збережено — те й відрендерено:** Прев'ю викликає `formatForPreview()`, який збігається з санітайзером при збереженні (`sanitizeRichText()`).
2. **Поодинокий `<br>` усередині блоку стає `class="tight"`:** Функція `splitBrToParagraphs()` перетворює кожен сегмент, відокремлений одним `<br>`, на блок із `class="tight"`.
3. **`class="tight"` = 0px знизу:** Клас `.tight` встановлює `margin-bottom: 0px`. Використання його в поясненнях ламає відступи й склеює рядки впритул.
4. **Вирівнювання по ширині (`justify`):**
   - **Обов'язкове:** на довгих абзацах (змістовні абзаци реплік телефонного повідомлення в `groupExplanation`, обґрунтування відповіді в `explanation` Ü41, зразок відповіді `expectedAnswerText` у Ü42).
   - **Заборонене:** на коротких рядках та заголовках (заголовок `Transkription:`, інструкція `text`, заголовок завдання `questionText`, поля форми `Notizenvorlage`, порожні рядки-розділювачі). Короткі рядки та заголовок `Transkription:` повинні залишатися з вирівнюванням по лівому краю, оскільки примусовий `justify` на них неприродно розтягує слова з утворенням прогалин.
5. **Чистота від службових артефактів:** Тексти не повинні містити службових атрибутів ProseMirror (`data-path-to-node`, `data-index-in-node`), сирих символів табуляції `\t` чи непарних тегів.

---

## 📋 Покроковий процес аудиту (Execution Pipeline)

Кожен крок має чіткий критерій завершення (**Completion Criterion**). Не переходьте до наступного кроку, доки не виконано поточний.

### Крок 1. Отримання та виділення даних (Ingestion)
1. Отримати дані цільового тесту:
   * якщо передано JSON фрагмент — використати його;
   * якщо передано шлях до файлу — прочитати його через `Read`;
   * якщо передано ID тесту або URL (наприклад, `http://localhost:3000/test/original-test-1` або `original-test-1`) — отримати актуальний живий документ із бази через `node .claude/skills/test-audit/scripts/fetch_tests.mjs --ids <id> --out D:/TMP/_live_fetch`.
2. Локалізувати модуль: блок `Hören und Schreiben` (`title: "Hören und Schreiben"`, `order: 3`), частина `Teil 1` (`name: "Teil 1"`, `text: "Telefonnotiz"`, `order: 0`), вправи з `continuousIndex: 41..45`.
* **Критерій завершення:** Знайдено об'єкт `Teil 1` блоку `Hören und Schreiben` та рівно 5 вправ (індекси 41, 42, 43, 44, 45).

---

### Крок 2. Структурні інваріанти та метадані
Перевірити базові константи згідно зі специфікацією B2 Beruf:
1. **Кількість вправ:** Рівно 5 вправ (`continuousIndex` 41–45, `order` 0–4).
2. **Параметри блоку та частини:**
   - Блок: `title: "Hören und Schreiben"`, `order: 3`, `timeMinutes: 5`.
   - Частина: `name: "Teil 1"`, `text: "Telefonnotiz"`, `order: 0`, `timeMinutes: 5`.
3. **Група:** Усі 5 вправ мають `group: "group-1"`.
4. **Типи завдань та навички:**
   - Вправа 41: `type: "single_choice"`, `skill: "hören"`, `points: 3`.
   - Вправа 42: `type: "text_input"`, `skill: "schreiben"`, `points: 9`.
   - Вправи 43, 44, 45: `type: "single_choice"`, `points: 0`, `hidden: true` (або `points: 0`).
   - Загальна сума балів за частину: **рівно 12 балів** (3 + 9 + 0 + 0 + 0).
5. **Опції відповідей:**
   - Вправа 41: Рівно 3 опції — `"a) Angebot"`, `"b) Bestellung/Buchung"`, `"c) Beschwerde"`.
   - Вправа 42: Поле `options` відсутнє або порожнє (це `text_input`).
   - Вправи 43, 44, 45: Рівно одна опція-підтвердження: `"Ich habe verstanden"`.
6. **Аудіо-стимул (`groupMediaStimuli`):**
   - Рівно один аудіозапис: `type: "audio"`, `url: "media/t{N}/Hören und Schreiben.mp3"`, де `{N}` — номер тесту (`original-test-1` → `t1`).
7. **Текстовий стимул (`textStimuli`):**
   - Вправа 42 має рівно один стимул `Text 1` (`Notizenvorlage`).
   - Вправи 41, 43, 44, 45 мають порожні `textStimuli: []`.
8. **Мітки шляху:** `pathLabel: "Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 41"` ... `"Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 45"`.
* **Критерій завершення:** Усі структурні метадані, типи завдань, навички, бали, опції, аудіо та бланки перевірено.

---

### Крок 3. Оформлення інструкцій, запитань та бланка нотаток (Typography, HTML та UI)

1. **Інструкція завдання (`text` вправ 41 та 42):**
   - Канонічний текст інструкції однаковий для Ü41 та Ü42:
     ```html
     <div>Sie hören eine telefonische Mitteilung. Informieren Sie Ihre Kollegin. Notieren Sie die Informationen auf dem Antwortbogen.</div><div>Sie hören die Mitteilung einmal.</div>
     ```
   - **Заборона `text-align: justify;` на інструкції:** Оскільки це короткі інструктивні рядки, вони не повинні мати вирівнювання по ширині, щоб не утворювалися неприродні розриви між словами.
   - Не допускаються сирі символи нового рядка `\n` без обгортки тегами.
   - Відсутність зайвих пробілів перед закриваючим тегом (напр. `einmal. </div>` — дефект).
   - **Übungen 43–45: поле `text` мусить бути порожнім рядком `""`.** Це службові заглушки; скопійована в них інструкція Ü41 — дефект, навіть попри те що вправи не рендеряться (`hidden: true`). Еталон і мігровані тести 1–2 тримають тут `""`. Той самий рядок інструкції в Ü42 дублюється ще й у полі `taskText` — це стан еталона, а не дефект; обидва поля правляться однаково.

2. **Текст запитання (`questionText`):**
   - **Заборона `text-align: justify;` на всіх `questionText` цього модуля** — і в Ü41, і в Ü42: це короткі рядки-заголовки та підказки.
   - **Для Übung 41:**
     Заголовок `Grund für den Anruf` та підказка до вибору варіанта:
     ```html
     <div>Grund für den Anruf</div><div><br></div><div>Wählen Sie die richtige Lösung (a, b oder c). Markieren Sie auf dem Antwortbogen.</div>
     ```
     (без примусового `justify` на коротких рядках).
   - **Для Übung 42:**
     Заголовок діапазону та інструкція щодо заповнення полів:
     ```html
     <div>42–45 Notizen schreiben</div><div>Schreiben Sie Name, Telefonnummer, weitere Informationen und tragen Sie im Feld „zu erledigen“ ein, was zu erledigen ist.</div>
     ```
   - **Для Übungen 43–45:**
     Стандартний текст службової заглушки:
     ```html
     <div>Diese Übung ist leer, um die Nummerierung der Übungen 42 bis 45 einzuhalten. Es gibt keine Punkte dafür.</div>
     ```

3. **Бланк телефонної нотатки (поле «S» settings / `textStimuli[0]` у Übung 42):**
   - 🚫 **РЕДАГУВАТИ НЕ МОЖНА:** Бланк `Notizenvorlage` (текст «Schreiben Sie Ihre Notizen gemäß der Notizenvorlage...») у вікні налаштувань стимулу по кнопці **«S»** редагувати суворо заборонено!
   - Його внутрішнє оформлення (наявність тегів `class="tight"`, символів `\t`, порожніх рядків тощо) не вважається дефектом для редагування і не повинно змінюватися.
   - Аудит перевіряє виключно факт наявності стимулу `Text 1` у вправі 42 та його відсутність у вправах 41, 43, 44, 45. Самі дані всередині поля S settings залишаються як є.

4. **Зразкова відповідь (`expectedAnswerText` у Übung 42):**
   - Містить зразок заповненої телефонної нотатки згідно з аудіозаписом.
   - **Без табуляцій:** Усі символи `\t` замінюються на пробіл або перенос рядка.
   - **Пунктуаційна узгодженість:** Обов'язкова наявність двокрапки після назви поля (`Name:`, `Telefonnummer:`, `Weitere Informationen:`, `Zu erledigen:`).
   - **Вирівнювання:** Канонічний вигляд зразкової відповіді має охайні блоки з `style="text-align: justify;"`.
   - **Фактологічна точність:** Імена, телефони та деталі повинні строго відповідати аудіофайлу.

5. **Єдиний стандарт нумерації (Числа з крапкою, літери з дужечкою):**
   - **Цифри/числа:** якщо використовується цифрове маркування пунктів чи завдань — обов'язково з крапкою (`1.`, `2.`, `41.`, `42.`).
   - **Літери:** будь-які варіанти відповідей, посилання на варіанти у розборі — обов'язково з дужечкою `)` (`a)`, `b)`, `c)`).

* **Критерій завершення:** Усі текстові поля завдань та запитань перевірено на парність тегів, відсутність `justify` на коротких інструкціях, поле S settings залишено недоторканним, дотримано єдиний стандарт нумерації.

---

### Крок 4. Оформлення транскрипції в `groupExplanation` (Special Focus: Transcription QA)

Поле `groupExplanation` є ключовим візуальним та змістовним елементом модуля. Воно відображає стенограму аудіозапису для користувача після завершення тесту.

1. **Наявність та ідентичність копій (правило D3):**
   - Кожна з 5 вправ (41–45) групи обов'язково має заповнене поле `groupExplanation`.
   - Усі 5 копій повинні бути **байт-ідентичними**.
   - Транскрипція повинна відповідати саме файлу цього тесту (`media/t{N}/Hören und Schreiben.mp3`).

2. **Заголовок `Transkription:` (залишається по лівому краю):**
   - Обов'язковий жирний заголовок на початку з **вирівнюванням по лівому краю** (без примусового `justify`):
     ```html
     <div><b>Transkription:</b></div>
     ```
     (або `<p><strong>Transkription:</strong></p>`).

3. **Вирівнювання реплік транскрипції по ширині (Правило T3):**
   - Кожен змістовний абзац самого телефонного повідомлення обов'язково має `style="text-align: justify;"`, щоб правий край був рівним і охайним у Web Preview та мобільному додатку Flutter.
   - Порожні рядки-розділювачі (якщо є) оформлюються як `<div><br></div>` без `style`.
   - **Нарізка на абзаци — не обов'язкова.** Канон еталона (test-1) і решта транскрипцій цього ж тесту ріжуть монолог по реченнях (один `<div>` на речення); test-2 тримає весь текст одним блоком. Обидва варіанти прийнятні — **дефектом є лише відсутній `justify`**, а не кількість блоків. Не «нарізати» транскрипцію, якщо її єдиний блок уже вирівняний.

4. **Заборона `class="tight"` у транскрипції (Правило T4):**
   - У `groupExplanation` категорично заборонено використовувати `class="tight"`, щоб не притискати абзаци один до одного з нульовим відступом.

5. **Цілісність та зв'язність тексту:**
   - Заборонено розривати речення порожніми блоками або розділювачами посеред фраз.
   - Усі слова та числа повинні бути оформлені цілісно (без розриву номерів телефонів чи дат).

6. **Фактологічна узгодженість правопису:**
   - Якщо мовець у повідомленні диктує своє ім'я чи прізвище по літерах (наприклад: `N-O-W-I-T-Z-K-Y`), написання в транскрипції, в `explanation` та в `expectedAnswerText` повинно бути повністю узгодженим.

* **Критерій завершення:** Усі копії транскрипції ідентичні, мають жирний заголовок `Transkription:` по лівому краю, кожен змістовний абзац реплік має `text-align: justify;`, `class="tight"` відсутній, текст реплік цілісний.

---

### Крок 5. Логіка, ключі відповідей та якість пояснень (Explanations QA)

1. **Ключ відповіді для Übung 41:**
   - `correctAnswerIndexes`: масив з одного числа від `0` до `2`.
   - `0 -> a) Angebot`, `1 -> b) Bestellung/Buchung`, `2 -> c) Beschwerde`.
   - Значення у `Richtige Antwort: {літера}) {назва опції}` зобов'язане **ідеально збігатися** з обраною опцією.

2. **Канонічний уніфікований формат `explanation` для Übung 41:**
   ```html
   <p><strong>Richtige Antwort:</strong> {літера}) {назва опції}</p><p style="text-align: justify;"><strong>Erklärung:</strong> {Обґрунтування з цитатою з транскрипції та спростуванням двох інших варіантів з позначенням літер з дужечкою: a), b), c)}</p>
   ```
   - Рівно **два** логічні абзаци:
     - перший: короткий рядок відповіді (без `class="tight"`, без примусового `justify`);
     - другий: довгий абзац пояснення з обов'язковим `style="text-align: justify;"` (без `class="tight"`).
   - **Заборона `class="tight"` (I4):** Клас `tight` заборонений, оскільки він створює 0px нижній відступ і спотворює інтервали картки.
   - **Коректні лапки:** Лапки мають бути парними (німецькі `„...“` або прямі `"...""`), без обірваних закриваючих лапок (напр. `Angebot“ (a)` — дефект).
   - **Змістовна повнота:** Пояснення повинно чітко спиратися на цитату з телефонного повідомлення та пояснювати, чому інші 2 варіанти є хибними (наприклад, чому це не Buchung і не Beschwerde).

3. **Пояснення для вправи 42 (`text_input`):**
   - Поле `explanation` залишається порожнім / undefined. Оцінювальна інформація знаходиться в `expectedAnswerText` та `aiInstructions`.

4. **Пояснення для вправ 43, 44, 45 (Заглушки):**
   - Уніфікований двоабзацний запис без `class="tight"`:
     ```html
     <p><strong>Richtige Antwort:</strong> Ich habe verstanden</p><p style="text-align: justify;"><strong>Transkription:</strong> ...</p>
     ```
     (Легасі-еквівалент: `<div><b>Richtige Antwort:</b> Ich habe verstanden</div><div style="text-align: justify;"><b>Transkription:</b> ...</div>`).
   - **Категорично заборонено `class="tight"`** на першому блоці.

* **Критерій завершення:** Ключі відповіді перевірено, пояснення Ü41 спирається на транскрипт, відсутній `class="tight"`, заглушки Ü43–45 оформлені уніфіковано.

---

### Крок 6. Формування вердикту та звіту

#### Підсумкова зведена таблиця критеріїв (обов'язкова)
Після аналізу **завжди** виводиться таблиця: один рядок на критерій, статус — зелена галочка ✅ або червоний хрестик ❌. Вердикт «Все окей ✅» можливий лише тоді, коли **всі** рядки мають статус ✅.

```markdown
| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура: 5 вправ (41–45), бали 3+9+0+0+0 = 12, типи single_choice / text_input | ✅ |
| 2 | Стимули: 1 аудіофайл на групу, бланк Notizenvorlage у Ü42 (поле S settings не редагується) | ✅ |
| 3 | Оформлення завдань та нумерація: інструкція без justify, expectedAnswerText без \t, єдиний стандарт нумерації (S settings недоторканний) | ❌ |
| 4 | Транскрипція в groupExplanation (заголовок по лівому краю, justify на репліках, без tight) | ❌ |
| 5 | Ключі та логіка: збіг індексу Ü41, відповідність expectedAnswerText запису | ✅ |
| 6 | Пояснення: уніфікований двоабзацний формат Ü41 та Ü43–45, повна відсутність class="tight" | ❌ |
```

#### Варіант А: Все гаразд
Якщо всі критерії виконано без зауважень, вивести вердикт «Все окей ✅» зі зведеною таблицею.

#### Варіант Б: Виявлено дефекти (Формат «UI Action Checklist»)
Якщо є хоча б одна невідповідність, агент обов'язково формує звіт, орієнтований на **ручне виправлення користувачем через вебредактор адмінки**.
Кожен дефект супроводжується візуальним описом впливу на UI та покроковим списком дій мишкою і клавіатурою:

```markdown
### Результат перевірки: Hören und Schreiben - Teil 1

**Вердикт: Виявлено дефекти ❌**

| # | Критерій | Статус |
| :-- | :--- | :---: |
| 1 | Структура (вправи 41–45, 12 балів) | ✅ |
| 2 | Стимули (аудіо Hören und Schreiben.mp3, Notizenvorlage у Ü42) | ✅ |
| 3 | Оформлення завдань та нумерація (інструкції, expectedAnswerText, стандарт нумерації; поле S settings не чіпати) | ❌ |
| 4 | Транскрипція в groupExplanation (заголовок по лівому краю, justify на репліках, без tight) | ❌ |
| 5 | Ключі та логіка (відповідність аудіо) | ✅ |
| 6 | Пояснення (двоабзацний формат, відсутність class="tight") | ❌ |

#### Defect Card 1: {Короткий опис дефекту, напр. Пояснення Ü41 містить class="tight" та зламані лапки}
- **Локація в UI:** {Блок Hören und Schreiben → Teil 1 → Übung 41 → Пояснення (Erklärung)}
- **Критерій:** {Код критерію, напр. I4 / E5}

##### 👁️ Візуальний стан в UI (що бачить користувач):
- **Web Preview:** {Між рядком відповіді та текстом пояснення відсутній вертикальний відступ (0px), рядки притиснуті один до одного; текст містить непарну закриваючу лапку}
- **Мобільний додаток (Flutter):** {Відсутність 8px margin ламає єдиний візуальний ритм картки завдання}
- **Що зміниться після виправлення:** {Картка матиме стандартний 8px відступ між відповіддю та обґрунтуванням, охайні лапки та рівний правий край}

##### 🖱️ Покроковий чеклист виправлення в UI (дії користувача):
1. **Відкрити редактор:** Перейти за адресою `http://localhost:3000/test/{test-id}`.
2. **Знайти елемент:** У лівому навігаційному дереві вибрати блок **Hören und Schreiben** → **Teil 1** → розгорнути **Übung 41**.
3. **Виконати дію в полі:** У полі **Пояснення (Erklärung - опціонально)**:
   - Прибрати зайві порожні розриви або виділити текст і скинути форматування розривів (прибрати притискання `tight`).
   - Виправити непарну лапку перед словом `Angebot` на коректні лапки `„Angebot“`.
   - Переконатися, що перший рядок `Richtige Antwort: a) Angebot` не має примусового вирівнювання по ширині, а другий абзац `Erklärung:` вирівняний по ширині (кнопка «Align Justify»).
4. **Зберегти зміни:** Натиснути кнопку **Save** у верхній панелі редактора.
5. **Перевірити результат:** Повторно запустити аудит скілом.
```

---

## 🏛️ Канонічний макет еталона (`original-test-1`)

Нижче наведено зразок ідеально оформленого модуля `Hören und Schreiben - Teil 1`:

```json
{
  "title": "Hören und Schreiben",
  "text": "Telefonnotiz",
  "order": 3,
  "timeMinutes": 5,
  "teils": [
    {
      "name": "Teil 1",
      "text": "Telefonnotiz",
      "order": 0,
      "timeMinutes": 5,
      "exercises": [
        {
          "continuousIndex": 41,
          "order": 0,
          "group": "group-1",
          "pathLabel": "Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 41",
          "skill": "hören",
          "type": "single_choice",
          "points": 3,
          "text": "<div>Sie hören eine telefonische Mitteilung. Informieren Sie Ihre Kollegin. Notieren Sie die Informationen auf dem Antwortbogen.</div><div>Sie hören die Mitteilung einmal.</div>",
          "questionText": "<div>Grund für den Anruf</div><div><br></div><div>Wählen Sie die richtige Lösung (a, b oder c). Markieren Sie auf dem Antwortbogen.</div>",
          "options": [
            { "id": "opt-41-a", "text": "a) Angebot" },
            { "id": "opt-41-b", "text": "b) Bestellung/Buchung" },
            { "id": "opt-41-c", "text": "c) Beschwerde" }
          ],
          "correctAnswerIndexes": [0],
          "explanation": "<p><strong>Richtige Antwort:</strong> a) Angebot</p><p style=\"text-align: justify;\"><strong>Erklärung:</strong> Antwort a) „Angebot“ ist richtig. Neuer Service wird angeboten: Der Hauptgrund für den Anruf ist die Wiedereröffnung der Tiefgarage. Herr Nowitzki schlägt eine zusätzliche Dienstleistung vor: Parkplätze für 12 EUR pro Nacht („Falls Sie Parkplätze [...] reservieren möchten...“). Warum nicht Buchung (Antwort b))? Der Konferenzraum und die Zimmer wurden bereits in der Vergangenheit gebucht („Sie haben bei uns [...] gebucht“). Herr Nowitzki bestätigt diese Buchung nur und bietet eine Erweiterung an. Warum nicht Beschwerde (Antwort c))? Der Ton ist freundlich und professionell. Es gibt keine Reklamation und kein Problem.</p>",
          "groupMediaStimuli": [
            {
              "id": "audio-hs-1",
              "type": "audio",
              "url": "media/t1/Hören und Schreiben.mp3"
            }
          ],
          "groupExplanation": "<div><b>Transkription:</b></div><div style=\"text-align: justify;\">Guten Tag, Andreas Nowitzki mein Name, vom Altstadthotel.</div><div style=\"text-align: justify;\">Sie haben bei uns für nächste Woche Montag unseren großen Konferenzraum Atlantis gebucht und 20 Zimmer für Ihre Gäste, die übernachten wollen. Das geht alles so in Ordnung.</div><div style=\"text-align: justify;\">Ich wollte nur noch darauf hinweisen, dass wir jetzt wieder eine Tiefgarage im Haus haben, der Umbau ist abgeschlossen. Falls Sie Parkplätze für 12 EUR die Nacht reservieren möchten, können Sie das direkt telefonisch machen.</div><div style=\"text-align: justify;\">Noch mal, mein Name ist Nowitzki, das schreibt man wie folgt: N-O-W-I-T-Z-K-Y.</div><div style=\"text-align: justify;\">Unsere Nummer ist die 030 990 93 11.</div><div style=\"text-align: justify;\">Die Zimmer können am Montag ab 14 Uhr bezogen werden. Ach so, und sagen Sie uns bitte kurz Bescheid, ob alle Gäste Frühstück wünschen.</div><div style=\"text-align: justify;\">Danke sehr.</div>"
        },
        {
          "continuousIndex": 42,
          "order": 1,
          "group": "group-1",
          "pathLabel": "Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 42",
          "skill": "schreiben",
          "type": "text_input",
          "points": 9,
          "text": "<div>Sie hören eine telefonische Mitteilung. Informieren Sie Ihre Kollegin. Notieren Sie die Informationen auf dem Antwortbogen.</div><div>Sie hören die Mitteilung einmal.</div>",
          "questionText": "<div>42–45 Notizen schreiben</div><div>Schreiben Sie Name, Telefonnummer, weitere Informationen und tragen Sie im Feld „zu erledigen“ ein, was zu erledigen ist.</div>",
          "expectedAnswerText": "<div style=\"text-align: justify;\">Name: Andreas Nowitzki</div><div style=\"text-align: justify;\">Telefonnummer: 030 990 93 11</div><div style=\"text-align: justify;\">Weitere Informationen: * Konferenzraum „Atlantis“ und 20 Zimmer für nächsten Montag sind bestätigt.</div><div style=\"text-align: justify;\">* Das Hotel hat wieder eine Tiefgarage.</div><div style=\"text-align: justify;\">* Parkplätze können für 12 EUR pro Nacht telefonisch reserviert werden.</div><div style=\"text-align: justify;\">* Zimmerbezug (Check-in) ist am Montag ab 14 Uhr möglich.</div><div style=\"text-align: justify;\">Zu erledigen: * Rückmeldung geben, ob alle Gäste Frühstück wünschen.</div><div style=\"text-align: justify;\">* Parkplätze reservieren lassen (falls nötig).</div>",
          "textStimuli": [
            {
              "id": "b73a9873-7cff-4cf4-a6bb-10068df9dc31",
              "name": "Text 1",
              "content": "<div style=\"text-align: justify;\">Schreiben Sie Ihre Notizen gemäß <b>der Notizenvorlage in</b> das Textfeld.</div><div style=\"text-align: justify;\" class=\"tight\"><br></div><div style=\"text-align: justify;\"><br></div><div style=\"text-align: justify;\"><b>Notizenvorlage</b></div><div style=\"text-align: justify;\"><br></div><div style=\"text-align: justify;\">Name:\t[Ihr Text] (Übung 42)</div><div style=\"text-align: justify;\">Telefonnummer:\t[Ihr Text] (Übung 43)</div><div style=\"text-align: justify;\">Weitere Informationen: (Übung 44)</div><div style=\"text-align: justify;\">[Ihr Text]</div><div style=\"text-align: justify;\">[Ihr Text]</div><div style=\"text-align: justify;\">[Ihr Text]</div><div style=\"text-align: justify;\">[Ihr Text]</div><div style=\"text-align: justify;\">Zu erledigen: [Ihr Text] (Übung 45)</div>"
            }
          ]
        },
        {
          "continuousIndex": 43,
          "order": 2,
          "group": "group-1",
          "pathLabel": "Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 43",
          "type": "single_choice",
          "points": 0,
          "hidden": true,
          "text": "",
          "questionText": "<div>Diese Übung ist leer, um die Nummerierung der Übungen 42 bis 45 einzuhalten. Es gibt keine Punkte dafür.</div>",
          "options": [
            { "id": "opt-43-1", "text": "Ich habe verstanden" }
          ],
          "correctAnswerIndexes": [0],
          "explanation": "<p><strong>Richtige Antwort:</strong> Ich habe verstanden</p><p style=\"text-align: justify;\"><strong>Transkription:</strong> ...</p>"
        },
        {
          "continuousIndex": 44,
          "order": 3,
          "group": "group-1",
          "pathLabel": "Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 44",
          "type": "single_choice",
          "points": 0,
          "hidden": true,
          "text": "",
          "questionText": "<div>Diese Übung ist leer, um die Nummerierung der Übungen 42 bis 45 einzuhalten. Es gibt keine Punkte dafür.</div>",
          "options": [
            { "id": "opt-44-1", "text": "Ich habe verstanden" }
          ],
          "correctAnswerIndexes": [0],
          "explanation": "<p><strong>Richtige Antwort:</strong> Ich habe verstanden</p><p style=\"text-align: justify;\"><strong>Transkription:</strong> ...</p>"
        },
        {
          "continuousIndex": 45,
          "order": 4,
          "group": "group-1",
          "pathLabel": "Hören und Schreiben - Teil 1 - Gruppe 1 - Übung 45",
          "type": "single_choice",
          "points": 0,
          "hidden": true,
          "text": "",
          "questionText": "<div>Diese Übung ist leer, um die Nummerierung der Übungen 42 bis 45 einzuhalten. Es gibt keine Punkte dafür.</div>",
          "options": [
            { "id": "opt-45-1", "text": "Ich habe verstanden" }
          ],
          "correctAnswerIndexes": [0],
          "explanation": "<p><strong>Richtige Antwort:</strong> Ich habe verstanden</p><p style=\"text-align: justify;\"><strong>Transkription:</strong> ...</p>"
        }
      ]
    }
  ]
}
```

---

## 🚫 Чого НЕ вважати дефектом (Архітектурні винятки)

1. **Відсутність `options` та `correctAnswerIndexes` у Übung 42:** Вправа 42 є відкритою письмовою відповіддю (`text_input`). Вона не має фіксованих опцій і оцінюється за шкалою B2 Beruf через ШІ або викладача.
2. **0 балів та `hidden: true` у вправах 43–45:** Це штатна екзаменаційна архітектура telc B2 Beruf в ExamDE для збереження наскрізної нумерації. Нульові бали та відсутність реального завдання в цих трьох вправах — це стандарт системи.
3. **Порядок властивостей у JSON:** Послідовність ключів усередині об'єктів не має значення.
4. **UUID-ідентифікатори:** Будь-які унікальні валідні UUIDv4 є коректними.
5. **Поле S settings (стимул `textStimuli` у Übung 42 — бланк `Notizenvorlage`) РЕДАГУВАТИ НЕ МОЖНА:** Текст бланка телефонної нотатки, що налаштовується у вікні стимулу по кнопці «S» у панелі інструментів редактора, є недоторканним. Його внутрішнє форматування (зокрема перенесення рядків, теги `tight`, символи `\t` чи специфіка виділення жирним) не вважається дефектом для редагування і не повинно змінюватися. Скіл перевіряє тільки наявність стимулу `Text 1` у Ü42, але забороняє його редагування.
