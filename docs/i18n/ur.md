# Urdu (ur) interface standard

**No native speaker has signed this off.** It is built from published software translations, Urdu Bible sites and reference pages. Treat it as a working draft. The term list is in `scripts/i18n-glossary/ur.json`.

## Variety and register

- Modern Standard Urdu, written right to left. Readers are mainly in Pakistan, so prefer words used there.
- Address the user as آپ. Never تم or تو. Use اپنا, not آپ کا, when the owner is the subject of the verb.
- Prefer everyday words. Keep the loans people know: فائل، پاس ورڈ، لنک، فلٹر، ڈاؤن لوڈ. Avoid rare coinages such as مقطر or زیراثقال.
- Leave out "please" (براہ کرم) unless you ask a real favour.

## Buttons, menus, sentences

- Button and menu action: polite command in -یں: محفوظ کریں، حذف کریں. Not کرنا, not کیجیے, not a bare noun.
- Heading, tab, column: noun: تبصرے، ترتیبات، سرگزشت.
- Confirmation: کیا آپ واقعی یہ فائل حذف کرنا چاہتے ہیں؟ The button then repeats the action: حذف کریں.
- In progress: فائلیں اپ لوڈ ہو رہی ہیں… Failure: فائل محفوظ نہیں ہو سکی۔
- No permission: آپ کو یہ کرنے کی اجازت نہیں ہے۔
- Verbs agree with the noun. Feminine: فائل، ریکارڈنگ، آیت، عبارت، تصدیق، ٹیک. Masculine: خانہ، منصوبہ، مسودہ، ترجمہ، ٹریک، تبصرہ.
- Masculine nouns in -ہ change before a postposition: خانے میں، منصوبے کا، ترجمے کے لیے.
- ترمیم کریں and تلاش کریں need میں when a place is named: قاعدے میں ترمیم کریں.
- For a placeholder of unknown gender, use a wording that does not agree: {name} کو ہٹا دیا گیا.

## Punctuation, quotes, digits

- End a full sentence with ۔ and no space before it. Buttons and labels take no end mark.
- Use ، ؛ ؟ and not , ; ?. A Latin ; ships today in `workspace.typeahead.emailModeTooltip`.
- Quotes: the app ships “ ” in stored order (about 140 strings). CLDR gives ” “. Keep the shipped order and do not mix.
- The ellipsis is one character, …
- Digits are 0-9, not ۰-۹. Verse references stay 3:16. Large numbers group as 1,000,000.
- Dates put the day first: 5 مارچ، 2026.
- Use the Urdu letters ی ک ہ ے, never the Arabic ي ك ه. The shipped file is clean; keep it so.
- One spelling each: کے لیے، ہو گیا، پاس ورڈ، اپ لوڈ، نظر انداز، زیر التوا (no zer, no hamza). Keep the zer that joins two words: کتابِ مقدس، سربراہِ منصوبہ.
- Urdu is often set in Nastaliq, which is tall and slopes. Check for clipped text in buttons and inputs (unverified in the app).

## Plurals

- Two forms: `one` for 1 only, `other` for the rest. Zero takes `other`.
- After a number the noun is plural: 1 فائل، 2 فائلیں؛ 1 تبصرہ، 2 تبصرے؛ 1 رکن، 2 ارکان. Microsoft's guide says otherwise, but Telegram, Signal and WordPress all do this.
- Before a postposition the plural changes again: 2 فائلوں میں، 3 خانوں کی تصدیق. Translate the whole sentence.
- The verb agrees too: 1 فائل ملی، 2 فائلیں ملیں.
- Participles agree as well: {count} قطاریں چھوڑی گئیں, not قطاریں چھوڑی.

## Words kept in Latin script

- Product and service names: Aquilla, Codex, Google, Paratext, Whisper, Autopilot, Door43.
- Formats and acronyms: PDF, CSV, SRT, IDML, USFM, URL, ID. Keyboard keys: Ctrl, Shift, Enter.
- The postposition stays separate: Aquilla میں، Google سے.
- AI is written اے آئی. Latin AI also ships in about 14 strings; bring those into line.
- Translate upstream. It ships in Latin letters in about 59 lines.
- A string that starts with Latin, or ends in Latin plus punctuation, can reorder. Look at it on screen.

## Ten mistakes to look for in machine drafts

All wrong examples ship today.

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Plural of "take" is the word for tax | کون سے ٹیکس (which taxes) | کون سی ٹیک |
| 2 | "Rendering" becomes "payment" | کوئی ادائیگی نہیں (no payment) | کوئی ترجمہ نہیں |
| 3 | "Transcribe" becomes "copy" | نقل کریں | ٹرانسکرپشن بنائیں |
| 4 | An AI run becomes a trick or a chess move | پرانی چالیں لوڈ کریں | پرانے کام لوڈ کریں |
| 5 | Validity period used for a deadline | کوئی میعاد نہیں | کوئی آخری تاریخ نہیں |
| 6 | "Archived" becomes "saved" | محفوظ شدہ دکھائیں ({count}) | آرکائیو شدہ دکھائیں ({count}) |
| 7 | "Brief" becomes "summary" | ترجمہ خلاصہ | ترجمے کا بریف |
| 8 | Missing postposition or case ending | قاعدہ ترمیم کریں | قاعدے میں ترمیم کریں |
| 9 | English left in the sentence | Speaker طے ہو گیا | بولنے والا طے ہو گیا |
| 10 | Everyday word with the wrong sense | موٹا (Bold: fat, thick) | بولڈ |

Also check that one English word keeps one Urdu word. Today Sync has three (ہم وقت، ہم آہنگ، مطابقت), and Archive, History, Pause, Dismiss, Undo, Retry, Snapshot and Sign in each have two or more.

## Words that must stay apart

- Validate a cell تصدیق کریں, approve a term منظور کریں. Confirm shares تصدیق with validate, so a dialog button should name its action.
- Reject رد کریں, discard مسترد کریں, cancel منسوخ کریں, dismiss ہٹائیں.
- Pause موقوف کریں, stop روکیں.
- Source text ماخذ, original Hebrew or Greek اصل متن.
- Project منصوبہ, subscription plan پلان, work plan کام کا پلان. منصوبے سے پیچھے now reads as "behind the project".
- Deadline آخری تاریخ, target date ہدف تاریخ, expiry میعاد.
- Copy نقل کریں, transcription ٹرانسکرپشن, transliteration نقل حرفی.
- Cell خانہ, table row قطار. Hide cell ships as قطار چھپائیں in the history panel.

## Church-tradition sensitivities

- Do not put a name of God or Jesus in interface text. خدا and اللہ, یسوع and عیسیٰ, پاک روح and روح القدس each mark a translation or a tradition. The choice belongs to the project.
- Do not "correct" honorifics in Bible text. Biblica uses respectful plurals for Jesus; the Urdu Geo Version uses singular forms.
- Write مسیحی for Christian, not عیسائی, which many Pakistani Christians find demeaning.
- بائبل is neutral. کتابِ مقدس is the title of the main Protestant Bible, and also used by others. کلامِ مقدس is the title of the Catholic one.
- Old and New Testament are پرانا عہد نامہ and نیا عہد نامہ. The app now ships پرانا عہد and نیا عہد ("old covenant", "new covenant").
- Verse is آیت, chapter is باب. Never شعر or سبق.
- نظر ثانی شدہ on a Bible reads as "Revised Version". Do not use it for a validated draft.
- Validation is of the translation, not of Scripture: ترجمے کی تصدیق, never کلام کی تصدیق. Do not write that AI has validated anything.
- Vowel marks and the name sign ؔ carry meaning. Search and checks must keep them.

## Open questions for a native speaker

1. زبان کی لین for language lane: is it understood? Is ترجمے کی زبان better?
2. ترجمہ for a term's rendering. ادائیگی can mean "expression", but it is the everyday word for payment.
3. ٹرانسکرپشن بنائیں for Transcribe, or نقل نویسی کریں as shipped?
4. معکوس ترجمہ for back-translation. No Urdu source was found for any term. Do teams say بیک ٹرانسلیشن?
5. تصدیق or توثیق for a person confirming a verse?
6. نگہدار for maintainer was found in no app. Would منتظم or نگران be clearer?
7. کیو for a timed line, لفظی جوڑ for word alignment, ترجمے کا بریف for translation brief, Autopilot کا کام for one run, ذمہ دار for "assigned to".
8. عبارت or حوالہ for a passage the user picks; کتابِ مقدس or بائبل for Scripture; متعلقہ حوالہ for a cross-reference.
9. Does ہدف sound like "goal" at the top of the translation column? Would ترجمہ be better?

## Sources

Opened for this reconciliation:
- Android https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/master/core/res/res/values-ur/strings.xml , SystemUI (same repository, `packages/SystemUI/res/values-ur`), Settings https://raw.githubusercontent.com/aosp-mirror/platform_packages_apps_settings/master/res/values-ur/strings.xml , AndroidX media https://raw.githubusercontent.com/androidx/media/release/libraries/ui/src/main/res/values-ur/strings.xml
- Signal https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-ur/strings.xml ; Telegram https://translations.telegram.org/ur/android/export ; Joplin https://raw.githubusercontent.com/laurent22/joplin/dev/packages/tools/locales/ur.po
- WordPress https://translate.wordpress.org/projects/wp/dev/ur/default/export-translations/?format=po (and its admin set); GlotPress https://translate.wordpress.org/projects/wp-plugins/glotpress/stable/ur/default/export-translations/?format=po
- MediaWiki https://raw.githubusercontent.com/wikimedia/mediawiki/master/languages/i18n/ur.json , and the `ur.json` files of VisualEditor, Translate and ContentTranslation
- Common Voice https://raw.githubusercontent.com/common-voice/common-voice/main/web/locales/common-voice/ur/pages/dashboard.ftl
- Rekhta Dictionary https://rekhtadictionary.com/meaning-of-testifier , /meaning-of-chaal , /meaning-of-naql-naviis
- Urdu Wikipedia ادائیگی (Payment), ٹیکس (Tax), عہد نامہ قدیم, and searches at https://ur.wikipedia.org
- Urdu Geo Version https://urdugeoversion.com/ur/about.html ; YouTube Help https://support.google.com/youtube/answer/2734796?hl=ur , /15569972?hl=ur

Opened by the two earlier researchers, not re-opened here: Microsoft, Mozilla and Zulip Urdu guides, CLDR, Chrome, Firefox, WooCommerce, Jetpack, jw.org, BibleProject, Wordproject, Biblica and UGV text at ebible.org, Christianity Today on the word عیسائی, and three Pakistani journals. Their URLs are in the research notes. GitLab's Urdu file was opened and holds no Urdu translations.
