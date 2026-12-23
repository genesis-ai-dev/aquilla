# Bengali (bn) interface standard

**No native speaker has signed this off.** It rests on published guides and shipped translation files, read in December 2026. Terms are in `scripts/i18n-glossary/bn.json`. Where the two files differ, the glossary wins.

## Variety and register
- Bangladeshi standard colloquial Bengali (চলিত). Never the old literary style (সাধু), such as করিয়াছে.
- Everyday words, short sentences. If the native word sounds odd, use the English word in Bengali letters: ফাইল, লিংক, সিঙ্ক.
- Address the user as **আপনি**. Never তুমি, except when the text is about that pronoun (language profile, who's who).
- Leave আপনার out where the owner is obvious.
- Speak of other people as তিনি, তাঁর, with করেছেন. Never সে.
- পানি, not জল, in the interface's own words. Never "correct" জল inside a project's text.
- Spellings: গুলো, ইমেইল, লিংক, কোনো, অ্যাকাউন্ট, ঘণ্টা, তৈরি. Foreign words take স্ট, never ষ্ট. The app already follows this.
- The main fault today is two words for one thing. When both are correct, use the one in the glossary.

## Buttons, menus, sentences
- Buttons and menu commands: polite imperative. সংরক্ষণ করুন, মুছুন, বেছে নিন.
- When space is tight, drop করুন: ডাউনলোড, আপলোড. Do not abbreviate.
- Titles, tabs and column heads: nouns. সেটিংস, সদস্য, ইতিহাস.
- In progress: লোড হচ্ছে…, সংরক্ষণ করা হচ্ছে….
- Done: কপি করা হয়েছে. Not yet: এখনো … হয়নি.
- Failure: … করা যায়নি. Not found: … পাওয়া যায়নি. Do not make the app the subject with পারে না.
- Confirm questions use the future: ফাইলটি মুছবেন? Not "মুছুন?".
- "Please": leave it out. করুন is already polite.
- Four acts stay apart. A person validates a cell: যাচাই. Software or a person looks for problems: পরীক্ষা. A lead approves a term or change: অনুমোদন. A person confirms a word link: নিশ্চিত.
- Bengali has no capital letters. Put a button name inside a sentence in quotes: “সংরক্ষণ করুন” ক্লিক করুন.

## Punctuation, quotes, digits
- Sentences end with danda `।` (U+0964), no space before it. Never `.`, `|` or the lookalike `৷` (U+09F7).
- No danda on buttons, labels, headings or placeholders.
- Colon is `:`. Never the letter visarga `ঃ`.
- Quotes are “ ” with ‘ ’ inside. The file still has many straight quotes.
- Use … (one character), with no space before it.
- A suffix after Latin text, digits or a placeholder takes a hyphen: Aquilla-তে, {name}-এর. A suffix on a Bengali word joins it: ফাইলের.
- Digits: the app is mixed. Plural counts are forced to Latin digits (5). Dates and percentages come out in Bengali digits (৫). For now keep Latin digits in typed text, so they match the counts. See question 1.
- Always Latin digits: timecodes, versions, file names, keys, codes.
- Dates are day first: ২২ ডিসেম্বর, ২০২৬. Use the formatter. Percent has no space.

## Plurals
- Two forms, `one` and `other`. **Zero also uses `one`**, so never write একটি there. Use {count}.
- After a number the noun stays singular and the number takes a classifier: {count}টি ফাইল, {count} জন সদস্য.
- Time units take no classifier: {count} মিনিট.
- Never both: "5টি ফাইলগুলো" is wrong.
- Without a number: গুলো for things, রা or দের for people. Avoid bookish -সমূহ. A bare noun is fine as a heading: মন্তব্য.

## Words kept in Latin script
- Product names: Aquilla, Paratext, Word, Door43, YouTube, Whisper, Autopilot.
- Formats and technical names: USFM, SRT, CSV, PDF, API, URL.
- Key names: Ctrl, Shift, Enter.
- AI is written এআই in running text, not AI.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Checks and validating share a word | যাচাই (Checks) | পরীক্ষা |
| 2 | Passage written as paragraph | পরের অনুচ্ছেদ (Next passage) | পরের প্যাসেজ |
| 3 | "Staged" taken from the theatre | খসড়া মঞ্চস্থ | খসড়া পর্যালোচনার জন্য রাখা হয়েছে |
| 4 | Editor as a person | সম্পাদকের সেটিংস (Editor settings) | এডিটরের সেটিংস |
| 5 | Brief as the adjective "short" | দৃশ্যের সংক্ষিপ্ত | দৃশ্যের ব্রিফ |
| 6 | Accepted as "respected" | {count}টি মান্য | {count}টি গৃহীত |
| 7 | A made-up negative | অযাচাই সেল | যাচাই না করা সেল |
| 8 | Pending as "unresolved" | অমীমাংসিত আমন্ত্রণ | অপেক্ষমাণ আমন্ত্রণ |
| 9 | Cell and row swapped | সারি লুকান (Hide cell) | সেল লুকান |
| 10 | The app as subject of a failure | সংরক্ষণ করতে পারে না | সংরক্ষণ করা যায়নি |

Also look for: পরিকল্পনা for a billing plan (প্ল্যান), বক্তৃতা for speech in a story (it means a lecture; use কথা), সংঘর্ষ for an edit conflict (দ্বন্দ্ব), কর্মক্ষেত্র for workspace (ওয়ার্কস্পেস), সারিবদ্ধকরণ for word alignment (শব্দের মিল), অননুদিত (spell it অননূদিত), বণ্টন beside বরাদ্দ, ব্যাক-ট্রান্সলেশন beside বিপরীত অনুবাদ, ইমপোর্ট beside আমদানি, ছবি for film, লগ আউট beside সাইন আউট, a half-English line such as "Clear উদ্ধৃতি", বরখাস্ত for dismiss, উত্তরণ for passage, ছন্দ for versification (say অধ্যায় ও পদ নম্বরের পদ্ধতি).

## Church-tradition sensitivities
- The word for God marks a community: ঈশ্বর for most churches, আল্লাহ in Bibles for Muslim readers. Do not use either in sample text. The voice preview sample quotes John 1:1 with ঈশ্বর; a neutral sentence is safer.
- Naming ঈশ্বর as a language profile topic ("names of God") is hard to avoid. It needs a speaker's advice.
- Jesus is যীশু, যিশু or ঈসা, by edition. Never flag a team's choice.
- Bible is বাইবেল. Editions for Muslim readers say কিতাবুল মোকাদ্দস. Use বই, পাঠ্য or প্রকল্প when the sentence does not need "Bible".
- Verse is পদ. Editions for Muslim readers say আয়াত.
- Fixed names: পুরাতন নিয়ম and নতুন নিয়ম. Not পুরোনো নিয়ম.
- Book names follow the project's Bible. Psalms alone has three: গীতসংহিতা, সামসঙ্গীত-মালা, জবুর.
- Use respectful verb forms for God and Jesus.
- Avoid বৈধ and অবৈধ for validation. They can sound like a ruling on the text. Unverified.
- Do not call one Bible version "standard" or "better".

## Open questions for a native speaker
1. Digits: should every number be in Bengali digits? Unicode locale data says yes. Plural counts are Latin today, for a technical reason, so this also needs a developer.
2. Language lane: is ভাষার লেন clear, or does লেন only mean a road? Is অনুবাদের ভাষা better?
3. Rendering: does রেন্ডারিং make sense to a translator? Is অনূদিত রূপ better?
4. Translation brief: is ব্রিফ clear? No published term was found.
5. Take, cue: are টেক and কিউ used in studios? কিউ also means a queue.
6. Transcribe: is প্রতিলিপি clear? In Bible training it means a manuscript copy. YouTube uses the loanword.
7. Health and waive: are স্বাস্থ্য and মওকুফ natural for a quality signal and a skipped check?
8. Roles: do রক্ষণাবেক্ষক and দর্শক work, or do they suggest a caretaker and an audience?
9. Community checking: কমিউনিটি চেকিং or ভাষা সম্প্রদায়ের পরীক্ষা?
10. Word alignment: is শব্দের মিল clear? The Indian translationCore says সমন্বয়সাধন, which this app uses for harmonizing.
11. Unvalidated: is যাচাই হয়নি a good badge? And পর্যালোচনার জন্য রাখা for "staged"?
12. Changeset: is পরিবর্তনসেট understood, or is প্রস্তাবিত পরিবর্তন better?

## Sources
Opened again for this standard:
- translationCore (India): https://raw.githubusercontent.com/unfoldingWord/translationCore/develop/src/locale/Bengali,%20India-bn_IN.json
- translationAcademy, two editions: https://git.door43.org/translationCore-Create-BCS/bn_ta and https://git.door43.org/STR/bn_ta
- AndBible (many strings machine-made): https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-bn/strings.xml
- MediaWiki, core: https://raw.githubusercontent.com/wikimedia/mediawiki/master/languages/i18n/bn.json
- MediaWiki Translate: https://raw.githubusercontent.com/wikimedia/mediawiki-extensions-Translate/master/i18n/core/bn.json (also ContentTranslation, FlaggedRevs, ProofreadPage and VisualEditor)
- WordPress: https://translate.wordpress.org/projects/wp/dev/bn/default/export-translations/?format=po
- Signal: https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-bn/strings.xml
- Lingua Libre: https://raw.githubusercontent.com/lingua-libre/RecordWizard/master/i18n/bn.json
- VLC: https://raw.githubusercontent.com/videolan/vlc/master/po/bn.po and NewPipe bn-BD: https://raw.githubusercontent.com/TeamNewPipe/NewPipe/dev/app/src/main/res/values-bn-rBD/strings.xml
- Cal.com (looks machine-made): https://raw.githubusercontent.com/calcom/cal.com/main/packages/i18n/locales/bn/common.json
- OpenAI bn-BD: https://openai.com/bn-BD/business/plugins/company-knowledge/
- YouTube Help: https://support.google.com/youtube/answer/2734796?hl=bn
- Prothom Alo, for প্যাসেজ: https://www.prothomalo.com/education/ইংরেজি-71
- LanGeek, for মঞ্চস্থ: https://dictionary.langeek.co/en-BN/word/175792
- Spelling rules from a teacher: https://www.teachers.gov.bd/blog/details/845266 and locale data: https://raw.githubusercontent.com/unicode-org/cldr/main/common/main/bn.xml

Opened by the two researchers, not again here: Mozilla bn-BD guide https://mozilla-l10n.github.io/styleguides/bn-BD, Banglapedia https://bn.banglapedia.org/index.php/বাইবেল, BibleProject India https://bibleproject.com/downloads/ben-in
