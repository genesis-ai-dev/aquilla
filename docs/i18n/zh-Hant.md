# Traditional Chinese (zh-Hant): interface standard

**No native speaker has signed this off.** It is built from published software translations, Taiwanese Bible sources and what the app ships today. Terms marked `needs-speaker` in `scripts/i18n-glossary/zh-Hant.json` are the weakest. Checked on 2026-12-22.

## Variety and register

- Traditional characters with Taiwan software words. Translate from English. Never convert from Simplified Chinese.
- Address the user as `您`. Leave the pronoun out when the sentence works without it. About 89 shipped strings contain `你`; most of them mean the user and should change.
- `你` is right only when the text is about the pronoun itself, for example in the Bible pronoun tools.
- Clear and plain. Many users read this as a second or third language. Prefer `如果` to `倘若`.
- For a person in general write `使用者` or the role, not `他` or `她`.

## Buttons, menus, sentences

- Button: a bare verb, or verb + object. No `請`, no `。`. Examples: `儲存`, `刪除`, `匯出 CSV`.
- Instruction in a sentence: start with `請`. Example: `請再試一次。`
- State: `已` + verb. Example: `已儲存`. A bare verb reads as an action.
- Running: `正在` + verb + `…`. Example: `正在同步…`. The app ships both this and `同步中…`. Both are correct; `正在` is clearer.
- "Couldn't X": `無法X`. "Not found": `找不到X`. "None yet": `尚無X`.
- "Delete X?": `要刪除「{name}」嗎？`. "This cannot be undone": `此操作無法復原。`
- Join short English sentences with `，` where Chinese would. Do not end every few words with `。`.

## Punctuation, quotes, digits

- Full-width in Chinese text: `，` `。` `：` `；` `？` `！` `（）`. Shipped apps are split on the colon and brackets. Our app is already full-width in nearly every string, so keep that.
- Lists use `、`. Quotes are `「」`, with `『』` inside. Never `“ ”`.
- Ellipsis: one character, `…`.
- Avoid the dash. It looks like the number `一`, and Microsoft's guide says to rephrase. Use `，`, `：` or a new sentence. The app has more than 450 strings with ` — `.
- One half-width space between Chinese and Latin letters or digits: `使用 AI 翻譯`, `共 3 個檔案`. No space beside full-width punctuation.
- Placeholder: put a space around a number or a Latin name. For a name the user typed, write `「{name}」` with no space.
- Digits 0-9. Dates in year, month, day order: `2026年12月22日`. Time puts the period first: `下午3:05`. Large numbers use `萬`, not K.
- No italics on Chinese. No capitals for emphasis.

## Plurals

- One form only (`other`). Do not add `們` after a number.
- A number always needs a measure word:
  - `個`: 檔案, 專案, 儲存格, 變更集
  - `位`: 成員, 使用者, 審閱者
  - `則`: 留言, 訊息, 字幕, 註腳
  - `段`: 錄音. `行`: a line. `列`: a table row. `條`: 規則
  - `章` and `節` count themselves: `3 章`, `12 節`. `卷`: 書卷
- "X of Y": put the total first: `{total} 個中的 {done} 個`.

## Words kept in Latin script

- Product names: Aquilla, Paratext, Door43, Whisper, Word, InDesign.
- Formats and codes: USFM, SRT, VTT, CSV, TBX, PDF, IDML, `.docx`, API, URL.
- `AI`. Key names such as Enter, Ctrl and Esc.
- Translate ordinary words: token is `權杖`, agent is `代理程式`, cue is `提示行`.

## Ten mistakes to look for in machine drafts

1. **Mainland words in Traditional characters.** "Cell": wrong `單元格`, right `儲存格`. Also `設置` for `設定`, `設備` for `裝置`, `文本` for `文字`, `用戶` for `使用者`.
2. **Two names for one thing.** "Hide cell": wrong `隱藏列`, right `隱藏儲存格`. `列` is a table row.
3. **Source written as the biblical original.** "Source audio": wrong `原文音訊`, right `來源音訊`. Keep `原文` for Hebrew and Greek.
4. **Passage written as chapter or essay.** "Next passage": wrong `下一個篇章`, right `下一段經文`.
5. **`你` beside `您`.** "your volume": wrong `你的音量`, right `您的音量`.
6. **Agent shortened.** "Authorize agent": wrong `授權代理`, right `授權代理程式`. `代理` alone also means a proxy or a deputy.
7. **Draft, noun and verb mixed.** Button "Draft": wrong `草稿`, right `草擬`. "Save draft": wrong `儲存草擬`, right `儲存草稿`.
8. **Passive `被`.** "Draft rejected": wrong `草稿已被拒絕`, right `已拒絕草稿`.
9. **Wrong sense of a short word.** "Speaker" (a person): wrong `揚聲器`, right `說話者`. "Credits": wrong `製作群`, right `點數`. "Import": wrong `輸入`, right `匯入`.
10. **Number with no measure word.** "3 files": wrong `3 檔案`, right `3 個檔案`.

## Near neighbours to keep apart

- `驗證` a person says a cell is right. `核准` a term or change is approved. `確認` an alignment or a dialog. `審閱` read and judge. `檢視` only look.
- `驗證` is also "verify" for sign-in and e-mail, so name the object there: `驗證電子郵件`.
- `還原` bring back a file or version. `復原` undo a step.
- `區段` segment. `片段` audio clip. `段落` paragraph. `句段` is the word in translation-memory articles, but the app has never used it.
- `方案` paid plan. `計畫` schedule of work. `專案` project. `項目` item.
- `語音` synthetic voice. `聲音` sound of a person. `音訊` audio data. `錄音` a recording.
- `譯文` our text. `譯本` a published Bible version. `翻譯` the activity.
- `紀錄` the noun. `記錄` the verb.

## Church-tradition sensitivities

- Traditions differ on the word for God. Protestants write `神` or `上帝`; Catholics write `天主`. Do not name God in interface text unless the feature is about it. The app ships `神的名號` (Names of God), which suits one side only.
- Book names differ too. John is `約翰福音` for Protestants and `若望福音` for Catholics. Follow the project, and do not use John 3:16 as an example.
- Some Union Version editions print a blank before `神` as a mark of respect. Do not trim it or flag it as an extra space.
- `基督教` usually means Protestant in Taiwan. `基督宗教` covers all churches.
- `次經` is the usual Protestant word for the deuterocanon. Check it before using it on a Catholic project.
- A consultant helps; a consultant does not grade. Prefer `需要修改` to `不合格`.
- Never write that AI validated or approved Scripture. AI can only `草擬` or `檢查`.

## Open questions for a native speaker

1. **Validate.** We keep `驗證`. Mozilla Common Voice in Taiwan uses it when people check recordings. HOT Tasking Manager uses `審核` for the same idea, and Wycliffe Hong Kong calls the consultant check `顧問審核`. Is `審核` clearer to translators?
2. **Cell.** `儲存格` is the Taiwan word and VS Code uses it for notebook cells. Does it feel too much like a spreadsheet for a verse?
3. **Key term.** `關鍵術語` ships. Wycliffe Hong Kong writes `重要詞彙`. Which do Bible teams in Taiwan say?
4. **Coined names.** Are these understood without help: `語言軌` (language lane), `自動領航` (autopilot), `動態記憶` (living memory), `提示行` (cue), `錄音版本` (take)?
5. **Translation brief.** `翻譯綱要` ships in part. We found no Taiwanese source that settles it. Wikipedia's article on skopos theory has `翻譯概要`.
6. **Community checking.** Does `社群檢查` sound like social media? Is there a church word?
7. **Agent.** VS Code writes `代理程式`; Google Cloud Taiwan writes `AI 代理`. Which will last?
8. **Clone a voice.** The app ships `複製語音`, which also reads as "copy a voice". Is there a clearer common phrase?

## Sources

Opened by us or by the two researchers on 2026-12-22. Their full lists, with every file path, are longer.

- Microsoft Traditional Chinese style guide: https://download.microsoft.com/download/2/9/3/293e6d41-ba40-451b-a41e-94bdb6242ae3/zho-twn-StyleGuide.pdf
- MozTW style guide: https://mozilla-l10n.github.io/styleguides/zh-TW/
- WordPress Taiwan style guide: https://tw.wordpress.org/team/handbook/localization/zh-tw-localization-style-guide/
- L10N TW glossary: https://hackmd.io/@l10n-tw/glossaries
- W3C Chinese layout: https://www.w3.org/TR/clreq/
- MOE Concise Dictionary (has `發布`, no entry for `發佈`): https://dict.concised.moe.edu.tw/
- NAER term bank: https://terms.naer.edu.tw/
- VS Code zh-Hant: https://raw.githubusercontent.com/microsoft/vscode-loc/main/i18n/vscode-language-pack-zh-hant/translations/main.i18n.json
- Common Voice zh-TW: https://raw.githubusercontent.com/common-voice/common-voice/master/web/locales/zh-TW/messages.ftl
- HOT Tasking Manager zh_TW: https://raw.githubusercontent.com/hotosm/tasking-manager/develop/frontend/src/locales/zh_TW.json
- Weblate zh_Hant: https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/zh_Hant/LC_MESSAGES/django.po
- Poedit zh_TW: https://raw.githubusercontent.com/vslavik/poedit/master/locales/zh_TW.po
- AndBible zh-TW: https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-zh-rTW/strings.xml
- Xiphos zh_TW: https://raw.githubusercontent.com/crosswire/xiphos/master/po/zh_TW.po
- Wycliffe Hong Kong, steps of Bible translation: https://wycliffe.org.hk/images/data/file/prayer_4.pdf
- Bible Society in Taiwan: https://www.bstwn.org/our-tasks-native-languages-bibles/
- Google Cloud Taiwan, AI agents: https://cloud.google.com/discover/what-are-ai-agents?hl=zh-TW
- Wikipedia, skopos theory (background): https://zh.wikipedia.org/zh-tw/翻譯目的論
