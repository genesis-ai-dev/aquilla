# Simplified Chinese (zh-Hans) interface style

**No native speaker has signed this off.** It was put together on 2026-12-22 from published sources and the text the app ships. Treat it as a working standard. Fixed terms are in `scripts/i18n-glossary/zh-Hans.json`.

## Variety and register

- Mainland standard, simplified characters. Translate from English. Never convert from Traditional Chinese.
- Much of the shipped text reads like converted Taiwan text (封存, 取代, 帐户, 注脚, 代理程序). Replace those words when you touch a string.
- Say **您**, never 你. The shipped text has 您 on about 830 lines and 你 on about 155. Published apps are split, so the rule is to pick one. 您 needs the fewest changes and suits older church workers.
- Drop the pronoun when the sentence is clear without it: 确定要删除此文件吗？
- Do not write 他 or 她 for a user. Repeat the role: 该成员.
- Plain, short, friendly. Many readers are not technical. No slang.

## Buttons, menus, sentences

- Buttons and menu items: verb, or verb + object. 保存, 邀请成员, 导出文件. No 请. No 。
- States: 已 + verb. 已保存, 已验证.
- Work in progress: 正在 + verb + …. 正在保存…, not 保存中….
- Failure: 无法 + verb, then what to do. 无法加载文件。请重试。
- Empty screens: 还没有文件, or 未找到结果.
- 请 is for requests inside sentences only.
- "Back" is 返回 on a page and 上一步 in a step-by-step dialog.
- "Dismiss" is 关闭 for a banner and 忽略 for a suggestion.

## Punctuation, quotes, digits

- Full-width marks in Chinese sentences: ，。：；？！（）. Use 、 between items in a list.
- Quotes are “ ” with ‘ ’ inside. Not 「」, and not straight quotes.
- One … character for progress.
- Labels, titles and buttons have no final 。 Full sentences do.
- Avoid the English dash " — ". Use a comma, ： or （）. It is on several hundred lines today, so fix it when you edit a string for another reason.
- One half-width space between Chinese and Latin letters or digits: 导出 USFM 文件, 3 个文件. No space next to full-width marks.
- Put a space beside a placeholder that holds a number or Latin text. A name may be Chinese or Latin; keep the space there too, so one string works for both.
- Digits are 0–9. Percent has no space: 50%. Dates: 2026年12月22日. Times: 24-hour.
- Bible references have no space after a Chinese book name: 马太福音1:21.

## Plurals and measure words

- Chinese has one plural form, `other`.
- Every count needs a measure word. Do not use 们 after a number.
- 个: file, project, cell, language, organization. 条: comment, recording, subtitle, term.
- 位 or 名: people. 卷: Bible book. 节: verse. 章: chapter. 张: slide. 行: row.
- "3 of 10" is 3/10, or 第 3 页，共 10 页. Whole sentences work better than pieces joined together.

## Words kept in Latin script

- Aquilla, Paratext, InDesign, Whisper and other product names.
- USFM, IDML, DOCX, PDF, SRT, VTT, CSV, TBX, API, AI, PIN, URL.
- unfoldingWord, Strong's, eBible, Open Bible Stories when used as names.
- Do not add an English plural s.

## Ten mistakes to look for

"Shipped" marks a mistake that was in the app on 2026-12-22. The others are typical examples.

1. Damaged words from bulk replacement. Wrong: 源文件案是空的 (shipped). Right: 原始文件是空的. Also wrong: 下一张投视频 (shipped). Right: 下一张幻灯片.
2. Row and column swapped. In Taiwan 列 is a row; on the Mainland 列 is a column. Wrong: 第 5 列 for "Row 5" (shipped). Right: 第 5 行.
3. Taiwan words. Wrong: 封存, 全部取代, 脱机. Right: 归档, 全部替换, 离线. 脱机 is Mainland Chinese but old; the app already uses 离线 elsewhere.
4. 帐 for 账. Wrong: 帐户, 帐务 (shipped). Right: 账户, 账单.
5. Bare 来源 and 目标 for the two text columns. Wrong: 复制目标 ("copy the goal", shipped). Right: 复制译文.
6. Wrong sense of a common word. Wrong: AI 代理程序 for the AI agent (shipped). Right: AI 智能体. Wrong: 译者个人文件 for "Translator profile" (shipped). Right: 译者个人资料.
7. One idea, several names. Wrong: 自动驾驶 on one screen and 自动领航 on another (shipped). Right: 自动领航 everywhere.
8. English word order. Wrong: 已完成 5 之 3 (shipped pattern). Right: 已完成 3/5.
9. Heavy verbs and passives. Wrong: 先在此设备上进行转录 (shipped). Right: 先在此设备上转录. Wrong: 草稿已被拒绝 (shipped). Right: 草稿已拒绝.
10. Missing or odd measure words, and wrong quotes. Wrong: 3 则留言. Right: 3 条评论. Wrong: 「拆分为行」 (shipped). Right: “拆分为行”.

## Terms that need care

- **Validate / approve / confirm** are three different acts. Cells: 验证. Terms and changes: 批准. Word alignments: 确认. One researcher advised against 验证, because in most software a machine does it. Mozilla Common Voice uses 验证 for people who listen and judge, so the shipped word stays.
- **Source text** is 源文本, not 原文. The app uses 原文 for the Hebrew and Greek original, and both can appear together.
- **Passage** is 经文段落. 篇章 means a chapter in Orature, a Bible recording app.
- **Segment** is 句段. 片段 is a clip on the timeline.
- **Credits** are 积分. The weekly AI **allowance** is 额度.
- **Plan** is 套餐 when you pay for it and 计划 when it is a work schedule.

## Church-tradition sensitivities

- Protestant Bibles come in a 上帝 edition and a 神 edition. Catholics say 天主. Keep names of God out of labels and examples. Never mark one of them as wrong.
- The 神 edition puts a space before 神 as a mark of respect. Space checks must not remove it from imported text.
- Book names differ by tradition: 马太福音 and 玛窦福音, 创世记 and 创世纪. Use one tradition's full set and do not mix. 玛 is Malachi for Protestants and Matthew for Catholics.
- 次经 can offend Catholics (unverified). Name the books instead where possible.
- 基督教 often means Protestant only. 教会 or 圣经翻译团队 includes everyone.
- Do not sound as if Scripture is at fault. Say 译文缺少第 5 节, not 经文错误.
- Prefer neutral words to church jargon such as 事工 or 灵修 (unverified).

## Open questions for a native speaker

1. Is 语言轨 clear for "language lane", or does it sound like an audio track?
2. Is 自动领航 understandable as a feature name, or should it be Autopilot or 自动翻译模式?
3. Do reviewers read 验证 as their own judgement? Would 审定 or 确认 be better?
4. For "take", which is clearest: 录音版本, 录音段 or 第 2 次录音?
5. Do Bible teams say 关键术语, 重要词汇 or something else for "key terms"?
6. Is 翻译纲要 clear for "translation brief", or is 翻译要求 plainer?
7. Is 提示行 clear for a line heard in the film?
8. Is 健康度 understood as a quality signal for text?
9. Is 待同步的更改 the natural name for changes waiting to be sent?

## Sources

Opened for this page:

- https://raw.githubusercontent.com/common-voice/common-voice/master/web/locales/zh-CN/messages.ftl
- https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/zh_Hans/LC_MESSAGES/django.po
- https://gitlab.com/gitlab-org/gitlab/-/raw/master/locale/zh_CN/gitlab.po
- https://raw.githubusercontent.com/microsoft/vscode-loc/main/i18n/vscode-language-pack-zh-hans/translations/main.i18n.json
- https://raw.githubusercontent.com/langgenius/dify/HEAD/web/i18n/locales/zh-Hans/billing.json
- https://raw.githubusercontent.com/open-webui/open-webui/HEAD/src/lib/i18n/locales/zh-CN/translation.json
- https://raw.githubusercontent.com/SubtitleEdit/subtitleedit/HEAD/src/ui/Assets/Languages/ChineseSimplified.json
- https://raw.githubusercontent.com/LibreOffice/translations/master/source/zh-CN/sd/messages.po
- https://raw.githubusercontent.com/AndBible/and-bible/develop/app/src/main/res/values-zh-rCN/strings.xml
- https://raw.githubusercontent.com/Bible-Translation-Tools/Orature/HEAD/jvm/workbookapp/src/main/resources/Messages_zh.properties
- https://help.aliyun.com/zh/ecp/jvs-mobile-billing-instructions and https://manus.im/docs/zh-cn/introduction/plans
- https://docs.cloud.google.com/translation-hub/docs/admin-translation-memory?hl=zh-cn

All other evidence, including punctuation, spacing and church usage, was opened by the two researchers. Their full URL lists are in `i18n-review/work/research/zh-Hans.A.md` and `zh-Hans.B.md`.
