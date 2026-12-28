# Arabic (ar) interface standard

**No native speaker has signed this off.** It rests on published guides and shipped translation files, read in December 2026. Terms are in `scripts/i18n-glossary/ar.json`. Where the two files differ, the glossary wins.

## Variety and register
- Modern Standard Arabic, right to left. No dialect.
- Use everyday words. Write for people who may use Arabic as a second language.
- Address the user as "you", singular. Prefer forms that read for a man or a woman: يمكنك, ملفاتك. For confirmations, avoid متأكد/متأكدة. Write هل تريد حذف…؟
- Put the possessive on the noun: مفتاحك, not المفتاح الخاص بك.
- Rebuild the sentence in Arabic order. Do not follow the English word by word.

## Buttons, menus, sentences
- Buttons, menu commands and tooltips use the verbal noun (masdar): حفظ, حذف, استيراد. No article.
- Titles, tabs and column heads are nouns, often with the article: الإعدادات, التعليقات.
- Instructions inside a sentence use the plain imperative: اختر ملفًا, أدخِل اسمك. Do not write قم بـ.
- Placeholders in fields may use the imperative (اختر مشروعًا…). Pick one form for each kind of field.
- Requests in an error: يُرجى + masdar. Could not: تعذّر + masdar. Failed: فشل + masdar.
- In progress: جارٍ + masdar with the article or an object: جارٍ الحفظ…, جارٍ حفظ الملف…. Done: تم الحفظ. In longer text, vary it: حُفظ الملف.
- A status agrees with its noun: خلية متحقَّق منها, but ملف متحقَّق منه.
- Four acts must stay apart. A person validates a cell: تحقّق. A lead approves a term or change: موافقة. An automatic check runs: فحص. A person confirms a word link: تأكيد.
- An action can be named inside a sentence. Copy its label exactly and put it in «».

## Punctuation, quotes, digits
- Use ، ؛ ؟. No space before them, one after. The Latin , ; ? are errors in Arabic text.
- Follow the English for the final full stop. Labels and buttons have none.
- Quotes are «…» everywhere. The app ships three styles today. This one is already the most common, and MediaWiki and KDE use it in part.
- Use … (one character), with no space before it.
- In a list, put و before every later item. Attach و to its word: والحفظ. Write و or أو, not & or /.
- Digits are 0-9. Microsoft and WordPress both prescribe them, and no shipped string uses ٠-٩. Do not change digits inside imported Bible text. That is content.
- Never type the order of a percentage or date by hand. Use the formatter, with Latin digits forced for every region.
- Bible references keep the colon: متى 19:1.
- Write tanwin before the alef: قريبًا, not قريباً.
- Use vowel marks only to stop a misreading, as in مُراجِع or متحقَّق منه.

## Plurals

Arabic needs all six forms. Translate the whole sentence for each form.

| Form | Numbers | Pattern | File |
|---|---|---|---|
| zero | 0 | لا + noun | لا ملفات |
| one | 1 | singular + واحد, no digit | ملف واحد |
| two | 2 | dual, no digit | ملفان (after a verb or preposition: ملفين) |
| few | 3-10, 103-110 | {count} + plural | {count} ملفات |
| many | 11-99, 111-199 | {count} + singular with ـًا | {count} ملفًا |
| other | 100-102, 200, 1000, decimals | {count} + singular | {count} ملف |

- `{count}` may be left out of one and two. The placeholder test allows it. Never put واحد in "other". It also covers 101.
- Verbs and adjectives change too: 3 خلايا متحقَّق منها, خليتان متحقَّق منهما.
- If a string has no plural forms, write the count after a colon: الملفات: {count}.

## Words kept in Latin script
- Product names: Aquilla, Paratext, Word, Door43, unfoldingWord, YouTube, Whisper. No article on them.
- Formats: USFM, SRT, VTT, CSV, PDF, after an Arabic noun: ملف PDF. Join a prefix with a tatweel: بـ CSV.
- Keys: Ctrl, Shift, Enter. Also API, code samples, addresses, and slash commands.
- Do not write AI in Latin letters. Write الذكاء الاصطناعي. Autopilot is الطيار الآلي in every string.
- Isolate every inserted name, file name and reference, so that the text around it does not reorder.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | "Verse" as عدد, which also means number | {count} أعداد | {count} آيات |
| 2 | Bare ترجمة for subtitles or captions | نص الترجمة | نص الترجمة النصية |
| 3 | Transcribe as نسخ, which means copy | النسخ الصوتي | التفريغ الصوتي |
| 4 | Validate mixed with approve or "documented" | {count} غير موثقة | {count} غير متحقَّق منها |
| 5 | A digit beside the dual or singular | {count} عمودين | عمودين |
| 6 | قم بـ in instructions | قم بتسجيل الدخول | سجّل الدخول |
| 7 | "By" as من قبل | محررة من قبل الإنسان | حرّرها شخص |
| 8 | Two actions sharing one object | لمراجعة والموافقة على التغييرات | لمراجعة التغييرات والموافقة عليها |
| 9 | One English term, two Arabic ones | المؤسسة beside المنظمة | المؤسسة everywhere |
| 10 | Developer word taken literally | صندوق الصادر (Pending changes) | التغييرات المعلّقة |

Also look for: تحميل used for upload or download, جاري for جارٍ, لقطة beside محاولة for a take, مرادف for a rendering, a missing منها after متحقَّق, and الخاص بك.

## Church-tradition sensitivities
- The Bible is الكتاب المقدس. الإنجيل is the Gospel, so it is wrong for the whole Bible.
- A Bible book is سفر. A Gospel or letter has its own name: إنجيل متى, رسالة رومية. Do not put سفر before every name.
- Chapter is أصحاح. The Coptic Orthodox site St-Takla uses it most. إصحاح is just as well known, and فصل has some church use. Do not flag either in a user's own text.
- Use يسوع in samples. Some projects for Muslim readers choose عيسى. Never flag it as an error.
- الله and الرب are both normal for Christians. Do not prefer one.
- Do not borrow Qur'an words: سورة, المصحف, تلاوة, ترتيل. آية is shared and safe.
- Deuterocanonical books are الأسفار القانونية الثانية. الأبوكريفا takes a side.
- AI output is مسودة or اقتراح. Never suggest that it is approved Scripture.

## Open questions for a native speaker
1. Validate: is تحقّق clear for "I checked this and it is good"? Would تأكيد or تدقيق be better?
2. Language lane: مسار اللغة shares its noun with the audio track. Is لغة الترجمة clearer?
3. Take: is محاولة natural in a studio? Apple uses مقطع صوتي, which clashes with clip and segment here.
4. Cue: do subtitlers say إشارة, سطر or توقيت? No published source was found.
5. Waive a check: is تنازل natural, or is إعفاء or استثناء better?
6. Community checking: is الفحص المجتمعي what teams say? Payton's lectures say اختبار المجتمع.
7. Translation brief: is موجز الترجمة understood without training?
8. Autopilot: does الطيار الآلي work for text, or only for aircraft?
9. Rendering of a term: is المقابل understood by translators who are not linguists?
10. Chapter: should the default be أصحاح or إصحاح?

## Sources
Opened again for this standard (the `ar` file in each project):
- Weblate: https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/ar/LC_MESSAGES/django.po
- Poedit: https://raw.githubusercontent.com/vslavik/poedit/master/locales/ar.po
- Virtaal: https://raw.githubusercontent.com/translate/virtaal/master/po/ar.po
- KDE Lokalize: https://raw.githubusercontent.com/KDE/lokalize/master/po/ar/lokalize.po
- VLC: https://raw.githubusercontent.com/videolan/vlc/master/po/ar.po
- WordPress: https://translate.wordpress.org/projects/wp/dev/ar/default/export-translations/?format=po
- Discourse: https://raw.githubusercontent.com/discourse/discourse/main/config/locales/client.ar.yml
- Open WebUI (may be partly machine-made): https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/i18n/locales/ar/translation.json
- AndBible: https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-ar/strings.xml
- Microsoft, Copilot in Word (drafting): https://support.microsoft.com/ar-sa/Accessibility/copilot/use-copilot-in-word-with-a-screen-reader
- Google Docs, version history: https://support.google.com/docs/answer/190843?hl=ar
- Apple, GarageBand takes: https://support.apple.com/ar-sa/101934
- St-Takla Bible search: https://st-takla.org/Bibles/BibleSearch/index.php
Opened by the two researchers, not again here:
- Microsoft style guide: https://download.microsoft.com/download/5/6/d/56d1774f-ac3f-4ad9-80af-a6dfd5df419d/ara-sau-StyleGuide.pdf
- WordPress guidelines: https://ar.wordpress.org/team/handbook/translation-guidelines/
- CLDR data: https://github.com/unicode-org/cldr-json/tree/main/cldr-json
- KAITA glossary: https://units.imamu.edu.sa/colleges/kaiftaa/SiteAssets/Pages/dictionary/Linguistics%20English.pdf
- Payton lectures (look machine-translated): https://biblicalelearning.org/wp-content/uploads/2024/06/Payton-BT_AR_Session01_Arabic.docx
- Vatican, Dei Verbum: https://www.vatican.va/archive/hist_councils/ii_vatican_council/documents/vat-ii_const_19651118_dei-verbum_ar.html
