# Swahili (sw) interface standard

**No native speaker has signed this off.** It rests on published guides, dictionaries and shipped translation files, read in December 2026. Terms are in `scripts/i18n-glossary/sw.json`. Where the two files differ, the glossary wins.

## Variety and register
- Kiswahili sanifu, the East African standard (Tanzania and Kenya). Not Congolese Swahili, not Sheng.
- Plain, everyday words. Many users have Swahili as a second language.
- Address one person: -ako, u-, hu- ("akaunti yako", "huna ruhusa"). Never the plural -ni on buttons.
- Prefer a common loanword to a rare coinage: kompyuta, faili, seva. Not tarakilishi.
- When two words are both correct, use the one in the glossary. The main fault today is mixing.

## Buttons, menus, sentences
- Buttons and menu commands use the bare imperative: Hifadhi, Ghairi, Futa, Pakia.
- A second verb in a chain takes the subjunctive: "Jibu na utatue", "Ingia ili uchapishe".
- Titles, tabs and column heads are nouns: Mipangilio, Historia, Ukaguzi.
- In progress: -na- with an ellipsis: Inahifadhi…, Inapakia….
- Finished: -me- that agrees with the noun: Faili **i**mehifadhiwa, Mradi **u**mehifadhiwa, Kiungo **ki**menakiliwa, Mabadiliko **ya**mehifadhiwa. With no noun, use i-.
- People take a- and wa-: "Asha amealikwa", not "imealikwa".
- Failure: "Imeshindwa ku…". The app also ships "Haikuweza ku…" and "Haikuwezekana ku…". All are clear; use the first in new text.
- General error: "Hitilafu imetokea."
- Confirm a risky act: "Je, una uhakika unataka kufuta …?" or "Ungependa kufuta …?"
- Cannot be undone: "Kitendo hiki hakiwezi kutenduliwa."
- Empty: "Hakuna …". Empty for now: "Bado hakuna …".
- "Tafadhali" only where the English says "please". Never on a button.
- Keep these acts apart. Validate a cell: thibitisha. Approve a term or change: idhinisha. Review or check: kagua. Preview: hakiki.
- Sentence case: "Kiongozi wa mradi", not "Kiongozi wa Mradi" (the app ships both).

## Punctuation, quotes, digits
- Follow the English for the final full stop. Labels and buttons have none.
- Quotes are “ ”. The app mixes them with straight quotes today. Never « ».
- Use … (one character), no space before it. No space before : ? or !
- Digits are Latin: 1,234.5 and 50%. Mozilla's guide asks for a decimal comma. CLDR and browsers use the dot, so follow CLDR.
- Dates: 22 Desemba 2026, or 22/12/2026. Never month first. Use the formatter.
- Clock times in digits only. In spoken Swahili "saa 3" can mean nine o'clock.

## Plurals
- Two forms: `one` for exactly 1, `other` for the rest, including 0.
- **The number follows the noun:** "faili 3", "seli {count}". Never "3 faili". The app ships both orders.
- Unit first too: "dakika 5", "siku 3", "sekunde {sec} zilizopita".
- Some nouns do not change (faili, seli, aya, sura, rekodi), but what agrees with them does: "faili 1 imeingizwa", "faili 3 zimeingizwa".
- "X of Y" is "X kati ya Y".

## Words kept in Latin script
- Swahili uses Latin letters, so this covers words kept in English.
- Product names: Aquilla, Paratext, Door43, Word, YouTube, Whisper, Autopilot.
- Formats and technical names: USFM, SRT, CSV, PDF, API, AI. The type word comes first: "faili ya PDF".
- Key names: Ctrl, Shift, Enter.
- Keep the apostrophe in ng' (ng'ambo) as a plain letter mark, not a quote mark.

## Ten mistakes to look for in machine drafts

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Number before the noun | {count} faili zimeingizwa | faili {count} zimeingizwa |
| 2 | No agreement, or a bare verb stem | thibitishwa (validated) | imethibitishwa; seli zimethibitishwa |
| 3 | Transcribe as "register" | Andikisha | Nukuu |
| 4 | Cell called a line | Ficha mstari (Hide cell) | Ficha seli |
| 5 | Noun on a verb button | Upakiaji (Upload button) | Pakia |
| 6 | Credits as loans | Mikopo ya AI | Salio la AI |
| 7 | Wrong sense of a short label | Mwongozo (Manual, meaning "by hand") | Kwa mkono |
| 8 | Timeline as a timetable | Ficha ratiba | Ficha mstari wa muda |
| 9 | Alignment and harmonizing mixed | Uoanishaji (Harmonization) | Upatanishaji |
| 10 | Upstream as a river | Tenganisha na mto wa juu | Tenganisha na mradi wa juu |

Also look for: "landanisha" (write sawazisha), "dokezo" for a footnote (tanbihi), "mkaguzi" (mhakiki), "hakiki" for Checks (ukaguzi), "matini" (maandishi), "lugha lengo" (lugha lengwa), "wimbo" for a track (njia), "nene" for bold (herufi nzito), "aya" for a paragraph (kifungu), "kikao" beside "kipindi", "Ifuatayo" alone (Inayofuata), and pakia and pakua swapped.

## Church-tradition sensitivities
- God's name differs by version: BWANA (Union Version), Mwenyezi-Mungu (Habari Njema), Yehova (Jehovah's Witnesses), Yahwe (Door43). In general interface text say only **Mungu**. The divine-name checks must name BWANA and Bwana; keep the case exactly.
- Capitals: Mungu, Biblia, Maandiko Matakatifu, Agano la Kale, Agano Jipya.
- Never let "msalaba" (the cross of Christ) into "cross-reference". Never call a verse "shairi" (poem).
- The Deuterocanon is "vitabu vya Deuterokanoni", not "Apokrifa".
- AI output is "rasimu" or "pendekezo". Keep "imethibitishwa" and "imeidhinishwa" for what a person did.
- Say "wakala wa AI" so the agent is not taken for a business or church agent.

## Why some disputed words were settled this way
- **Verse stays aya.** Bible Society of Tanzania news and STEPBible say mstari. YouVersion and the dictionary also give aya. Here mstari is already "line", often in the same sentence, so aya is the clear choice.
- **Reviewer becomes mhakiki.** The Bible Society of Tanzania uses it for this very job. Mkaguzi is an inspector or auditor.
- **Sync becomes sawazisha.** Chrome's Swahili file has 93 lines with it and none with landanisha.

## Open questions for a native speaker
1. Verse: are teams happy with "aya" beside "mstari" for a line?
2. Validate: does "Thibitisha" say "I checked this and it is good", when the same button word means Confirm? Would "Hakiki" be better?
3. Back-translation: "tafsiri ya nyuma" can also mean "earlier translation". What do teams say?
4. Credits: is "salio" clear for a prepaid amount, and what is one unit called?
5. Transcribe: is "Nukuu" clear on a button, or does it only mean "quote"?
6. Take, track, timeline, cue: do people say toleo, njia, mstari wa muda, kauli, or the English words?
7. Word alignment and harmonizing: are "uoanishaji" and "upatanishaji" clear and different enough?
8. Target: "lengo" also means "goal". Would "Tafsiri" be better as the column label?
9. Maintainer: does "mtunzaji" (caretaker) sound right between project lead and owner?
10. Language lane, waive and health: are "njia ya lugha", "achilia" and "afya" understood?
11. Paragraph and passage are both "kifungu". Is that a problem in practice?

## Sources
Opened again for this standard:
- Bible Society of Tanzania: https://biblesociety-tanzania.org/uzinduzi-wa-kitabu-cha-kwanza-na-cha-pili-cha-samweli-kwa-lugha-ya-chasu/ and https://biblesociety-tanzania.org/uzinduzi-wa-sehemu-ya-biblia-portion-kwa-lugha-ya-kiha/
- YouVersion: https://www.bible.com/sw/bible/164/JHN.3.16.BHN
- Dictionary entries (aya, mstari, mkaguzi, mhakiki, andikisha, nukuu, tanbihi and others): https://en.wiktionary.org/wiki/aya
- OpenAI Help, salio: https://help.openai.com/sw-ke/articles/8264644 ; its legal page, mikopo: https://openai.com/sw-KE/policies/service-credit-terms/
- YouTube channel roles: https://support.google.com/youtube/answer/9481328?hl=sw
- Chrome: https://raw.githubusercontent.com/chromium/chromium/main/chrome/app/resources/generated_resources_sw.xtb
- Signal: https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-sw/strings.xml
- ODK Collect: https://raw.githubusercontent.com/getodk/collect/master/strings/src/main/res/values-sw/strings.xml
- Kolibri: https://github.com/learningequality/kolibri/tree/develop/kolibri/locale/sw_TZ/LC_MESSAGES
- WordPress: https://translate.wordpress.org/projects/wp/dev/sw/default/
- LibreOffice: https://raw.githubusercontent.com/LibreOffice/translations/master/source/sw-TZ/sw/messages.po
- Bloom (SIL): https://raw.githubusercontent.com/BloomBooks/BloomDesktop/master/DistFiles/localization/sw/Bloom.xlf
- STEPBible: https://raw.githubusercontent.com/STEPBible/step/master/step-core/src/main/resources/InteractiveBundle_sw.properties
- Virtaal: https://raw.githubusercontent.com/translate/virtaal/master/po/sw.po
- Nextcloud Talk: https://raw.githubusercontent.com/nextcloud/spreed/main/l10n/sw.json
- AndBible Swahili file. AI-maintained, so never used as the only proof.
Opened by the two researchers, not again here:
- Android, jw.org, Vatican and Mozilla guide pages, CLDR data, and the journal articles by Jilala, Stephano (Mulika) and Munyua
