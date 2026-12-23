# Hindi (hi) interface standard

**No native speaker has signed this off.** It is built from published software translations, Bible translation material and reference pages. Treat it as a working draft. The term list is in `scripts/i18n-glossary/hi.json`.

## Variety and register

- Modern Standard Hindi in Devanagari. Address the user as आप. Never तुम or तू. The only exception is data that teaches pronouns, such as "you, singular".
- Use अपना, not आपका, when the owner is the subject: अपना काम सहेजें. Use आपका when "you" is not the subject.
- We keep the formal software set that ships now: सहेजें, साझा करें, खाता, परियोजना, आयात करें. Google and Signal use a more English set (सेव करें, शेयर करें, प्रोजेक्ट). Both are correct Hindi. A mix is the error.
- For ideas that are newer than that set, take the loanword people know: ट्रांसक्राइब, सिंक, अपलोड, क्रेडिट, प्लान. Do not invent Sanskrit words.
- Prefer plain connecting words: इसलिए, not अतः. Use यदि or अगर, not both. The app ships 31 and 11; अगर is easier for second-language readers.
- Do not assume a man or a woman. Write क्या आपको यह फ़ाइल हटानी है? instead of a चाहते/चाहती form. For actions, {name} ने टिप्पणी जोड़ी agrees with the object, not the person.

## Buttons, menus, sentences

- Button and menu action: polite command in -एँ or -ें: हटाएँ, जोड़ें, रद्द करें. Not the infinitive (हटाना), not a bare noun (आयात), not -इए.
- Heading, tab, column: noun: सेटिंग, सदस्य, इतिहास.
- In progress: सिंक हो रहा है… or सहेजा जा रहा है… (one-character ellipsis, no space before it). Finished: सिंक हो गया, लिंक कॉपी किया गया. Leave out सफलतापूर्वक.
- Failed: फ़ाइल खोली नहीं जा सकी। Not possible: फ़ाइल खोली नहीं जा सकती।
- Use कृपया rarely. The verb form is already polite.
- Postpositions stand apart after nouns and placeholders: {name} को, PDF में. They join pronouns: आपको, इसे.
- Feminine: परियोजना, फ़ाइल, टिप्पणी, रिकॉर्डिंग, पंक्ति, आयत, आवाज़, ट्रांसक्रिप्ट. Masculine: कक्ष, मसौदा, अनुवाद, ट्रैक, टेक, रूप.
- For a placeholder of unknown gender, attach the verb to a fixed noun: फ़ाइल “{name}” हटाई गई.

## Punctuation, quotes, digits

- End a full sentence with । and no space before it. Buttons and labels take no end mark. The app already does this in about 3,350 strings. Keep it. Keep the Latin full stop in URLs, file names, decimals and code.
- Quotes are “ ” outside and ‘ ’ inside. Straight quotes still ship in many strings; keep them only where code or a file format needs them.
- The app carries over about 640 em dashes from English. A comma or a second sentence usually reads better.
- Abbreviations take ॰, not a full stop: से॰, मि॰. This matters for seconds: "से" is also the word "from".
- Digits are 0-9, never ०-९. Group as 12,34,567. Use the number formatter. No space before %.
- Dates put the day first: 25 सितंबर 2026. Avoid कल for a deadline: it means both yesterday and tomorrow.
- Spelling: chandrabindu in हटाएँ, यहाँ, भाषाएँ. Nukta in फ़ाइल, ऑफ़लाइन, आवाज़. A nukta letter can be stored in two ways, so normalise before any search or check.
- Devanagari has no capital letters. Do not letter-space it. Tall marks need line height, so check for clipping in screenshots.

## Plurals

- Two forms. `one` covers 0 and 1, so keep {count} in the `one` string. `other` covers the rest.
- Feminine nouns change: 1 फ़ाइल, 2 फ़ाइलें; 1 टिप्पणी, 2 टिप्पणियाँ; 1 आयत, 2 आयतें.
- Masculine nouns in -ा change: 1 मसौदा, 2 मसौदे. Others do not: 2 कक्ष, 2 सदस्य, 2 खंड.
- Before a postposition the plural ends in -ओं: 5 फ़ाइलों को, 3 सदस्यों ने. This form is never a label.
- The verb agrees too: 1 फ़ाइल अपलोड हो गई, 5 फ़ाइलें अपलोड हो गईं. Translate the whole sentence for each form.

## Words kept in Latin script

- Product and service names: Aquilla, Codex, Google, Paratext, Whisper, Door43, and Autopilot as it ships now.
- Formats and acronyms: PDF, CSV, SRT, USFM, IDML, URL. Keys: Ctrl, Shift, Enter, Esc.
- Exception: AI is written एआई, as Google does. The app has 252 एआई and a few AI.

## Ten mistakes to look for in machine drafts

All wrong examples ship today unless marked. Quoted sentences are shortened in places.

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | "Transliteration" used for transcription (over 100 strings) | लिप्यंतरण करें | ट्रांसक्राइब करें; the noun is ट्रांसक्रिप्ट |
| 2 | Validate and Check share one word | Validate = जाँचें, Check = जाँचें | Validate = सत्यापित करें, Check = जाँचें |
| 3 | Participle used as a badge or column title | औसत जाँचा | औसत सत्यापित |
| 4 | "Commit" as "devoted" | एजेंट अब ये बदलाव प्रतिबद्ध कर सकता है | एजेंट अब ये बदलाव लागू कर सकता है |
| 5 | Paid plan as a project plan | वर्तमान योजना | वर्तमान प्लान |
| 6 | "Upstream" as "vertical" | ऊर्ध्व परियोजना | स्रोत परियोजना |
| 7 | Speech as a public address | यहाँ कोई भाषण नहीं | यहाँ कोई नहीं बोल रहा |
| 8 | Seconds read as "from" | {seconds} से. बाद में | {seconds} सेकंड बाद |
| 9 | Button with no verb | पूर्ववत; फिर कोशिश | पूर्ववत करें; फिर कोशिश करें |
| 10 | Wrong object: cell called a line, or "wording" called a glossary | पंक्ति छिपाएँ (Hide cell); समान शब्दावली (same wording) | कक्ष छिपाएँ; समान शब्द |

Also check these machine habits, which are not common in the app now: infinitive buttons (हटाना), सफलतापूर्वक, oblique plural labels (सदस्यों), a space before ।, and Play as खेल.

One English word should keep one Hindi word. Today these have two or three: Archive (संग्रहित / संग्रहीत), Restore, Resolve, Discard, Back-translation, Timeline, Mute, Project, Filter, Updated.

## Words that must stay apart

- Validate a cell सत्यापित करें, check जाँचें, approve a term स्वीकृत करें, confirm a dialog or word pair पुष्टि करें.
- Cancel रद्द करें, reject अस्वीकार करें, dismiss खारिज करें, discard छोड़ें.
- Pause ठहराएँ, stop रोकें. One Pause button now says रोकें.
- Restore बहाल करें, revoke वापस लें.
- Not yet approved अभी स्वीकृत नहीं. अस्वीकृत means rejected. Paid plan प्लान, work plan योजना. Source text स्रोत, original Hebrew or Greek मूल.
- Cell कक्ष, line or row पंक्ति, segment खंड. "Section" is also खंड today; use अनुभाग if both appear.

## Church-tradition sensitivities

- Verse: आयत ships and is attested on jw.org and in translationCore. पद and वचन are common on other Bible sites. Some readers link आयत with the Quran. Never छंद, which means poetic metre.
- God: Protestant and Bible Society texts use परमेश्वर. Catholic sites use ईश्वर. The app uses ईश्वर in its own labels and परमेश्वर in one sample verse. Avoid the word where the sentence allows it.
- Jesus is यीशु, येशु or येसु by tradition. Take names from the project's own terms. The divine name: some texts write यहोवा, some churches say प्रभु. Leave it to the project.
- पुराना नियम and नया नियम are the most widely known. Catholics say पुराना विधान and नया विधान.
- Write पवित्रशास्त्र, not bare शास्त्र, which is also the word for Hindu treatises.
- Do not assume 66 books. Catholic Bibles have more.
- स्वामी (owner) is also a Hindu religious title. It is normal in software, but ask a speaker.
- Never write that AI सत्यापित or स्वीकृत something. Only a person does that.

## Open questions for a native speaker

1. आयत, पद or वचन for verse?
2. कक्ष or सेल for a cell? कक्ष also means "room". Microsoft uses both. Google Sheets uses सेल.
3. प्रतिअनुवाद for back-translation: is it understood without help? We found it in no outside source. बैक ट्रांसलेशन is the other option.
4. भाषा लेन for language lane, and संकेत (hint, signal) for a timed cue: are they understood?
5. अनुवाद संक्षेप reads as "translation summary". Is अनुवाद ब्रीफ़ or another phrase better for a translation brief?
6. Is सत्यापित करें right for a person who validates a verse? It is also used for email and identity checks.
7. अनुरक्षक (maintainer) is rare. Is there a plainer role name? Is स्वामी fine for owner, or मालिक?
8. रूप for rendering, स्वास्थ्य for the health score, बोली for speech (it also means dialect), and टेक for a take.
9. Would teams prefer the everyday set (सेव करें, प्रोजेक्ट, शेयर करें) over the formal one?

## Sources

Opened for this reconciliation:
- Android: https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/main/core/res/res/values-hi/strings.xml and SystemUI `values-hi/strings.xml`
- Signal: https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-hi/strings.xml
- WordPress: https://translate.wordpress.org/projects/wp/dev/hi/default/export-translations/?format=po
- LibreOffice: https://raw.githubusercontent.com/LibreOffice/translations/master/source/hi/sc/messages.po (also sw, svx) ; GTK https://gitlab.gnome.org/GNOME/gtk/-/raw/main/po/hi.po
- MediaWiki: https://raw.githubusercontent.com/wikimedia/mediawiki/master/languages/i18n/hi.json ; Translate https://raw.githubusercontent.com/wikimedia/mediawiki-extensions-Translate/master/i18n/core/hi.json
- Nextcloud https://raw.githubusercontent.com/nextcloud/server/master/core/l10n/hi_IN.json ; Odoo Project https://raw.githubusercontent.com/odoo/odoo/18.0/addons/project/i18n/hi.po ; Jitsi https://raw.githubusercontent.com/jitsi/jitsi-meet/master/lang/main-hi.json
- Tenacity https://raw.githubusercontent.com/tenacityteam/tenacity/main/locale/hi.po ; Kdenlive https://raw.githubusercontent.com/KDE/kdenlive/master/po/hi/kdenlive.po (poor quality, used as a warning)
- Open WebUI https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/i18n/locales/hi-IN/translation.json (possibly machine-assisted) ; translationCore https://raw.githubusercontent.com/unfoldingWord/translationCore/develop/src/locale/Hindi-hi_IN.json (uneven)
- Google Help: https://support.google.com/docs/answer/54813?hl=hi , /docs/answer/46973?hl=hi , /docs/answer/65129?hl=hi , /meet/answer/12849897?hl=hi , /pixelphone/answer/9516618?hl=hi (may include AI translation)
- Cell in Excel actions: https://learn.microsoft.com/hi-in/power-automate/desktop-flows/actions-reference/excel (may be machine-translated)
- Transliteration: https://hi.wikipedia.org/wiki/लिप्यन्तरण ; Hindi Wikipedia search found no use of प्रतिअनुवाद or बैक ट्रांसलेशन
- unfoldingWord Hindi manual: https://git.door43.org/translationCore-Create-BCS/hi_ta

Opened by the two earlier researchers, not re-opened here: the Microsoft, Mozilla and Gengo Hindi style guides, the Central Hindi Directorate standard, CLDR, Firefox, Bitwarden, Bloom, AndBible, jw.org, YouVersion, jayesu.com, Hindi Wikipedia articles on the Bible.
