# Burmese (my): interface standard

**No native speaker has signed this off.** It is built from published software translations, Burmese Bible sources and what the app ships today. Terms marked `needs-speaker` in `scripts/i18n-glossary/my.json` are the weakest. Checked on 2026-12-22.

## Variety and register

- Standard Burmese in Unicode. Never Zawgyi. Signs of Zawgyi: `ေ` at the start of a word, or `္` with no consonant after it.
- Polite, neutral, written style: `သည်။`, `ပါသည်။`, `ပါ။`, with `သော`, `နှင့်`, `တွင်`, `များ`.
- Do not use spoken forms: `တယ်`, `မယ်`, `တဲ့`, `နဲ့`, `ဒီ`, `ဒါက`. Microsoft's guide recommends a spoken voice, but Android, Chrome, Signal and Telegram do not use one in full sentences. We follow the products.
- Leave out "you" when you can. When needed: `သင်`; possessive `သင့်`, not `သင်၏`. Never `ခင်ဗျား` or `ရှင်`.
- `ကျေးဇူးပြု၍` only for a real request. `-ပါ` is already polite.

## Buttons, menus, sentences

- Buttons and menu items: verb + `ရန်`, with no `။`. Example: `သိမ်းရန်`, `ဖျက်ရန်`. This is the main style in Android, Chrome and Telegram, and in our app.
- `-ပါ` is for instructions inside sentences: `ဖိုင်တစ်ခု ရွေးပါ။`
- Fixed forms: Cancel `မလုပ်တော့ပါ`, Done `ပြီးပါပြီ`, Back `နောက်သို့`, Next `ရှေ့သို့`.
- Headings and tabs: a noun, or a verb + `ခြင်း` / `မှု`.
- Running: `-နေသည်…`. Finished: `-ပြီး`.
- "Could not X": `X၍ မရပါ။`. "X failed": `X ခြင်း မအောင်မြင်ပါ။`
- "Delete X?": `X ကို ဖျက်မည်လား။`. "This cannot be undone": `ဤလုပ်ဆောင်ချက်ကို နောက်ပြန်၍ မရပါ။`
- The verb comes last. Particles go after the placeholder: `{name} ကို ဖျက်ရန်`.

## Punctuation, quotes, digits

- End a full sentence with `။` and a space. No `။` on labels or headings. The comma is `၊`.
- A question ends in `လား။`. Do not write `?` after `လား`.
- Quotes: “ ”. Ellipsis: one character, `…`.
- Never type the letter mark `း` for a colon. In labels, `:` is fine. Do not swap it for `-` in some strings only.
- Put a space on both sides of Latin words and placeholders: `PDF ဖိုင်`, `AI မော်ဒယ်`.
- Do not put a space between every word. Put spaces between phrases, so that lines can break.
- Digits inside strings: use Latin digits (0-9). Most of our strings do, and so do our `{count}` values. Android and Chrome mostly use `၀-၉`, and our dates and plain numbers come out as `၀-၉`. This mix is an open question below.
- Write `ဉ်` (U+1009) in `အစီအစဉ်`, not `ဥ်` (U+1025). Save text in NFC order.

## Plurals

- One form only (`other`). Uncounted plural: `ဖိုင်များ`.
- With a number: noun + number + counter, and no `များ`: `ဖိုင် {count} ခု`.
- People take `ဦး`: `အဖွဲ့ဝင် {count} ဦး`. Lines take `ကြောင်း`. Other things take `ခု`.
- "X of Y": the total comes first: `{total} ခုအနက် {done} ခု`.

## Words kept in Latin script

- Product names: Aquilla, Autopilot, Smart Extensions, Paratext, Door43, Word, InDesign.
- File formats and codes: USFM, SRT, VTT, CSV, TBX, PDF, `.docx`, API, ID, URL.
- `AI`. Key names such as Ctrl and Esc.
- Do not leave ordinary words in English: "cue", "changeset", "session", "commit", "paste", "credit" have Burmese forms.

## Ten mistakes to look for in machine drafts

1. **Nonsense loops.** Text that repeats a string with no meaning. "Alphabetical": wrong `အုပ်စုလူမှုအုပ်စုအုပ်စုလူမှု…`, right `အက္ခရာစဉ်အလိုက်`. At least 27 shipped strings contain this.
2. **Paragraph for verse.** "Verse number": wrong `အပိုဒ်နံပါတ်`, right `အခန်းငယ်နံပါတ်`.
3. **Validate written as approve.** "Validated cells only": wrong `အတည်ပြုပြီး ဆဲလ်များသာ`, right `စိစစ်ပြီး ဆဲလ်များသာ`.
4. **Settings written as plan or schedule, with the wrong letter.** "Team settings": wrong `အဖွဲ့မှ အစီအစဥ်များ`, right `အဖွဲ့ဆက်တင်များ`.
5. **Target as something to shoot at.** "Target" (text): wrong `ပစ်မှတ်` or `ရည်ရွယ်ချက်`, right `ဘာသာပြန်`.
6. **Archive written as save.** "Archive": wrong `သိမ်းဆည်းရန်`, right `မော်ကွန်းတင်ရန်`.
7. **Question mark after `လား`.** "Draft this paragraph?": wrong `ဤစာပိုဒ်ကို မူကြမ်းရေးမလား?`, right `ဤစာပိုဒ်ကို မူကြမ်းရေးမည်လား။`
8. **Wrong sense of a common word.** "Speaker" (a person): wrong `အသံစေ့` or `စပီကာ`, right `ပြောသူ`. "Transcription failed": wrong `အရည်လျှော့ခြင်း ပျက်ကွက်သည်`, right `စာသားပြောင်းခြင်း မအောင်မြင်ပါ`.
9. **Spoken style in a written screen.** "You can change it later": wrong `ဒါကို နောက်မှ ပြောင်းနိုင်ပါတယ်`, right `၎င်းကို နောက်မှ ပြောင်းနိုင်ပါသည်။`
10. **Letters from another script.** "View board on Monday": wrong `ပြ板်လုံး`, right `ဘုတ်`. Search for Han, Arabic, Thai and Telugu letters.

## Term choices that need care

- **Verse, passage, paragraph.** `အခန်းငယ်` is a numbered verse. `ကျမ်းပိုဒ်` is a passage. `စာပိုဒ်` is a paragraph. The Myanmar Language Commission dictionary, as cited by Wiktionary, gives "paragraph; verse" for `အပိုဒ်`, so `အပိုဒ်` is unclear rather than nonsense. Bible apps use `အခန်းငယ်`.
- **Check, review, validate, approve.** `စစ်ဆေး`, `သုံးသပ်`, `စိစစ်`, `အတည်ပြု`. Keep them apart. Confirm and approve share `အတည်ပြု`, so name the object.
- **Timeline and schedule.** `အချိန်မျဉ်း` is the editor strip, as in Telegram's media editor. `အချိန်ဇယား` means a schedule in Android, Signal Desktop and Telegram.
- **Deadline and target date.** `နောက်ဆုံးရက်` and `ရည်မှန်းရက်`.
- **Source.** `မူရင်း` for the text. `ရင်းမြစ်` for where data came from. For Hebrew and Greek, add `ကျမ်းစာ` or name the language, because `မူရင်းဘာသာစကား` is already "source language".
- **Record and dub.** `အသံသွင်း` is to record. `အသံအစားထိုး` is to replace the voice.
- **Brief.** `လမ်းညွှန်ချက်`, not `အကျဉ်းချုပ်` (summary).

## Church tradition

- God is `ဘုရားသခင်`. Do not use bare `ဘုရား`, which Buddhists also use (from memory, unverified).
- The divine name is `ထာဝရဘုရား` in the Judson and Common Language Bibles, and `ယေဟောဝါ` in the New World Translation. Do not put `ယေဟောဝါ` in examples or samples.
- Names differ by church: Jesus is `ယေရှု` (Protestant) or `ယေဇူး` (Catholic). Book names differ too. A project should be able to use its own names.
- Do not use `တော်` or `တော်မူ` for the app, users or AI. The level of honour in a text is a translation choice, not an error.
- Do not use `ပိဋကတ်` for Scripture. It is the word for the Buddhist canon.
- Key-term messages say "different from the agreed term", not "wrong".
- `စိစစ်` and `အတည်ပြု` belong to people. The AI only suggests (`အကြံပြု`) or drafts (`မူကြမ်းရေး`).

## Open questions for a native speaker

1. Does `စိစစ်ပြီး` tell a team that a person has vouched for the verse, or only that someone looked? The other choice is `စစ်ဆေးအတည်ပြုပြီး`.
2. Is `ဘာသာစကားလိုင်း` clear for "language lane"?
3. Are `ပြန်လှန်ဘာသာပြန်` (back-translation) and `စကားလုံးတွဲချိတ်မှု` (word alignment) what Bible teams say?
4. Is `ဆဲလ်` clear to non-technical users, or is `အကွက်` better?
5. Is `ကျန်းမာရေး` acceptable for a translation's "health", or is `အခြေအနေ` or `အရည်အသွေး` better?
6. Track: `လမ်းကြောင်း` or `လမ်းကြော`? Take: `အကြိမ်`? Cue: `ချိန်မှတ်`?
7. `၀-၉` or 0-9 for verse references, counts and time codes?
8. Are `အသက်ဝင်သော မှတ်ဉာဏ်` (living memory), `ချန်လှပ်ရန်` (waive) and `အေးဂျင့်` (agent) natural?

## Sources

Opened while writing this standard:
- Android: https://raw.githubusercontent.com/aosp-mirror/platform_frameworks_base/master/core/res/res/values-my/strings.xml , https://raw.githubusercontent.com/aosp-mirror/platform_packages_apps_settings/master/res/values-my/strings.xml
- Chrome: https://raw.githubusercontent.com/chromium/chromium/main/chrome/app/resources/generated_resources_my.xtb
- Telegram: https://translations.telegram.org/my/tdesktop/export
- Signal: https://raw.githubusercontent.com/signalapp/Signal-Android/main/app/src/main/res/values-my/strings.xml , https://raw.githubusercontent.com/signalapp/Signal-Desktop/main/_locales/my/messages.json
- MediaWiki Translate: https://raw.githubusercontent.com/wikimedia/mediawiki-extensions-Translate/master/i18n/core/my.json
- WordPress: https://translate.wordpress.org/projects/wp/dev/mya/default/export-translations/?format=po
- AndBible: https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-my/strings.xml
- Audacity, VLC: https://raw.githubusercontent.com/audacity/audacity/master/au3/locale/my.po , https://raw.githubusercontent.com/videolan/vlc/master/po/my.po
- Frappe (weak, may be machine-assisted): https://raw.githubusercontent.com/frappe/frappe/develop/frappe/locale/my.po
- YouVersion, John 3: https://www.bible.com/my/bible/386/JHN.3.BCL ; Wikipedia: https://my.wikipedia.org/wiki/သမ္မာကျမ်းစာ ; Wiktionary: https://en.wiktionary.org/wiki/အပိုဒ်

Opened by the two researchers: Microsoft Burmese style guide https://aka.ms/burmese-styleguide ; script notes https://r12a.github.io/scripts/mymr/my.html ; YouTube Help https://support.google.com/youtube/answer/15569972?hl=my ; OpenAI https://openai.com/my-MM/index/introducing-chatgpt-agent/ ; jw.org https://wol.jw.org/my/wol/binav/r144/lp-bu ; UBS notes https://tips.translation.bible/tip_language/mya/ ; Common Language and Judson texts https://git.door43.org/BurritoTruck/my_bcl , https://git.door43.org/lversaw/Burmese-Judson-Bible-1835
