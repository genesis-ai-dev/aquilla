# Spanish (es) interface standard

**No native speaker has signed this off.** It rests on published style guides, shipped translation files and vendor help pages read on 2026-12-22.
Terms are in `scripts/i18n-glossary/es.json`. This page covers style.

## Variety and register

- Neutral Latin American Spanish. No country slang.
- Singular **tú**, plural **ustedes**. Never vosotros, vos or usted. Google, Microsoft (Mexico) and WordPress Mexico do the same.
- Leave the pronoun out: "Puedes exportar", not "Tú puedes exportar".
- Use Latin American words: computadora, video, archivo, agregar, Aceptar. Not ordenador, vídeo, fichero, Vale.
- Drop "por favor". Drop English exclamation marks in errors.
- Avoid marking the user's gender: "Te damos la bienvenida", "¿Seguro que quieres…?". Otherwise use the generic masculine. No "usuario/a", @ or x.

## Buttons, menus, sentences

| Place | Form | Example |
|---|---|---|
| Button, menu item | Infinitive | Guardar cambios |
| Help, empty state | tú imperative | Elige un archivo |
| In progress | Gerund and … | Guardando… |
| Done | Past with "se", or a participle | Se guardaron los cambios |
| Failure now | No se pudo + infinitive | No se pudo guardar |
| Not possible | No se puede + infinitive | No se puede editar esta celda |
| Section title | Noun | Importación |

- Sentence case everywhere: "Configuración del proyecto", "Líder de proyecto".
- Languages, months and days are lower case.
- One word for settings pages: **Configuración**. One value inside is "un ajuste".
- Quitar: the thing still exists elsewhere. Eliminar: it is destroyed.

## Punctuation, quotes, digits

- Open questions and exclamations with ¿ and ¡. Keep accents on capitals. Write "solo" without one.
- Quotes are “ ”, with ‘ ’ inside. Microsoft and WordPress Mexico choose these. Replace the few « » and straight quotes.
- Use the single character … with no space before it.
- Full sentences end with a period. Labels and buttons do not.
- English dashes often read as copied. A colon, comma, semicolon or new sentence is usually better.
- Pass numbers and dates through the formatter. Do not type separators in a string.
- The bare tag `es` formats numbers as Spain does (1234,5). Latin America is split: Mexico writes 1,234.5 and Argentina 1.234,5.

## Plurals

- `es` has **one**, **many** and **other**. Zero takes the plural: "0 archivos".
- `many` is for exact millions, and the counted noun takes "de": "1,000,000 de celdas". RAE's Ortografía asks for "de" after millones (https://www.rae.es/ortograf%C3%ADa/uso-combinado-de-cifras-y-palabras); no source was found for the case written only in digits.
- Verb, article and adjective must agree too: "Se agregó 1 archivo", "Se agregaron 2 archivos".
- Status words agree with their noun: celda validada, archivo validado, toma aprobada. "Sin validar" fits all.

## Kept as in English

- Aquilla, Autopilot, partner names, and AI model names.
- USFM, IDML, CSV, SRT, VTT, TBX, API, URL, PDF. The Spanish noun goes first: "archivo USFM".
- Token, chat, web, clip, Markdown. Keys: Esc, Enter, Mayús, Supr.
- Translate AI as **IA**.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | tú and usted mixed | Selecciona su archivo | Selecciona tu archivo |
| 2 | Noun for a verb on a button | Borrador | Generar borrador |
| 3 | Imperative on a button | Resuelve | Resolver |
| 4 | Two concepts, one word | Resumen (for the translation brief) | Encargo de traducción |
| 5 | Same concept, two words | Verificaciones / Comprobaciones | Comprobaciones |
| 6 | Wrong agreement | Transcripción desactualizado | Transcripción desactualizada |
| 7 | English passive | La celda fue validada por Ana | Ana validó la celda |
| 8 | "Falló" where the task did not finish | Falló al guardar | No se pudo guardar |
| 9 | Title case | Líder de Proyecto | Líder de proyecto |
| 10 | Verb missing "se" | Autopilot pausó | Autopilot se pausó |

Also look for "verso" (say versículo), "rendir" or "renderizado" for a term's rendering (say equivalente), and "remover" (say quitar).

## Pairs that must stay apart

- **Validar** is a person confirming a cell or take. **Aprobar** is for terms, suggestions and proposed changes. **Comprobación** is automatic. **Revisar** is a person reading.
- **Obsoleto** is a retired concept. **Desactualizado** is content behind its source.
- **Encargo de traducción** is the brief. **Instrucciones** is what the AI is told. Both sit in the same settings list.
- **Fecha límite** is a deadline. **Fecha objetivo** is a plan item's target date.
- **Carril de idioma** is a lane. **Idioma** is the language.

## Church-tradition sensitivities

- God's name divides traditions. Reina-Valera 1960 prints Jehová in Exodus 3:15. Others print Señor, Yahveh or Yahweh.
- Do not put a divine name in sample text. Settings about divine names are the exception. There, show more than one choice or a neutral one.
- Never let a check or prompt "correct" a team's choice of divine name.
- Say "las Escrituras" or "la Biblia". Lower-case "escritura" means writing.
- Say "deuterocanónicos", never "apócrifos". Do not assume 66 books.
- Never suggest that AI approves Scripture. AI drafts; a person validates.

## Open questions for a native speaker

1. Is "carril de idioma" clear at first sight? "Carril" is attested for board lanes, not for languages.
2. Is "validar" heard as a person's judgement? In other tools it often means an automatic check.
3. Is "entrada" clear for a subtitle cue? No source was found. It also means history entry and fade-in.
4. Is "mantenedor" acceptable as a role? GitHub uses it. GitLab says "encargado de mantenimiento".
5. Is "encargo de traducción" clear without training? It is the academic term. It needs a short gloss.
6. Should the app format numbers with `es-419` instead of `es`? This is a product choice.

## Sources opened

Read while deciding this standard:
- https://gitlab.com/gitlab-org/gitlab/-/raw/master/locale/es/gitlab.po (partly machine-like; low weight)
- https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/es/LC_MESSAGES/django.po and https://docs.weblate.org/es/latest/user/checks.html
- https://raw.githubusercontent.com/SubtitleEdit/subtitleedit/HEAD/src/ui/Assets/Languages/Spanish.json
- https://raw.githubusercontent.com/sillsdev/web-xforge/HEAD/src/SIL.XForge.Scripture/ClientApp/src/assets/i18n/non_checking_es.json
- https://raw.githubusercontent.com/sillsdev/transcriber/HEAD/localization/TranscriberAdmin-es.xlf
- https://manual.paratext.org/es/10.BT
- https://learn.microsoft.com/es-es/azure/devops/boards/boards/expedite-work and https://learn.microsoft.com/es-es/azure/devops/repos/tfvc/find-view-changesets
- https://docs.github.com/es/pull-requests/collaborating-with-pull-requests/working-with-forks/syncing-a-fork and https://docs.uipath.com/es/autopilot/other/latest/overview/about-autopilot-chat
- https://support.google.com/drive/answer/2494822?hl=es-419 and https://es.wikipedia.org/wiki/Christiane_Nord
- https://revistas.udea.edu.co/index.php/mutatismutandis/article/download/336726/20809789?inline=1

Read by the two researchers (main ones; full lists in their notes):
- https://download.microsoft.com/download/4/3/1/431d9836-40dc-4f2b-aafc-def5c7b5d0f3/spa-neu-StyleGuide.pdf
- https://es-mx.wordpress.org/team/handbook/traducciones/guia-de-estilos/ and https://multilingual.com/?p=123012
- https://github.com/unicode-org/cldr-json (plurals, numbers, dates, quotes)
- https://android.googlesource.com/platform/packages/apps/Settings/+/refs/heads/main/res/values-es-rUS/strings.xml and https://github.com/mozilla-l10n/firefox-l10n/tree/main/es-MX
- https://raw.githubusercontent.com/paranext/paranext-core/HEAD/assets/localization/es.json
- https://misionessim.org/wp-content/uploads/2024/11/traduccionvamosoct17_0.pdf
