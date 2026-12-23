# Hausa (ha) interface standard

**No native speaker has signed this off.** It rests on published Hausa products, two university texts and published Bibles, read in December 2026. Terms are in `scripts/i18n-glossary/ha.json`. Where the two files differ, the glossary wins. Entries marked `needs-speaker` there are our best choice, not a proven one.

There is no settled Hausa software vocabulary. Real products use three to six words for one English term. So being consistent matters more than copying one product.

## Variety and register
- Standard written Hausa, Kano type, in Latin letters (Boko). Not Ajami. Text runs left to right.
- Hooked letters are required: ɓ ɗ ƙ. Write `'y` as in Nigeria, not ƴ.
- Address the user as **ku** (plural, polite, no gender). Never ka or ki.
- Everything must agree: kun, kuna, kuke, za ku, muku, asusunku, na'urarku.
- Many products use ka, and Mozilla's guide asks for it. We keep ku because it avoids gender and is also attested. The real fault is mixing.
- Best way around the problem: An…, Ana…, Za a…, Ba za a iya… These have no "you".
- Short sentences and everyday words. Many users read Hausa as a second language.

## Buttons, menus, sentences
- Buttons: `Ku` + verb. Ku ajiye, Ku goge, Ku soke.
- Published products mostly use the bare verb (Ajiye). We keep `Ku` because the app already does. Do not mix the two.
- History entries and steps use the bare verb, as now: Goge ɗauka, Ƙara jere.
- Tabs, titles and column heads are nouns: Saituna, Tarihi, Mambobi.
- Verbs with `da` keep it: Ku shigo da fayil, Ku fitar da CSV, Ku maido da aiki.
- In progress: Ana ajiyewa… Done: An ajiye. Not yet: Ba a ajiye ba tukuna.
- Failure: An kasa ajiyewa. General error: Wani abu ya lalace.
- Empty list: Babu … tukuna.
- Four acts must stay apart. A person validates a cell: tabbatar da. A lead approves a term or change: amince da. A person reviews: yi bita. The machine checks: duba.
- Sentence case: "Shugaban aiki", not "Shugaban Aiki". Languages, days, months, Nassi and Littafi Mai Tsarki take a capital.

## Grammar to watch
- Feminine: fassara, murya, siga, kalma, ƙungiya, tawaga, aya, sanarwa, na'ura. Use sabuwar, ta, wannan … ta.
- Masculine: fayil, aiki, littafi, babi, sharhi, asusu, sel, rikodi, daftari, mahaɗi, muƙami. Use sabon, na.
- The negative has two halves: Ba za a iya adana fayil **ba**.
- Write apart: ba a, za a, za ku, ba za, ba shi.

## Punctuation, quotes, digits
- Follow the English for the final full stop. Labels and buttons have none.
- Quotes are “ ” with ‘ ’ inside. The file mixes them with straight quotes today.
- Use … (one character). No space before it, or before : ? !
- The glottal mark is the plain `'` in na'ura and ƙa'ida. Use only that one. Never a curly opening quote.
- Reduplicated words take a hyphen: gyare-gyare, canje-canje.
- Western digits. 1,234.5 and 75%. Day before month: 22 Disamba 2026. Use the formatter.
- Bible references: Yohanna 3:16. One published Bible prints a full stop (3.16). Keep the colon the app parses.

## Plurals
- Two forms: `one` (exactly 1) and `other`.
- The number follows the noun: fayil 1, fayiloli 5. Not "5 fayiloli".
- Use the plural noun in `other`, as CLDR does (mintuna 5). Sel, sauti and rikodi do not change.
- The verb agrees: fayil 1 ya gaza, fayiloli 5 sun gaza.

## Words kept in English form
- Product names: Aquilla, Paratext, Word, Door43, YouTube, Whisper, Autopilot.
- Formats and technical names: USFM, SRT, CSV, PDF, API, URL. The type word comes first: fayil ɗin PDF.
- "AI" stays AI. "Basirar wucin gadi" exists, but wucin gadi also means temporary.
- Loans written the Hausa way: fayil, folda, imel, intanet, bidiyo, burauza, fim, rikodi, edita, sel.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Cell as "grain, pill, drug" | Ku goge ƙwaya | Ku goge sel |
| 2 | Draft as "public square" | Ku yi dandalin littattafai | Ku yi daftarin littattafai |
| 3 | Track as "song" | Ku ƙara waƙa | Ku ƙara layin sauti |
| 4 | Role as "dance" | Rawa | Muƙami |
| 5 | Archive with the word other apps use for Save | An adana | Yana rumbun ajiya |
| 6 | Footnote as "facts about the land" | Bayanin ƙasa | Hasiya |
| 7 | Brief as "summary" | Taƙaitaccen fassara | Jagorar fassara |
| 8 | Upload and Load with one word | Ku loda fayil (upload) | Ku ɗora fayil |
| 9 | Ka and ku mixed | Dole ne ka shiga | Dole ne ku shiga |
| 10 | Hook lost or wrong plural | Ka'idoji; Membobi | Ƙa'idodi; Mambobi |

Also look for: "manufa" for target (it means purpose), "ra'ayi" for concept (opinion), "ƙididdiga" for credits (statistics), "rubutun allo" for captions (screenwriting), "jadawali" for the timeline (schedule), "musanya" for replace (exchange), "buga" for publish (print), "hanya" for a web link (road), "sama" for upstream (up, sky), "fassarar baya" (previous translation), and an English "Speaker" left in a sentence.

## Church-tradition sensitivities
- Hausa Christians say **Allah** and **Ubangiji**. This is normal. Do not change it. Never use Ubangiji for an account owner.
- Christian texts say Yesu. Isa is the Muslim form (unverified). "Christ" is Kiristi in one Bible and Almasihu in another. Never flag a team's choice.
- Aya, sura and nassi are shared with Islam. That is expected.
- Do not call the New Testament Linjila in the interface.
- Bible book names differ: Yohanna or Yahaya, Mattiyu or Matiyu. Use one published list. The Biblica open Bible has full, correct spelling.
- The 1980 Bible was a joint Protestant and Catholic work, with and without the Apocrypha. Do not call those books extra or false.
- Never use "wahayi" (revelation) for AI output. AI output is daftari or shawara.
- People confirm a translation, not God's word: "tabbatar da fassara", not "tabbatar da Nassi".

## Open questions for a native speaker
1. Cell: is "sel" clear to a village team, or is "sashe" or "aya" better?
2. Role: is "muƙami" too official for a reviewer or a viewer?
3. Target column: is "Fassara" beside "Asali" clear? Do translators know "harshen karɓa"?
4. Captions: is "rubutun bidiyo" natural, or do people say "subtitle"?
5. Track and take: what do Hausa studios say? "Layin sauti" and "ɗauka" are guesses.
6. AI credits: is "kiredit" understood here, as for phone airtime?
7. Language lane: does "hanyar harshe" mean anything without an explanation?
8. Chapter: does your church print babi or sura?
9. Character in a film: the app says "hali" and "halaye". Does that read as a person's nature, not as a role in the story?
10. Resolve a comment: is "warware batun" right? Is "rumbun ajiya" right for archive?
11. Buttons: is "Ku ajiye" better than plain "Ajiye"? Is ku or ka more welcome?
12. Brief, back-translation, upstream, concept and knowledge base: are the glossary words plain enough?

## Sources
Opened for this standard:
- Bloom: https://raw.githubusercontent.com/BloomBooks/BloomDesktop/master/DistFiles/localization/ha/Bloom.xlf
- Content Translation: https://raw.githubusercontent.com/wikimedia/mediawiki-extensions-ContentTranslation/master/i18n/ha.json and MediaWiki: https://raw.githubusercontent.com/wikimedia/mediawiki/master/languages/i18n/ha.json
- Kolibri: https://raw.githubusercontent.com/learningequality/kolibri/develop/kolibri/locale/ha/LC_MESSAGES/kolibri.core.default_frontend-messages.json
- CommCare: https://raw.githubusercontent.com/dimagi/commcare-android/master/app/res/values-ha/strings.xml
- Wikipedia Android: https://raw.githubusercontent.com/wikimedia/apps-android-wikipedia/main/app/src/main/res/values-ha/strings.xml
- Firefox OS: https://hg.mozilla.org/releases/gaia-l10n/v2_0/ha/raw-file/tip/apps/settings/settings.properties
- Microsoft terms, second hand: https://www.multitran.com/m.exe?l1=1&l2=101&s=cell (change the last word)
- NOUN course, Hausa and Media: https://nou.edu.ng/coursewarecontent/HAUSA%20AND%20MEDIA.pdf
- Algaita 15(1), Bayero University: https://buk.edu.ng/sites/default/files/oer/Journals/algaita/vol15no.1.pdf
- jw.org Hausa Bible reader (chapter and footnote labels only): https://www.jw.org/ha/laburare/littafi-mai-tsarki/nwt/littattafai/yohanna/3/
- Hausa Wikipedia search, for how common a word sense is (much of it is machine-translated): https://ha.wikipedia.org/
- Wiktionary (daftari, ra'ayi, waƙa, rumbu): https://en.wiktionary.org/wiki/waƙa

Opened by the two researchers, not read again: Biblica Hausa Bible https://ebible.org/hausa/ ; Common Voice https://github.com/common-voice/common-voice/tree/main/web/locales/common-voice/ha ; Gaiya on the Hausa Bible https://www.gospelstudies.org.uk/biblicalstudies/pdf/ajet/12-1_054.pdf ; Mozilla guide https://github.com/mozilla-l10n/styleguides/blob/main/docs/ha/README.md (it still has Zulu template text: do not copy its "i-" prefix); CLDR https://github.com/unicode-org/cldr-json ; GNOME, Google and GotQuestions Hausa pages.
