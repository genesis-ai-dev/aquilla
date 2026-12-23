# Amharic (am): interface standard

**No native speaker has signed this off.** It is built from published software translations, Amharic Bible sources and what the app ships today. Terms marked `needs-speaker` in `scripts/i18n-glossary/am.json` are the weakest. Checked on 2026-12-22.

## Variety and register

- Standard written Amharic in Ge'ez script. Formal and plain.
- Speak to the user in the polite form: `ያስገቡ`, `ይፈልጋሉ`, `መለያዎ`.
- Leave out `እርስዎ` when the verb already shows it.
- Never use `አንተ`, `አንቺ` or `-ህ` for the user. `አንተ` is right only when the text is about pronouns.
- `እባክዎ` is for a real request. Do not add it to every instruction.
- The app must not correct pronouns or honorifics inside Scripture text.

## Buttons, menus, sentences

- **Buttons and menu items: the polite imperative, `ይ-…-ኡ` or `ያ-…-ኡ`.** Examples: `ያስቀምጡ`, `ይሰርዙ`, `ያርትዑ`, `ይክፈቱ`.
- The app ships three forms today: polite `ያስቀምጡ`, plural `አስቀምጡ` and singular `አስቀምጥ`. Polite is already the most common for most verbs. Move the other two to it. `አስቀምጡ` speaks to several people, not politely to one.
- Android, Chrome, Firefox and Microsoft mostly use the singular on buttons. Google help pages use the polite form. We follow the declared formal register. This is an open question below.
- `ይቅር` (Cancel) never changes.
- Headings, tabs and history entries: a noun or infinitive (`ቅንብሮች`, `ማስመጣት`).
- Running: `በ` + infinitive + `ላይ…` (`በማስቀመጥ ላይ…`). Do not drop `ላይ`.
- Finished: `ተቀምጧል`. As a label before a noun: `የተቀመጠ`.
- "Could not X": infinitive + `አልተቻለም።` "X failed": infinitive + `አልተሳካም`.
- "Delete X?": `{name} ይሰረዝ?`. This form avoids gender and is common in Chrome and Android.
- "This cannot be undone": `ይህ እርምጃ ሊቀለበስ አይችልም።`
- The verb comes last.
- Do not guess a named person's gender. Use the polite plural: `{name} እያስተካከሉ ነው`.

## Punctuation, quotes, digits

- End a full sentence with `።` (one character, no space before it). Not `፡፡`, not `.`. No `።` on labels.
- Comma `፣`. Semicolon `፤`. Colon after a label `፦`. Question mark `?`.
- Quotes: `«…»`. Ellipsis: `…`, attached to the word.
- Ordinary spaces between words, never `፡`.
- `የ በ ለ ከ ስለ እንደ` join the next word with no space, also before Latin words and placeholders: `የAI`, `ከ{folder}`, `በParatext`.
- Never stack two of them: `ከየእውቀት` is wrong when it means "from the knowledge base".
- Digits 0-9. Thousands `1,234.56`. Percent `50%`.
- Dates and times come from the `am` locale. Do not use Ethiopian month names (`ጥር`, `መስከረም`) for Gregorian dates. Always show `ጥዋት` or `ከሰዓት` with a time.
- One spelling per word: `ጽሑፍ`, `ድምጽ`, `ስሪት`, `ሥራ`, `የሥራ ቦታ`, `ከመስመር ውጭ`, `እይታ`, `እቅድ`, `እውቀት`, `ሕዋስ`, `መጽሐፍ`, `መጻሕፍት`.

## Plurals

- Two forms, `one` and `other`. **0 uses `one`.** Never write a fixed 1 in it; keep `{count}`.
- Use the plural noun in `other`: `{count} ፋይሎች`. The verb must agree: `ተመሳስሏል` / `ተመሳስለዋል`.
- Regular plural: `-ኦች`, or `-ዎች` after a vowel. Fixed plurals: `ሕዋሳት`, `ቃላት`, `መጻሕፍት`, `አባላት`, `ቀናት`.
- Do not double a plural: `ቀናት`, not `ቀናቶች`.

## Words kept in Latin script

- Product names: Aquilla, Autopilot, Paratext, Door43, Word, InDesign, Whisper.
- Formats and codes: USFM, SRT, VTT, CSV, TBX, PDF, `.docx`, API, ID, URL. Key names: Ctrl, Esc.
- `AI`. Google writes `ሰው ሠራሽ አስተውሎት` in long text; it is too long for our buttons.
- Everyday words are written in Ge'ez script or translated: `ፋይል`, `ፕሮጀክት`, `ትራክ`, `ሞዴል`, `ቶከን`.

## Ten mistakes to look for in machine drafts

1. **Reject written as deny or renounce.** Wrong `ይክዱ`, right `ውድቅ ያድርጉ`. `ካደ` can mean to forsake, which is a bad word beside Scripture.
2. **Archive written as register.** Wrong `ያስመዝግቡ`, `የተመዘገበ`, right `በማህደር ያስቀምጡ`, `በማህደር የተቀመጠ`.
3. **Export written as cost.** Wrong `የSRT ወጪ`, right `SRT ወደ ውጭ መላክ`. The same app uses `ወጪ` for money.
4. **Run written as a foot race.** Wrong `የAutopilot ሩጫ`, right `የAutopilot ዙር`.
5. **Confidence written as faith.** Wrong `{percent}% እምነት`, right `እርግጠኝነት፦ {percent}%`.
6. **Adjective or state in place of a command.** The Clear button: wrong `ግልጽ` ("obvious"), right `ያጽዱ`.
7. **Snapshot written as screenshot.** Wrong `ቅጽበታዊ ገጽ`, right `ቅጽበታዊ ቅጂ`.
8. **Record and copy mixed up.** Record: wrong `ይቅዱ`, right `ይቅረጹ`. Recordings: wrong `ቅጂዎች`, right `ቀረጻዎች`.
9. **Three button forms side by side.** Wrong `አስቀምጡ` next to `አርትዕ`, right `ያስቀምጡ` next to `ያርትዑ`.
10. **Particle cut off or doubled.** Wrong `የ AI የተገላቢጦሽ ትርጉም`, `ከየስራ ቦታ`, right `የAI የተገላቢጦሽ ትርጉም`, `ከሥራ ቦታ`.

## Term choices that need care

- **Maintainer.** The app ships `ጠባቂ`, a guardian or guard. Chrome uses it for a child's guardian. The standard is `አስተዳዳሪ`, as in YouTube's Manager role. The app already uses that word for two other people, so change them together: platform admin is always `የመድረክ አስተዳዳሪ`, and project manager becomes `የፕሮጀክት ኃላፊ`.
- **Cancel and delete.** `ይቅር` and `ይሰርዙ`. Never `ሰርዝ` for Cancel.
- **Validate, approve, review, check.** `ያረጋግጡ`, `ያጽድቁ`, `ይገምግሙ`, `ይፈትሹ`. Keep them apart. Confirm shares `ያረጋግጡ`, so name the object.
- **Rendering.** `አተረጓጎም`. `አቀራረብ` means a presentation or an approach.
- **Term base and dictionary.** `የቃላት መፍቻ` and `መዝገበ ቃላት`. The shipped `የቃላት መዝገብ` is the same two words as "dictionary" in another order.
- **Subtitle, caption, footnote.** `የግርጌ ጽሑፍ`, `መግለጫ ጽሑፍ`, `የግርጌ ማስታወሻ`. We found `ንዑስ ጽሑፍ` in none of the products checked.
- **Passage and reading.** `ምንባብ` is a passage. `ንባብ` is reading, as in `ለንባብ ብቻ`.
- **Verse and quotation.** `ጥቅስ` carries both. Say `የተጠቀሰ ንግግር` for quoted speech.
- **Row and cell.** `ረድፍ` and `ሕዋስ`. Some history entries say `ረድፍ` for a cell.
- **Memory.** `ማህደረ ትውስታ` is device memory on Android. It is doubtful for what the agent remembers.

## Church-tradition sensitivities

- Translation is `ትርጉም`. `ትርጓሜ` is Orthodox commentary. Never use it for a draft or for AI output.
- `እግዚአብሔር` is the shared name for God. `ይሖዋ` marks Jehovah's Witnesses use. Do not use it in samples.
- New Testament: `አዲስ ኪዳን` is the general form, `ሐዲስ ኪዳን` the Orthodox one. Let a project's own label win.
- The Orthodox canon has 81 books, most Protestants have 66. Never call 66 books "the whole Bible", and never call books "extra" or "apocryphal".
- `ያጽድቁ` shares a root with righteousness. Give it an object, such as `ለውጦቹን ያጽድቁ`.
- "Validated" must not sound like church approval. Say who validated it.

## Open questions for a native speaker

1. Buttons: polite (`ያስቀምጡ`) as here, or singular (`አስቀምጥ`) as on phones?
2. Is `አስተዳዳሪ` right for Maintainer, with `የፕሮጀክት ኃላፊ` for project manager?
3. Verse: `ጥቅስ` (jw.org, shipped) or `ቁጥር` (YouVersion labels)?
4. Target: is `ዒላማ` clear above the translation column, or is `ትርጉም` better?
5. Better words for: cue, take, language lane, run, brief, waive, snapshot, agent memory, confidence, word alignment, back-translation, key term?
6. Spelling: `ድምጽ` (shipped, used here) or `ድምፅ` (more common in Android, Firefox and Telegram)?

## Sources

Opened for this standard on 2026-12-22:

- Android: https://raw.githubusercontent.com/aosp-mirror/platform_packages_apps_settings/master/res/values-am/strings.xml , https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/master/core/res/res/values-am/strings.xml , https://raw.githubusercontent.com/androidx/media/release/libraries/ui/src/main/res/values-am/strings.xml
- Chrome: https://raw.githubusercontent.com/chromium/chromium/main/chrome/app/resources/generated_resources_am.xtb
- Firefox: https://raw.githubusercontent.com/mozilla-l10n/android-l10n/main/mozilla-mobile/fenix/app/src/main/res/values-am/strings.xml
- WordPress (some strings look machine-made): https://translate.wordpress.org/projects/wp/dev/am/default/
- Telegram: https://translations.telegram.org/am/android/settings/
- YouTube help: https://support.google.com/youtube/answer/2734796?hl=am , https://support.google.com/youtube/answer/15569972?hl=am , https://support.google.com/youtube/answer/9481328?hl=am
- Gemini help: https://support.google.com/gemini/answer/16596215?hl=am
- jw.org, features of an Amharic Bible: https://www.jw.org/am/ላይብረሪ/መጽሐፍ-ቅዱስ/nwt/ተጨማሪ-መረጃ-ሀ/የአዲስ-ዓለም-ትርጉም-ገጽታዎች/
- YouVersion: https://www.bible.com/am/bible/1260/MAT.5.NASV
- Wiktionary, `ካደ`, `ጠባቂ`, `ሩጫ`, `ገለበጠ`, `መዝገበ ቃላት`: https://en.wiktionary.org/wiki/ካደ

Opened by the two researchers before this:

- Ethiopian ICT glossary: https://am.wiktionary.org/wiki/Comp_Glossary_A
- Microsoft Amharic Style Guide (2011): https://download.microsoft.com/download/6/2/A/62A993F1-D3B2-4F28-B3E7-22965EB91426/amh-eth-StyleGuide.pdf
- CLDR: https://raw.githubusercontent.com/unicode-org/cldr/main/common/main/am.xml . W3C: https://www.w3.org/TR/elreq/
- Mahibere Kidusan: https://eotcmk.org/a/17157-2/ . Asale 2014 on the Orthodox Bible: https://translation.bible/wp-content/uploads/2024/07/asale-2014-a-millennium-translation-based-on-the-ge-ez-and-lxx-a-new-bible-translation-in-the-ethiopian-church-and-its.pdf
