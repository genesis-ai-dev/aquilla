# Malay (ms) interface standard

**No native speaker has signed this off.** It rests on published style guides, shipped translation files, the DBP dictionary portal and vendor help pages read on 2026-12-22.
Terms are in `scripts/i18n-glossary/ms.json`. This page covers style.

## Variety and register

- Standard Malay of Malaysia (Bahasa Melayu). Not Indonesian.
- Address the user as **anda**, lower case in mid-sentence. A capital mid-sentence "Anda" is the Indonesian habit.
- "We" is **kami**, not "kita".
- Friendly and plain. Use "tidak", not "tak". No slang.
- "Please" is **sila**. Most app strings leave it out: "Cuba lagi".
- New is **baharu**. "Baru" means "just now", except in the fixed name Perjanjian Baru.

## Buttons, menus, sentences

| Place | Form | Example |
|---|---|---|
| Button, menu item | Bare verb, no meN- | Simpan, Padam, Segerakkan |
| Sentence | Full verb | Anda boleh mengeksport fail ini |
| In progress | meN- verb and … | Menyimpan… |
| Done | di- verb | Disimpan |
| Could not | Tidak dapat + verb | Tidak dapat menyimpan |
| Question | Verb and object, or "Adakah anda pasti mahu…?" | Padam fail ini? |
| Section title | Noun | Terjemahan, Tetapan |

- Sentence case, as in the English: "Tetapan projek", "Buat asal".
- The noun comes before its modifier. Move placeholders to suit: "Tetapan {name}".
- "Sahkan" is taken by Validate. On a dialog button use the real verb, or "Teruskan".

## Punctuation, quotes, digits

- Same marks and spacing as English. No space before : ? ! or …
- No comma before "dan": "merah, biru dan putih".
- Quotes are “ ”, with ‘ ’ inside. Use the single character …, not three dots.
- The hyphen carries meaning: "ke-20", "kanak-kanak".
- Digits as in English: 1,234.5. This is the opposite of Indonesian.
- Dates are 22 Disember 2026. Time uses PG and PTG. Pass both through the formatter.

## Plurals

- `ms` has one form, **other**. Do not write separate singular text.
- Number and bare noun: "3 fail", "1 ahli". Never "3 fail-fail".
- A plural label is the bare noun too: Files is "Fail".
- Leave out "a" and "the". Do not add "sebuah" or "satu".

## Kept as in English

- Aquilla, Autopilot, partner names, AI model names.
- USFM, IDML, CSV, SRT, VTT, TBX, API, URL, PDF. The Malay noun goes first: "fail USFM".
- AI stays "AI". Token, video, audio and format are Malay words too.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Indonesian words | Pengaturan tim | Tetapan pasukan |
| 2 | Indonesian sync and import | Sinkronisasi, Impor | Penyegerakan, Import |
| 3 | Capital Anda in mid-sentence | Pilih fail Anda | Pilih fail anda |
| 4 | Undo and Redo swapped | Undo: Buat semula | Undo: Buat asal |
| 5 | Agent left in English or Indonesian | Mod agent, agen | Mod ejen, ejen |
| 6 | Noun on a verb button | Transkrip | Transkripsikan |
| 7 | Another concept's name | Health: Sokongan carian | Health: Kesihatan |
| 8 | Brief read as "short" | Tempel singkat yang ada | Tampal taklimat sedia ada |
| 9 | Same thing, two words | Sembunyikan baris / sel | Sembunyikan sel |
| 10 | Doubled plural | Potong ambilan-ambilan | Potong ambilan |

Other Indonesian forms seen in the shipped file: tautan, berkas, riwayat, opsional, usul, tinjau, setujui, keamanan, identitas, bagian, baru (for baharu).
Also wrong: "Impost" for Import, and "Peti Keluar" for Pending changes. Some odd-looking pairs are right: in the voice list, Clear is "Jelas" and Forward is "Berani".

## Pairs that must stay apart

- **Sahkan** is a person validating a cell or take. **Luluskan** is for terms, suggestions and proposed changes. **Semak** is a person reading.
- Automatic checks are also "semakan". Write **semakan automatik** where both appear.
- **Penyemak** is the Reviewer. **Pengulas** is the Commenter.
- **Lorong bahasa** is a language lane. **Laluan** is a folder path. **Bahasa** is the language.
- **Terjemahan** is the translated text. **Padanan** is the word chosen for a key term.
- **Suara** is a voice. **Audio** is audio. **Penutur** is the person speaking.
- **Lapuk** is out of date with its source. **Usang** is a retired concept.
- **Alih keluar** takes something off a list. **Padam** destroys it. **Buang** discards unsaved work.
- **Tarikh akhir** is a deadline. **Tarikh sasaran** is a plan item's target date.

## Church-tradition sensitivities

- Do not put a word for God in interface text or samples. "Allah" is normal in Malay Bibles but legally contested. "Tuhan" is not a neutral swap.
- Never let a check or prompt change one of these into the other. The team decides.
- Selangor law restricts more words for non-Muslims. Press reports name Nabi and Injil. Interface text does not need them.
- The Bible is **Alkitab**. "Injil" is the Gospel. Jehovah's Witnesses say "Bible".
- Versions differ on names, such as Isa Al Masih and Yesus Kristus. Do not show one as the correct choice.
- Capitals and "-Nya" for God are normal. Checks must not flag them.
- AI drafts. A person validates. Never suggest that AI approves Scripture.

## Open questions for a native speaker

1. Is "lorong bahasa" clear? DBP and two product sites use "lorong" for lanes. No source uses it for a language.
2. Is "ambilan" understood for a take, or is "percubaan rakaman" better?
3. Is "isyarat" clear for a subtitle cue? It is the broadcast term, but it also means a signal.
4. Is "terjemahan balik" what Malaysian Bible teams say for back-translation?
5. Does "taklimat terjemahan" read as a written brief, or as a spoken meeting?
6. Is "perubahan belum disegerakkan" short and clear enough for Pending changes?
7. Do Sabah and Sarawak teams say "bab", or "fasal" or "pasal"?

## Sources opened

Read while deciding this standard:
- https://prpm.dbp.gov.my/Cari1?keyword=lane (also cue, snapshot, pending, waive, narrator, dubbing, upstream, obsolete, batch, checking, taklimat, padanan, pengulas, tertunda)
- https://www.larksuite.com/ms_my/blog/swimlane-diagrams and https://resources.rework.com/ms/libraries/process-management/swimlane-diagram (may be machine-translated; low weight)
- https://support.google.com/docs/answer/65129?hl=ms and https://support.google.com/docs/answer/6033474?hl=ms (the second says AI may have translated it)
- https://raw.githubusercontent.com/vslavik/poedit/master/locales/ms.po
- https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-ms/strings.xml
- https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-ms/strings.xml
- https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/i18n/locales/ms-MY/translation.json (looks machine-assisted; support only)
- https://raw.githubusercontent.com/godotengine/godot-editor-l10n/main/editor/ms.po and https://raw.githubusercontent.com/videolan/vlc/master/po/ms.po
- https://translate.wordpress.org/projects/wp/dev/admin/ms/default/export-translations/?format=po

Read by the two researchers (main ones; full lists in their notes):
- https://download.microsoft.com/download/97c8474f-dd92-459b-9349-07993da9166a/may-mys-StyleGuide.pdf and https://raw.githubusercontent.com/unicode-org/cldr/main/common/main/ms.xml
- https://www.alkitabversiborneo.org/resources/articles/16
- https://www.thevibes.com/index.php/articles/news/92670/govt-drops-appeal-against-allowing-christians-to-use-allah-for-education
