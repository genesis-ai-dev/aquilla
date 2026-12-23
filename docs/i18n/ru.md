# Russian (ru) interface standard

**No native speaker has signed this off.** It rests on published style guides, shipped translation files and vendor help pages read on 2026-12-22.
Terms are in `scripts/i18n-glossary/ru.json`. This page covers style.

## Variety and register

- Standard Russian. Plain words, no trade slang, no church style.
- Address the user as **вы**, lower case. Never ты. Only quoted examples of ты/вы in Bible text differ.
- Drop "пожалуйста" and "успешно". Drop English exclamation marks in errors.
- Do not blame the user. Say what did not work and what to do next.
- Avoid past-tense verbs that show gender. "Создатель проекта: {name}" is better than "Создал проект". If there is no room, use "Записал(а) {name}".
- Always write **ё**: ещё, всё, утверждён. Many readers use Russian as a second language.

## Buttons, menus, sentences

| Place | Form | Example |
|---|---|---|
| Button, menu action | Perfective infinitive | Сохранить, Скачать |
| Menu or section title | Noun | Экспорт, Настройки |
| Dialog title | Noun, or a short question | Добавление участника |
| Help, empty state | вы imperative | Выберите файл |
| In progress | Verbal noun and … | Сохранение… |
| Done | Short participle | Сохранено; Файл удалён |
| Failure | Не удалось + infinitive | Не удалось сохранить |
| History entry | Noun | Удаление дорожки |

- Fixed nouns on buttons: Отмена, Готово, Назад, Далее. Keep one form inside one menu.
- Sentence case everywhere. Languages, months and days are lower case.

## Punctuation, quotes, digits

- Quotes are « », with „ “ inside. Never English curly quotes.
- Button names in a sentence: Нажмите «Сохранить».
- Em dash with spaces, never a hyphen. Single character …, no space before it.
- Full sentences in body text end with a full stop. Labels, titles and toasts do not.
- Decimal comma, space for thousands: 12 345,6. Pass numbers and dates through the formatter.
- CLDR puts a no-break space before the percent sign: 42 %. The app mixes "42%" and "42 %". Pick one form.

## Plurals

- Forms: **one** (1, 21, 31), **few** (2–4, 22–24), **many** (0, 5–20, 11–14), **other** (fractions).
- "one" also covers 21, so always show the number.
- `other` is the genitive singular: 1,5 файла.
- Verbs and adjectives agree too: "Подтверждена 1 запись", "Подтверждены 2 записи", "Подтверждено 5 записей".
- After "из" use the genitive: 3 из 10 файлов.
- A name in a placeholder cannot change its ending. Put a noun first: "в проекте {name}", "Файл {name} удалён".

## Kept in Latin script

- Aquilla and "Aquilla AI", partner names, plan names, AI model names.
- USFM, IDML, CSV, SRT, VTT, TBX, API, URL, PDF. The Russian noun goes first or takes a hyphen: файл USFM, API-ключ.
- Keys: Ctrl, Shift, Enter, Esc. "Пробел" is fine for Space.
- AI is **ИИ**: модель ИИ, ИИ-агент.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Gloss read as glossary | Исправить глоссарий | Исправить подстрочник |
| 2 | One role name for two things | Участник + управление участниками | Соавтор + управление участниками |
| 3 | Download as upload | Загрузить (for Download) | Скачать |
| 4 | One concept, several words | Бриф / Задание / Описание (for the brief) | Переводческое задание |
| 5 | Validated mixed with checked or approved | Только проверенные ячейки | Только подтверждённые ячейки |
| 6 | Dismiss, discard, waive all as reject | Отклонить (for Discard) | Отменить изменения |
| 7 | Resolve as solve | Решить обсуждение | Отметить как решённое |
| 8 | Noun sense of a verb, or a bare verb | Создать (for Draft) | Создать черновик |
| 9 | Phonetic word for speech to text | Транскрипция | Расшифровка |
| 10 | Wrong agreement or case | Расшифровка устарел | Расшифровка устарела |

Also look for "Перезаписать" for re-record (it means overwrite), "фрагмент" for a Bible passage, and "строка" for a cell. Look for "учётная запись" beside "аккаунт", and Latin letters inside Russian words.
Example 10 is made up to show the type of error. The others come from the text that shipped on 2026-12-22.

## Pairs that must stay apart

- **Подтвердить** is a person signing off a cell or recording (English "validate"). **Утвердить** is for terms and AI changes, and for a take where the English says "approve". **Проверка** is a check or a review.
- **Языковая дорожка** is a language lane. **Дорожка** alone is an audio track. Never shorten the first.
- **Соавтор** is a role. **Участник** is anybody in the project.
- **Отмена** closes a dialog. **Отменить** undoes a step.
- **Срок** is a deadline. **Целевая дата** belongs to a plan item.
- **Тариф** is what you pay for. **План** is the work plan.

## Church-tradition sensitivities

- Users may be Orthodox, Protestant, Catholic, or work with Muslim or Buddhist readers. Prefer neutral words.
- Capitals, no quotes: Библия, Писание, Ветхий Завет, Новый Завет, Бог, Господь.
- Do not use Иегова or Яхве in sample text. Both signal a tradition. Settings about divine names are the exception.
- Never let a check "correct" a team's divine name, or its capitals in Он, Его or ГОСПОДЬ.
- Orthodox usage is "неканонические книги". Avoid "апокрифы". Do not assume 66 books.
- Psalm numbers in most Russian Bibles follow the Greek count. Many are one lower than in English. Check every example reference.
- Use "стих", never "куплет". Write references as Мф. 5:3.
- Never suggest that AI approves Scripture. AI drafts; a person validates.

## Open questions for a native speaker

1. Is "языковая дорожка" clear beside audio tracks? Is "перевод на {язык}" better?
2. "Утвердить" and "подтвердить" look alike. Should approve become "одобрить"? Other apps use it more, but about 97 messages would change.
3. Is "соавтор" right for the Contributor role, or is "переводчик" clearer?
4. Is "куратор" right for Maintainer? No other app was found that uses it. GitLab says "мейнтейнер".
5. Is "рецензент" right for a role that validates cells? In Bible translation it can mean an outside reader.
6. "Проверка сообществом" or "проверка с носителями языка"? IBT teams say "апробация".
7. Is "вышестоящий проект" clear to a translator? It is a technical word.

## Sources opened

Read while deciding this standard:
- https://gitlab.com/gitlab-org/gitlab/-/raw/master/locale/ru/gitlab.po
- https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/ru/LC_MESSAGES/django.po and https://docs.weblate.org/ru/latest/user/checks.html
- https://raw.githubusercontent.com/SubtitleEdit/subtitleedit/main/src/ui/Assets/Languages/Russian.json
- https://raw.githubusercontent.com/audacity/audacity/HEAD/share/locale/audacity_ru.ts and https://raw.githubusercontent.com/KDE/kdenlive/master/po/ru/kdenlive.po
- https://raw.githubusercontent.com/sillsdev/transcriber/HEAD/localization/TranscriberAdmin-ru.xlf (mixed quality)
- https://azbyka.ru/otechnik/Andrej_Desnickij/sovremennyj-biblejskij-perevod-teorija-i-metodologija/2 (and /3) and https://ibt.org.ru/translation
- https://sendpulse.com/ru/knowledge-base/account-settings/ai-credits and https://support.wix.com/ru/article/about-ai-credits
- https://www.atlassian.com/ru/work-management/project-management/project-planning/swimlane-diagram and https://filmora.wondershare.com.ru/guide/use-the-timeline.html
- https://learn.microsoft.com/ru-ru/power-bi/collaborate-share/service-roles-new-workspaces (partly machine-translated) and https://support.google.com/drive/answer/2494822?hl=ru

Read by the two researchers (main ones; full lists in their notes):
- https://aka.ms/russian-styleguide, https://guides.kontur.ru/principles/text/ and https://fedoraproject.org/wiki/Translation_Guidelines/ru
- https://orfo.ruslang.ru/docs/biblio/pravila_2006.pdf and https://github.com/unicode-org/cldr/blob/main/common/main/ru.xml
- https://translate.wordpress.org/locale/ru/default/glossary/ and https://git.door43.org/ru_gl/ru_ta
