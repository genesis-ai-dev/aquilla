# Punjabi (pa) interface standard

**No native speaker has signed this off.** It is built from published software translations, Bible translation material and reference pages. Treat it as a working draft. The term list is in `scripts/i18n-glossary/pa.json`.

## Variety and register

- Punjabi in Gurmukhi script, Majhi-based written standard of Indian Punjab. Not Shahmukhi, which would be a separate right-to-left locale.
- Address the user as ਤੁਸੀਂ. Never ਤੂੰ. Use ਆਪਣਾ, not ਤੁਹਾਡਾ, when the owner is the subject of the verb.
- Choose everyday words. Keep the English loans that people already know: ਫ਼ਾਈਲ, ਇੰਪੋਰਟ, ਅੱਪਲੋਡ, ਸਿੰਕ, ਪਾਸਵਰਡ. Do not replace them with Sanskrit-based or invented words.
- Short sentences. Leave out "please" unless the user is being asked a favour. The -ੋ form is already polite.

## Buttons, menus, sentences

- Button and menu action: polite command, ਸੰਭਾਲੋ, ਰੱਦ ਕਰੋ, ਤਸਦੀਕ ਕਰੋ. Not the infinitive (ਸੰਭਾਲਣਾ), and not a bare noun.
- Heading, tab, column: noun, ਟਿੱਪਣੀਆਂ, ਇਤਿਹਾਸ.
- In progress: passive, ਸੰਭਾਲਿਆ ਜਾ ਰਿਹਾ ਹੈ…, or ਸਿੰਕ ਹੋ ਰਿਹਾ ਹੈ…. Do not write "we are saving" (ਸੰਭਾਲ ਰਹੇ ਹਾਂ…).
- Failed: ਫ਼ਾਈਲ ਖੋਲ੍ਹੀ ਨਹੀਂ ਜਾ ਸਕੀ।
- Short confirmation: infinitive + ਹੈ?, as in ਇਹ ਸੈੱਲ ਮਿਟਾਉਣਾ ਹੈ?
- "By" a person is ਵੱਲੋਂ. "By means of" is ਰਾਹੀਂ. Avoid ਦੁਆਰਾ.
- Verbs and participles agree with the object. After ਨੂੰ they are masculine singular. For a placeholder of unknown gender, write `{name} ਨੂੰ ਹਟਾਇਆ ਗਿਆ`.
- Feminine: ਫ਼ਾਈਲ, ਟਿੱਪਣੀ, ਰਿਕਾਰਡਿੰਗ, ਆਇਤ, ਸੰਸਥਾ. Masculine: ਸੈੱਲ, ਪ੍ਰੋਜੈਕਟ, ਖਰੜਾ, ਅਨੁਵਾਦ.
- Gurmukhi has no capital letters. Do not rely on case for emphasis.

## Punctuation, quotes, digits

- End a full sentence with । and no space before it. Buttons and labels take no end mark. Firefox, Signal and Android do this almost without exception. The app ships about 3,500 strings with Latin punctuation, most of them a sentence-ending full stop. This is the biggest single fix.
- Keep the Latin full stop inside URLs, file names, decimals and code. Do not convert it blindly.
- Question mark, comma, colon and brackets are as in English.
- Quotes are “ ” outside and ‘ ’ inside.
- The ellipsis is one character, …, at the end.
- Write ਉੱਤੇ in full, not 'ਤੇ. Do not mix the two. The app already uses ਉੱਤੇ about 20 times more often.
- Digits are 0-9, not ੦-੯. Grouping is Indian: 12,34,567. Use the app's number formatter, not typed digits.
- Dates put the day first: 5 ਮਾਰਚ 2026.
- Spell with the dot where it belongs: ਫ਼ਾਈਲ, ਮਨਜ਼ੂਰ, ਆਵਾਜ਼. The same letter can be stored in two ways, so normalise to NFC before any search or check.

## Plurals

- Two forms. `one` covers 0 and 1. `other` covers the rest.
- Feminine nouns change: 1 ਫ਼ਾਈਲ, 2 ਫ਼ਾਈਲਾਂ; 1 ਟਿੱਪਣੀ, 2 ਟਿੱਪਣੀਆਂ.
- Masculine nouns in -ਾ change: 1 ਖਰੜਾ, 2 ਖਰੜੇ. Other masculine nouns do not: 2 ਸੈੱਲ, 2 ਪ੍ਰੋਜੈਕਟ.
- Before a postposition the plural changes again: 2 ਸੈੱਲਾਂ ਵਿੱਚ, 3 ਮੈਂਬਰਾਂ ਨੂੰ. Translate the whole sentence; never glue a number to a noun.
- The verb agrees too: 1 ਫ਼ਾਈਲ ਚੁਣੀ ਗਈ, 2 ਫ਼ਾਈਲਾਂ ਚੁਣੀਆਂ ਗਈਆਂ.

## Words kept in Latin script

- AI, product and service names (Aquilla, Codex, Google, Paratext, Whisper, Autopilot, Door43).
- Formats and acronyms: PDF, CSV, SRT, IDML, USFM, URL. Keyboard keys: Ctrl, Shift, Enter.
- The postposition stays separate and in Gurmukhi: Aquilla ਵਿੱਚ, Google ਨਾਲ.

## Ten mistakes to look for in machine drafts

All wrong examples ship today unless marked.

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | Latin full stop | ਘੱਟੋ-ਘੱਟ {minRole} ਪਹੁੰਚ ਚਾਹੀਦੀ ਹੈ. | ਘੱਟੋ-ਘੱਟ {minRole} ਪਹੁੰਚ ਚਾਹੀਦੀ ਹੈ। |
| 2 | "Transliteration" used for transcription | ਲਿਪੀਅੰਤਰ | ਪ੍ਰਤੀਲਿਪੀ; button ਪ੍ਰਤੀਲਿਪੀ ਬਣਾਓ |
| 3 | A run of the AI becomes a race or cricket runs | ਦੌੜਾਂ | ਗੇੜ |
| 4 | Expiry word used for a deadline | ਕੋਈ ਮਿਆਦ ਨਹੀਂ (no deadline) | ਕੋਈ ਆਖ਼ਰੀ ਤਾਰੀਖ ਨਹੀਂ |
| 5 | "Save" used for "manage" | ਬਿਲਿੰਗ ਸੰਭਾਲੋ | ਬਿਲਿੰਗ ਦਾ ਪ੍ਰਬੰਧ ਕਰੋ |
| 6 | "Previous translation" for back-translation | ਲਾਈਵ ਪਿਛਲਾ-ਅਨੁਵਾਦ | ਲਾਈਵ ਉਲਟਾ-ਅਨੁਵਾਦ |
| 7 | "Consistency" for word alignment | ਸ਼ਬਦ ਇਕਸਾਰਤਾ: {refs} | ਸ਼ਬਦ-ਮਿਲਾਪ: {refs} |
| 8 | Broken grammar around ਮਿਆਦ | ਇਹ ਲਿੰਕ ਮਿਆਦ ਪੁੱਗ ਚੁੱਕਾ ਹੈ | ਇਸ ਲਿੰਕ ਦੀ ਮਿਆਦ ਪੁੱਗ ਗਈ ਹੈ |
| 9 | A button with no verb | ਅਣਕੀਤਾ (Undo) | ਅਣਕੀਤਾ ਕਰੋ |
| 10 | English left in, or a Hindi-leaning word | Speaker ਨਿਪਟ ਗਿਆ; ਸਦੱਸ ਜੋੜੋ | ਬੋਲਣ ਵਾਲਾ ਤੈਅ ਹੋ ਗਿਆ; ਮੈਂਬਰ ਜੋੜੋ |

Also check that one English word keeps one Punjabi word. Today Assign, Archive, Notifications, Speaker, Undo and Sync each have two or three.

## Words that must stay apart

- Validate a cell ਤਸਦੀਕ ਕਰੋ, approve a term ਮਨਜ਼ੂਰ ਕਰੋ, confirm a dialog or word pair ਪੁਸ਼ਟੀ ਕਰੋ.
- Cancel ਰੱਦ ਕਰੋ, reject ਨਾਮਨਜ਼ੂਰ ਕਰੋ, dismiss ਖਾਰਜ ਕਰੋ, discard ਤਿਆਗੋ.
- Delete ਮਿਟਾਓ, remove ਹਟਾਓ. Pause ਵਿਰਾਮ, stop ਰੋਕੋ.
- Source text ਸਰੋਤ, original Hebrew or Greek ਮੂਲ. ਮੂਲ also means "default", so write "ਮੂਲ ਸੈਟਿੰਗ" for a default and never bare ਮੂਲ ਭਾਸ਼ਾ.
- Subscription plan ਪਲਾਨ, work plan ਯੋਜਨਾ.

## Church-tradition sensitivities

- Verse is ਆਇਤ, chapter is ਅਧਿਆਇ. Never ਬਾਣੀ, ਤੁਕ or ਕਵਿਤਾ for a verse.
- Never use ਵਾਹਿਗੁਰੂ, ਸਤਿਗੁਰੂ, ਗੁਰਬਾਣੀ or ਗੁਰਦੁਆਰਾ for Christian content. They belong to Sikh faith and would offend. ਸ਼ਾਸਤਰ is a Hindu term.
- In sample text: ਪਰਮੇਸ਼ੁਰ, ਯਿਸੂ, ਮਸੀਹ, ਪਵਿੱਤਰ ਆਤਮਾ, ਪ੍ਰਭੂ. Do not machine-translate names of God, Jesus or Bible books. ਪਵਿੱਤਰ ਸ਼ਕਤੀ marks Jehovah's Witnesses usage.
- ਧਰਮ-ਗ੍ਰੰਥ covers any religion's scripture. Prefer ਬਾਈਬਲ where only the Bible is meant.
- Do not write that AI ਤਸਦੀਕ or ਮਨਜ਼ੂਰ anything. Only a person does that.
- Our sources are mainly Protestant. No Catholic Punjabi source was found.

## Open questions for a native speaker

1. ਭਾਸ਼ਾ ਲੇਨ for language lane: is it understood, or is ਅਨੁਵਾਦ ਦੀ ਭਾਸ਼ਾ better?
2. ਗੇੜ for one AI run; ਸੌਂਪੋ for assigning work.
3. ਉਲਟਾ-ਅਨੁਵਾਦ or ਵਾਪਸ ਅਨੁਵਾਦ for back-translation. Could ਉਲਟਾ sound like "wrong way round"?
4. ਸ਼ਬਦ-ਮਿਲਾਪ or ਸ਼ਬਦ-ਮਿਲਾਨ for word alignment. ਮਿਲਾਨ means "merge" in LibreOffice and Lokalize.
5. ਅਨੁਵਾਦ ਦਿਸ਼ਾ-ਨਿਰਦੇਸ਼ for translation brief; ਰੂਪ for rendering; ਅੰਸ਼ for passage; ਸੈੱਲ for a cell.
6. Role names: ਸੰਭਾਲਕ (maintainer) was found in no app; ਸਮੀਖਿਅਕ or ਪੜਤਾਲਕਰਤਾ (reviewer).
7. Is ਤਿਆਗੋ (discard) too bookish? Is ਪ੍ਰਤੀਲਿਪੀ ਬਣਾਓ natural for "Transcribe"?

## Sources

Opened for this reconciliation:
- Android: https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/main/core/res/res/values-pa/strings.xml
- Android Settings: https://raw.githubusercontent.com/aosp-mirror/platform_packages_apps_settings/main/res/values-pa/strings.xml
- Signal: https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-pa/strings.xml
- Poedit https://raw.githubusercontent.com/vslavik/poedit/master/locales/pa.po ; Lokalize https://raw.githubusercontent.com/KDE/lokalize/master/po/pa/lokalize.po
- VLC https://raw.githubusercontent.com/videolan/vlc/master/po/pa.po ; LibreOffice Writer https://raw.githubusercontent.com/LibreOffice/translations/master/source/pa-IN/sw/messages.po
- WordPress: https://translate.wordpress.org/projects/wp/dev/pa/default/export-translations/?format=po
- MediaWiki https://raw.githubusercontent.com/wikimedia/mediawiki/master/languages/i18n/pa.json and the `pa.json` files of its Translate and ContentTranslation extensions
- YouTube Help: https://support.google.com/youtube/answer/2734796?hl=pa , /15569972?hl=pa , /100078?hl=pa
- Transliteration sense: https://pa.wikipedia.org/wiki/ਲਿਪੀਅੰਤਰਨ , https://www.google.com/intl/pa/inputtools/services/features/transliteration.html
- Punjabi Wikipedia search results for ਦੌੜਾਂ, ਗੇੜ, ਬੁਲਾਰਾ, ਆਖਰੀ ਤਾਰੀਖ, ਉਲਟਾ ਅਨੁਵਾਦ: https://pa.wikipedia.org
- unfoldingWord Translation Academy (uneven, partly machine-like): https://git.door43.org/Door43-Catalog/pa_ta

Opened by the two earlier researchers, not re-opened here: the Microsoft Punjabi style guide, CLDR, Firefox, GNOME, Chromium, Punjabipedia, and the Indian Revised Version (https://git.door43.org/Door43-Catalog/pa_irv).
