# Indonesian (id) interface standard

**No native speaker has signed this off.** It rests on published guides and shipped translation files, read in December 2026. Terms are in `scripts/i18n-glossary/id.json`. Where the two files differ, the glossary wins.

## Variety and register
- Bahasa Indonesia, not Malay. The `ms` file is a different language. Do not copy from it.
- Write plain, polite, everyday Indonesian. Many users speak it as a second language.
- Address the user as **Anda**, always with a capital A. Never "kamu".
- Leave "Anda" out where the sentence works without it. Do not write "milik Anda" for every "your".
- The app speaks as "kami". Never "kita", which includes the reader.
- When two words are both correct, use the one in the glossary. The main fault today is mixing, not wrong words.

## Buttons, menus, sentences
- Buttons and menu commands use the bare verb: Simpan, Hapus, Unggah. Not "Menyimpan".
- Add `-kan` where the verb needs it: Arsipkan, Terbitkan, Sinkronkan, Transkripsikan.
- Titles, tabs and column heads are nouns: Pengaturan, Riwayat, Anggota.
- In progress: `meN-` with an ellipsis: Menyimpan…, Mengunggah….
- State badges: Tersimpan, Diarsipkan, Tervalidasi. Not yet done: Belum + the state.
- Inside a sentence use the full verb: "untuk menyimpan perubahan".
- Failure: "Tidak dapat menyimpan" or "Gagal menyimpan". General error: "Terjadi kesalahan."
- Empty list the user will fill: "Belum ada …". Otherwise: "Tidak ada …".
- "Please": leave it out of routine steps. Use "Silakan" to invite a next step.
- Four acts must stay apart. A person validates a cell: validasi. A lead approves a term or change: setujui. A check looks for problems: periksa. A person confirms a word link: konfirmasi.
- Sentence case everywhere: "Ketua proyek", not "Ketua Proyek". Languages, months, religions and Alkitab keep capitals.

## Punctuation, quotes, digits
- Follow the English for the final full stop. Labels and buttons have none.
- Quotes are “ ” with ‘ ’ inside. The file mixes them with straight quotes today.
- Use … (one character), with no space before it. No space before a colon.
- Write "dan", not &, in sentences.
- Numbers: 1.234,5. Percent: 75%. Long date: 22 Desember 2026. Clock time: 14.30. Use the formatter; do not type these by hand.
- Compact numbers: rb (thousand), jt (million), M (billion). "15M" copied from English is wrong by a thousand times.
- Keep colons in film timecodes and in Bible references: Kejadian 1:1.

## Plurals
- One form only (`other`). "1 file" and "5 file" are both right.
- Never double a noun after a number or after "semua": "3 ayat", "semua file".
- Without a number, the bare noun is already general: Komentar, Proyek.
- Use "beberapa" or "semua" only when the amount matters.

## Words kept in Latin script
- Indonesian is written in Latin letters, so this covers words kept in English.
- Product names: Aquilla, Paratext, Word, Door43, YouTube, Whisper, Autopilot.
- Formats and technical names: USFM, SRT, CSV, PDF, API, token. The type word comes first: "file PDF".
- Key names: Ctrl, Shift, Enter.
- Everyday loanwords: file, email, edit, editor, film, audio, AI. Browser is "peramban". No italics and no quotes around them.
- "Take" stays in English for now. See the open questions.
- A prefix on capitals or a foreign word takes a hyphen: di-*reset*. Better: use another verb.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Two words for one thing | Pilih berkas beside Pilih file | Pilih file |
| 2 | Brief as "summary", or as an adjective | Ringkasan terjemahan; tempel ringkas | Arahan penerjemahan |
| 3 | Viewer as a member of an audience | Penonton | Pelihat |
| 4 | Scripture in lower case, or for one book | Kitab suci (Scripture book) | Kitab Suci; for one book, Kitab |
| 5 | Cell, line and segment swapped | Sembunyikan baris (Hide cell) | Sembunyikan sel |
| 6 | Noun on a verb button | Transkripsi (button) | Transkripsikan |
| 7 | A subscription word used for a batch | Buat draf paket berikutnya | Buat draf batch berikutnya |
| 8 | Draft forced into a verb | sel akan didraf | draf untuk sel ini akan dibuat |
| 9 | Alignment and harmonizing mixed | Keyakinan penyelarasan (alignment confidence) | Keyakinan penjajaran |
| 10 | Undo and Cancel sharing a word | Batalkan (Undo) | Urungkan |

Also look for: "rujuk silang" (use "referensi silang"), "sandi" alone, "sunting" beside "edit", "peramban" beside "browser", "galat" beside "kesalahan", "kemajuan" beside "progres", "subtitel" beside "takarir", "trg" for target, "disini", "di hapus", "silahkan", "mengkonfirmasi", and Malay words such as "fail", "muat turun" and "tetapan". Keep "peramban" for browser, because it is already the most common form here (33 strings to 9).

## Church-tradition sensitivities
- The Bible is Alkitab for Protestants and also in Catholic editions. Catholics often say Kitab Suci. Both take capitals.
- Allah, Tuhan and TUHAN are different words. TUHAN stands for the divine name. Never change their case. Never "correct" a team's choice.
- Use Yesus in samples. Some projects for Muslim readers choose Isa. Never flag it as an error.
- Pronouns for God take a capital in Christian text: Dia, -Nya. Leave them alone.
- Deuterocanonical books are Deuterokanonika. "Apokrifa" takes a side.
- People approve a translation, not God's word. Write "menyetujui terjemahan".
- Avoid "mengesahkan" for validate. It can sound like an official church act.
- AI output is "draf" or "saran". Never suggest that it is approved Scripture.

## Open questions for a native speaker
1. Validate: does "Validasi" say "I checked this and it is good", or does it sound like a machine test? Would "Tandai sudah ditinjau" be better?
2. Subtitle: is "takarir" understood by village teams, or is "subtitel" clearer? The dictionary has the first. YouTube uses the second.
3. Offline: is "luring" clear, or is "offline" better? Google uses "offline". The dictionary and many open-source apps use "luring".
4. Translation brief: is "arahan penerjemahan" natural? No published Indonesian term was found.
5. Take: is "take" normal in a recording studio? Apple writes "pengambilan".
6. Cue: do subtitlers say "isyarat", "baris" or "cue"? The dictionary gives only the theatre sense.
7. Language lane: is "jalur bahasa" clear, or does it need an explanation?
8. Term base: is "basis istilah" clear beside "glosarium" and "peristilahan"?
9. Word alignment: is "penjajaran" clear? translationCore says "penyelarasan", which this app uses for harmonizing.
10. Passage: does "perikop" work for any run of verses that the app picks, and for text outside the Bible?
11. Upstream: is "hulu" clear for the project a source comes from? Weblate uses it. "Proyek asal" may be plainer.
12. Health and waive: are "kesehatan" and "kesampingkan" natural for a quality signal and a skipped check?

## Sources
Opened again for this standard:
- KBBI, the official dictionary (validasi, takarir, lini masa, isyarat, perikop, arahan, rujuk, padanan, luring and others): https://kbbi.kemendikdasmen.go.id/entri/takarir
- Weblate: https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/id/LC_MESSAGES/django.po
- Poedit: https://raw.githubusercontent.com/vslavik/poedit/master/locales/id.po
- AndBible: https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-in/strings.xml
- Quick Bible: https://raw.githubusercontent.com/yukuku/androidbible/develop/Alkitab/src/main/res/values-in/strings.xml
- translationCore: https://raw.githubusercontent.com/unfoldingWord/translationCore/master/src/locale/Indonesian-id_ID.json
- SABDA: https://alkitab.sabda.org/
- LibreOffice Calc: https://raw.githubusercontent.com/LibreOffice/translations/master/source/id/sc/messages.po
- Kdenlive: https://invent.kde.org/multimedia/kdenlive/-/raw/master/po/id/kdenlive.po
- Aegisub: https://raw.githubusercontent.com/TypesettingTools/Aegisub/master/po/id.po
- Open WebUI: https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/i18n/locales/id-ID/translation.json
- Google Drive roles: https://support.google.com/drive/answer/2494822?hl=id
- YouTube subtitles: https://support.google.com/youtube/answer/2734796?hl=id
- Apple GarageBand takes: https://support.apple.com/id-id/guide/garageband/gbndb8bb3b72/mac
- Telkom University, word alignment: https://socjs.telkomuniversity.ac.id/ojs/index.php/indojc/article/view/331
- LAI, Ot Danum team: https://alkitab.or.id/artikel/1689-ot-danum-old-testament-translation-affirming-faith-and-preserving-culture
Opened by the two researchers, not again here:
- Microsoft style guide: https://download.microsoft.com/download/c/2/8/c2804555-f6ed-4db9-9e3b-ddf754159bd3/ind-idn-StyleGuide.pdf
- EYD V spelling rules: https://ejaan.kemendikdasmen.go.id/eyd/ and CLDR data: https://github.com/unicode-org/cldr-json
- LAI on Allah and TUHAN: https://alkitab.or.id/artikel/1943-setting-the-record-straight-about-lai-translations
- BahtraKu translationAcademy: https://git.door43.org/bahtraku/id_ta
