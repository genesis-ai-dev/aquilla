# Language review ledger

One review of every shipped interface language, started 2026-12-22. This file is
the single list of what is done and what is left. Agents did the work; no native
speaker has signed off any language yet. Ticket: AQU-3025.

Waiting on people, and not replaced by this review: Thai sign-off (AQU-1307), Malay,
Burmese and Indonesian checks (AQU-869), and the partner's Simplified Chinese
vocabulary list (AQU-2692). When the list arrives it wins over the glossary here.

Stages: **R** researched from outside sources · **C** every shipped string read ·
**V** corrections checked blind by a second agent · **S** screenshots read ·
**L** landed in `dev`.

| Language | R | C (chunks) | V | S | L |
|---|---|---|---|---|---|
| es | done | 10 of 10 | done: 1,224 corrected | 4 screens | PR 2495 merged |
| ar | done | 12 of 12 | done: 3,692 corrected | 12 screens | PR 2496 merged |
| my | done | 11 of 11 | done: 2,670 corrected | 6 screens | PR 2497 merged |
| pa | done | 10 of 10 | done: 2,668 corrected | 9 screens | PR 2498 merged |
| am | done | 10 of 10 | done: 3,033 corrected | 6 screens | PR 2499 merged |
| ha | done | 10 of 10 | done: 3,636 corrected | 6 screens | PR 2500 merged |
| ur | done | 10 of 10 | done: 2,933 corrected | 6 screens | PR 2501 merged |
| th | done | 10 of 10 | done: 1,735 corrected | 6 screens | PR 2502 merged |
| bn | done | 10 of 10 | done: 2,482 corrected | 6 screens | PR 2503 merged |
| hi | done | 10 of 10 | done: 2,275 corrected | 6 screens | PR 2504 merged |
| zh-Hans | done | all | done: 2,658 corrected | 9 screens | PR 2509 merged |
| zh-Hant | done | all | done: 1,137 corrected | 4 screens | PR 2510 merged |
| fr | done | all | done: 1,199 (+1,227 no-break spaces) corrected | 9 screens | PR 2511 merged |
| ru | done | all | done: 1,225 corrected | 6 screens | PR 2512 merged |
| pt | done | all | done: 1,175 corrected | 6 screens | PR 2516 merged |
| sw | done | all | done: 2,040 corrected | 6 screens | PR 2517 merged |
| ms | done | all | done: 1,715 corrected | 4 screens | PR 2518 merged |
| id | done | all | done: 878 corrected | 9 screens | PR 2519 merged |

S counts the main screens looked at by eye with every app fix applied, before those fixes landed.
Arabic and Thai also had every signed-out page on a phone. Each
language also had 16 surfaces (6 for Hindi and Burmese) measured for cut-off or overlapping text. That found narrow columns in the projects table
(French, Portuguese, Swahili, Amharic, Hausa, Russian), fixed in PR 2521. Still open and small: long
track names on the timeline are shortened in Russian, Spanish, Portuguese and Swahili.

Control on V: a different model without the standard judged 100 random accepted corrections per
language. New / equal / old better: es 61/29/10, ar 81/13/6, my 79/9/12, pa 91/6/3, am 90/10/0,
ha 83/14/2 (neither in 1), ur 96/4/0, th 70/27/3, bn 90/4/6, hi 90/6/4, zh-Hans 77/22/1,
zh-Hant 85/14/1, fr 73/17/10, ru 78/17/5, pt 55/39/6, sw 75/15/9 (neither in 1), ms 75/21/4,
id 45/34/21. It caught two wrong rules, both removed: "de" after exact millions in Spanish, and
"editan" for "suntingan" in Indonesian. Indonesian is the weakest result and most needs a speaker.

## Pull requests

- 2494 (merged): glossaries, style standards and this ledger; the fill job uses the glossaries.
- Corrected strings: one PR per language, in the table above. All 18 are merged.
- 2529 (merged): small string fixes. Urdu and Arabic arrows, the Free plan name, one Bengali line.
- 2508, 2520 (merged): tests that had old Amharic and French words typed in now read the catalog.
- 2524 (merged): an audio test that failed on slow machines.
- App fixes: next section.

## App defects found (not translation)

"In review" means the PR is open and waits for CI and the QA walk. The PR has the live state.

| Work | State |
|---|---|
| Dates, numbers and sorting follow the app language | PR 2515 merged |
| Mirrored layout in Arabic and Urdu | PR 2513 in review |
| Names and numbers kept in one piece in Arabic and Urdu sentences | PR 2514 in review |
| Fonts, line heights and word limits per script | PR 2521 in review |
| English left in the editor | PR 2525 in review |
| English left in organization, settings and invite screens | PR 2526 in review |
| English left in audio, agent and export screens | PR 2527 in review |
| Language choice before login, and translated error messages | PR 2528 in review |
| Emails, link previews, desktop menus | AQU-3026 |
| Interface language saved on the account | AQU-3027 |
| Autopilot questions and AI suggestions in English | AQU-3028 |
| Bible book names, assignment text, workspace name, exported reports | AQU-3029 |
| Billing word count for languages without spaces (decision) | AQU-3030 |
| Sentences built from fragments, missing plurals | AQU-3031 |

Still English after these PRs: 22 IDML errors, about 117 file-parser errors, the importer's fallback
names, about 60 places that show a raw server message, and the admin console.

New messages from 2525 to 2528 show in English until the fill job translates them, up to 4 hours
after each merge. Nobody has reviewed those translations.

Raised by the language standards. None is decided, and none was checked in the app here.

- question: the English says "validate" and "approve" for the same action on a take (`workspace.targetAudioLane.takeValidated`, `editor.timeline.takeMenuApprove`). Each language copies the split.
- question: which digits should `bn` and `my` show? Both standards type Latin digits and the `{count}` values are Latin, but dates and some other numbers come out in local digits (`bn`: dates and percentages; `my`: dates and plain numbers). Showing Bengali digits everywhere also needs a change to how plural counts are formatted.
- question: should `es` format numbers with `es-419`? The bare tag `es` formats them as Spain does (1234,5).
- question: is Autopilot a brand kept in English or a name to translate? The glossaries for `ar`, `fr`, `ru`, `th`, `zh-Hans` and `zh-Hant` translate it, and no other glossary does. The `ar`, `fr`, `zh-Hans` and `zh-Hant` standards ask whether their form works.

## Needs a native speaker

Nothing here is answered. The list comes from the "Open questions" section of each
`docs/i18n/<locale>.md`, which gives the reasons and sources.

### am
- Buttons: polite `ያስቀምጡ` as now, or singular `አስቀምጥ` as on phones?
- Maintainer: is `አስተዳዳሪ` right, with `የፕሮጀክት ኃላፊ` for project manager?
- Verse: `ጥቅስ` or `ቁጥር`?
- Target: is `ዒላማ` clear above the translation column, or is `ትርጉም` better?
- Better words for cue, take, language lane, run, brief, waive, snapshot, agent memory, confidence, word alignment, back-translation, key term?
- Spelling: `ድምጽ` or `ድምፅ`?

### ar
- Validate: is تحقّق clear for "I checked this and it is good"? Or تأكيد or تدقيق?
- Language lane: مسار اللغة shares its noun with the audio track. Is لغة الترجمة clearer?
- Take: is محاولة natural in a studio?
- Cue: إشارة, سطر or توقيت?
- Waive a check: تنازل, إعفاء or استثناء?
- Community checking: do teams say الفحص المجتمعي or اختبار المجتمع?
- Translation brief: is موجز الترجمة understood without training?
- Autopilot: does الطيار الآلي work for text, or only for aircraft?
- Rendering of a term: is المقابل understood by translators who are not linguists?
- Chapter: أصحاح or إصحاح by default?

### bn
- Digits: do readers expect every number in Bengali digits?
- Language lane: is ভাষার লেন clear, or is অনুবাদের ভাষা better?
- Rendering: রেন্ডারিং or অনূদিত রূপ?
- Translation brief: is ব্রিফ clear?
- Take and cue: are টেক and কিউ used in studios? কিউ also means a queue.
- Transcribe: is প্রতিলিপি clear? In Bible training it means a manuscript copy.
- Health and waive: are স্বাস্থ্য and মওকুফ natural?
- Roles: do রক্ষণাবেক্ষক and দর্শক suggest a caretaker and an audience?
- Community checking: কমিউনিটি চেকিং or ভাষা সম্প্রদায়ের পরীক্ষা?
- Word alignment: is শব্দের মিল clear? translationCore says সমন্বয়সাধন.
- Unvalidated and staged: are যাচাই হয়নি and পর্যালোচনার জন্য রাখা good?
- Changeset: পরিবর্তনসেট or প্রস্তাবিত পরিবর্তন?

### es
- Language lane: is "carril de idioma" clear at first sight?
- Validate: is "validar" heard as a person's judgement, or as an automatic check?
- Cue: is "entrada" clear? It also means a history entry and a fade-in.
- Maintainer: is "mantenedor" acceptable as a role?
- Translation brief: is "encargo de traducción" clear without training?

### fr
- Language lane: is "piste de langue" clear? "Piste" is also an audio track.
- Draft: "brouillon" (everyday, ships) or "ébauche" (Paratext, Scripture Forge)?
- Back-translation: is "rétrotraduction" clear to Paratext users, who read "retraduction"?
- Cue: is "réplique" clear when it holds no dialogue?
- Translation brief: is "brief de traduction" understood in West and Central Africa?
- Autopilot: "Autopilote" or "Pilote automatique"?

### ha
- Cell: is "sel" clear to a village team, or is "sashe" or "aya" better?
- Role: is "muƙami" too official for a reviewer or viewer?
- Target column: is "Fassara" beside "Asali" clear? Is "harshen karɓa" known?
- Captions: "rubutun bidiyo" or "subtitle"?
- Track and take: what do studios say? "Layin sauti" and "ɗauka" are guesses.
- AI credits: is "kiredit" understood, as for phone airtime?
- Language lane: does "hanyar harshe" mean anything without an explanation?
- Chapter: babi or sura?
- Character in a film: do "hali" and "halaye" read as a person's nature?
- Is "warware batun" right for resolving a comment, and "rumbun ajiya" for archive?
- Buttons: "Ku ajiye" or plain "Ajiye"? Is ku or ka more welcome?
- Are the words for brief, back-translation, upstream, concept and knowledge base plain enough?

### hi
- Verse: आयत, पद or वचन?
- Cell: कक्ष (also "room") or सेल?
- Back-translation: is प्रतिअनुवाद understood, or is बैक ट्रांसलेशन better?
- Are भाषा लेन (language lane) and संकेत (cue) understood?
- Translation brief: अनुवाद संक्षेप reads as a summary. Is अनुवाद ब्रीफ़ or another phrase better?
- Validate: is सत्यापित करें right for a person who validates a verse?
- Roles: is there a plainer word than अनुरक्षक for maintainer? Is स्वामी or मालिक better for owner?
- Are रूप (rendering), स्वास्थ्य (health), बोली (speech) and टेक (take) natural?
- Would teams prefer the everyday set (सेव करें, प्रोजेक्ट, शेयर करें) over the formal one?

### id
- Transcribe: "mentranskripsikan" (ours) or "mentranskripsi"?
- Validate: does "Validasi" sound like a machine test? Is "Tandai sudah ditinjau" better?
- Subtitle: "takarir" or "subtitel"?
- Offline: "luring" or "offline"?
- Translation brief: is "arahan penerjemahan" natural?
- Take: is "take" normal in a studio, or "pengambilan"?
- Cue: "isyarat", "baris" or "cue"?
- Language lane: is "jalur bahasa" clear?
- Term base: is "basis istilah" clear beside "glosarium" and "peristilahan"?
- Word alignment: is "penjajaran" clear? translationCore says "penyelarasan".
- Passage: does "perikop" work for any run of verses, and outside the Bible?
- Upstream: "hulu" or "proyek asal"?
- Health and waive: are "kesehatan" and "kesampingkan" natural?

### ms
- Language lane: is "lorong bahasa" clear?
- Take: "ambilan" or "percubaan rakaman"?
- Cue: is "isyarat" clear? It also means a signal.
- Back-translation: do Malaysian Bible teams say "terjemahan balik"?
- Translation brief: does "taklimat terjemahan" read as written, or as a spoken meeting?
- Pending changes: is "perubahan belum disegerakkan" short and clear enough?
- Chapter: do Sabah and Sarawak teams say "bab", "fasal" or "pasal"?

### my
- Validated: does `စိစစ်ပြီး` say that a person vouched for the verse? Or `စစ်ဆေးအတည်ပြုပြီး`?
- Language lane: is `ဘာသာစကားလိုင်း` clear?
- Do Bible teams say `ပြန်လှန်ဘာသာပြန်` (back-translation) and `စကားလုံးတွဲချိတ်မှု` (word alignment)?
- Cell: `ဆဲလ်` or `အကွက်`?
- Health: `ကျန်းမာရေး`, `အခြေအနေ` or `အရည်အသွေး`?
- Track `လမ်းကြောင်း` or `လမ်းကြော`? Take `အကြိမ်`? Cue `ချိန်မှတ်`?
- Digits: `၀-၉` or 0-9 for verse references, counts and time codes?
- Are `အသက်ဝင်သော မှတ်ဉာဏ်` (living memory), `ချန်လှပ်ရန်` (waive) and `အေးဂျင့်` (agent) natural?

### pa
- Language lane: ਭਾਸ਼ਾ ਲੇਨ or ਅਨੁਵਾਦ ਦੀ ਭਾਸ਼ਾ?
- Are ਗੇੜ (one AI run) and ਸੌਂਪੋ (assign work) natural?
- Back-translation: ਉਲਟਾ-ਅਨੁਵਾਦ or ਵਾਪਸ ਅਨੁਵਾਦ? Could ਉਲਟਾ sound like "wrong way round"?
- Word alignment: ਸ਼ਬਦ-ਮਿਲਾਪ or ਸ਼ਬਦ-ਮਿਲਾਨ?
- Are ਅਨੁਵਾਦ ਦਿਸ਼ਾ-ਨਿਰਦੇਸ਼ (brief), ਰੂਪ (rendering), ਅੰਸ਼ (passage) and ਸੈੱਲ (cell) clear?
- Roles: is ਸੰਭਾਲਕ right for maintainer? Reviewer: ਸਮੀਖਿਅਕ or ਪੜਤਾਲਕਰਤਾ?
- Is ਤਿਆਗੋ (discard) too bookish? Is ਪ੍ਰਤੀਲਿਪੀ ਬਣਾਓ natural for "Transcribe"?

### pt
- Language lane: is "faixa de idioma" clear at first sight?
- Translation brief: is "briefing de tradução" right for church teams, or "encargo de tradução"?
- Rendering: is "equivalente" clear?
- Cue: is "entrada" clear?
- Term base: "base terminológica", or "termos-chave" for the whole list?
- Validate: is "validar" heard as a person's judgement, or as an automatic check?

### ru
- Language lane: is "языковая дорожка" clear beside audio tracks, or "перевод на {язык}"?
- Approve: "утвердить" looks like "подтвердить". Should it become "одобрить"? About 97 messages would change.
- Contributor: "соавтор" or "переводчик"?
- Maintainer: is "куратор" right? GitLab says "мейнтейнер".
- Reviewer: is "рецензент" right for a role that validates cells?
- Community checking: "проверка сообществом", "проверка с носителями языка" or "апробация"?
- Upstream project: is "вышестоящий проект" clear to a translator?

### sw
- Verse: are teams happy with "aya" beside "mstari" for a line?
- Validate: does "Thibitisha" say "I checked this and it is good"? Or "Hakiki"?
- Back-translation: "tafsiri ya nyuma" can also mean "earlier translation". What do teams say?
- Credits: is "salio" clear, and what is one unit called?
- Transcribe: is "Nukuu" clear on a button, or does it only mean "quote"?
- Take, track, timeline, cue: toleo, njia, mstari wa muda, kauli, or the English words?
- Are "uoanishaji" (word alignment) and "upatanishaji" (harmonizing) clear and different enough?
- Target: "lengo" also means "goal". Is "Tafsiri" better as the column label?
- Maintainer: does "mtunzaji" (caretaker) sound right between project lead and owner?
- Are "njia ya lugha" (language lane), "achilia" (waive) and "afya" (health) understood?
- Paragraph and passage are both "kifungu". Is that a problem in practice?

### th
- Validate: is รับรอง right for an ordinary contributor, or too official?
- Language lane: is ช่องภาษา clear?
- Bible book: is พระธรรม acceptable to Catholic teams, or should labels say เล่ม or หนังสือ?
- Do Bible translators say คำศัพท์สำคัญ (key term) and บรีฟงานแปล (translation brief)?
- Living Memory: what should it be called? ความทรงจำที่มีชีวิต is a literal copy.
- Are สุขภาพ (health score) and ปิดประเด็น (resolve) understood?

### ur
- Language lane: زبان کی لین or ترجمے کی زبان?
- Rendering: is ترجمہ right? ادائیگی is the everyday word for payment.
- Transcribe: ٹرانسکرپشن بنائیں or نقل نویسی کریں?
- Back-translation: معکوس ترجمہ or بیک ٹرانسلیشن?
- Validate: تصدیق or توثیق for a person confirming a verse?
- Maintainer: نگہدار, منتظم or نگران?
- Are کیو (cue), لفظی جوڑ (word alignment), ترجمے کا بریف (brief), Autopilot کا کام (one run) and ذمہ دار (assigned to) clear?
- Passage: عبارت or حوالہ? Scripture: کتابِ مقدس or بائبل? Is متعلقہ حوالہ right for a cross-reference?
- Target: does ہدف sound like "goal" above the translation column? Is ترجمہ better?

### zh-Hans
- Language lane: is 语言轨 clear, or does it sound like an audio track?
- Autopilot: 自动领航, Autopilot or 自动翻译模式?
- Validate: do reviewers read 验证 as their own judgement? Or 审定 or 确认?
- Take: 录音版本, 录音段 or 第 2 次录音?
- Key terms: 关键术语, 重要词汇 or something else?
- Translation brief: 翻译纲要 or 翻译要求?
- Cue: is 提示行 clear for a line heard in the film?
- Health: is 健康度 understood as a quality signal for text?
- Pending changes: is 待同步的更改 the natural name?

### zh-Hant
- Validate: `驗證` or `審核`?
- Cell: does `儲存格` feel too much like a spreadsheet for a verse?
- Key term: `關鍵術語` or `重要詞彙`?
- Are `語言軌` (language lane), `自動領航` (Autopilot), `動態記憶` (living memory), `提示行` (cue) and `錄音版本` (take) understood without help?
- Translation brief: `翻譯綱要` or `翻譯概要`?
- Community checking: does `社群檢查` sound like social media? Is there a church word?
- Agent: `代理程式` or `AI 代理`?
- Clone a voice: `複製語音` also reads as "copy a voice". Is there a clearer phrase?
