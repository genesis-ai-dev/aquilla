# Thai (th): working standard for the interface

**No native speaker has signed this off.** It comes from two independent research passes and one reconciliation (22 December 2026).
The word list is `scripts/i18n-glossary/th.json`. Terms marked `needs-speaker` there are the least certain.

## Variety and register

- Standard Thai (Central), neutral and polite. No ครับ/ค่ะ, no slang, no royal vocabulary for the app itself.
- Call the user คุณ, and leave it out when the meaning is clear. Never เธอ or ท่าน. The app is เรา if it must speak.
- Prefer plain words that a second-language reader knows. Do not use a learned word when a common one exists.
- Do not use มัน for "it". Repeat the noun or leave it out.
- Say โปรด for "please", and only when English needs it. Do not mix with กรุณา.

## Buttons, menus, sentences

- Button or menu command: bare verb. บันทึก, ลบ, ส่งออก. No การ and no โปรด.
- Heading, tab or section: noun, often with การ. การตั้งค่า, การแจ้งเตือน.
- In progress: กำลัง + verb + …. กำลังบันทึก…
- Done: verb + object + แล้ว. ลบไฟล์แล้ว. Without แล้ว it reads as a command.
- Failure: …ไม่สำเร็จ for an action that failed. ไม่สามารถ…ได้ for something the user cannot do. Not found: ไม่พบ….
- Confirm a risky action: ต้องการลบ…หรือไม่? Use หรือไม่, not ไหม.
- Avoid ถูก for a neutral passive. "The file was imported" is นำเข้าไฟล์แล้ว.
- Validate, check, review, approve and confirm are five different ideas:
  - validate รับรอง: a person signs off a cell or a recording.
  - check ตรวจสอบ: a check runs, or a person looks. It does not say that the text is good.
  - review ตรวจทาน: a person reads and improves.
  - approve อนุมัติ: terms and agent changes.
  - confirm ยืนยัน: dialogs and word alignment.
- Why รับรอง: today "Validate" and "Check" are both ตรวจสอบ, and "Validated" and "Checked" are both ตรวจสอบแล้ว. The app also ships ตรวจสอบยืนยัน for the same idea. The Thailand Bible Society writes ลงนามรับรองการแปล for the consultant's sign-off. The app already uses รับรอง where English says "sign off".
- Against it: Thai Wikisource and Poedit use ตรวจสอบ for "Validate", and รับรองคำแปล is also the legal term for certifying a translated document. So a speaker must confirm this choice.

## Punctuation, quotes, digits

- No full stop at the end of a sentence. Put one space between two sentences.
- Keep "?" where English has it, with no space before. "!" only where English needs it.
- No commas between Thai items. Use spaces, and และ or หรือ before the last item. Keep commas for numbers, Latin names and long items.
- Quotes: “ ” outside and ‘ ’ inside. No space inside quotes or brackets. Keep the "…" character.
- One space between Thai and Latin words, and around numbers: นำเข้า 3 ไฟล์, ไฟล์ PDF.
- ๆ: write a non-breaking space before and a normal space after: อื่น ๆ. This is the majority form in the app. Vendors differ.
- Western digits only. 1,000 and 0.5 and 50%.
- Dates and times come from the formatter. It may print the Buddhist year (2569). Never type a year by hand beside it.

## Plurals and counting

- Thai has one plural form, `other`. Never add an ending and never keep "(s)".
- Give a number and a counter: สมาชิก 5 คน, 3 ไฟล์, 12 ข้อ, 4 บท, 2 เล่ม, 7 เซลล์, 5 ภาษา. Otherwise use รายการ.
- Do not leave a bare number before a state. "{count} unvalidated" is ยังไม่ได้รับรอง {count} เซลล์.

## Words kept in Latin script

- Product and feature brands: Aquilla, Paratext, Door43, Bible Swap, InDesign, YouTube.
- Formats and short forms: AI, PDF, USFM, SRT, VTT, CSV, API, URL. The Thai noun goes first: ไฟล์ CSV.
- Keys: Ctrl, Cmd, Shift, Enter, Esc.
- Write these loans in Thai: เซลล์ โปรเจกต์ ซิงค์ อัปโหลด อัปเดต ลิงก์ เวอร์ชัน เทมเพลต แทร็ก ไทม์ไลน์ โทเคน. Not อัพโหลด, อัพเดต, ลิงค์, เวอร์ชั่น.

## Ten mistakes to look for in machine drafts

The first four, 6, 7 and 8 were seen in the shipped file.

| # | Mistake | Wrong | Right |
|---|---|---|---|
| 1 | One word for "validate" and "check" | Validated: ตรวจสอบแล้ว | รับรองแล้ว |
| 2 | Wrong sense of a short label | View term: ดูระยะเวลา (duration) | ดูคำศัพท์ |
| 3 | The agent as a human representative | ถามตัวแทน… | ถามเอเจนต์… |
| 4 | Misspelling of approve | อนุมติ | อนุมัติ |
| 5 | Save and record confused | Record: บันทึก | บันทึกเสียง |
| 6 | Calque of "it" | แทนที่มัน | แทนที่ |
| 7 | Two names for one thing in one area | โครงการ and โปรเจกต์ | โปรเจกต์ |
| 8 | Sound-alike loan that means something else | dub: เสียงดับ (sound goes out) | เสียงพากย์ |
| 9 | Noun on a button | การส่งออก | ส่งออก |
| 10 | English full stop and passive | ไฟล์ถูกลบแล้ว. | ลบไฟล์แล้ว |

Also check:

- "this passage" as ตอนนี้ reads as "now". Use ตอนที่เลือก.
- "Revert" as ยกเลิก reads as "cancel". Use ย้อนกลับ.
- "Original recording" as ไฟล์บันทึกเสียงต้นฉบับ reads as the source-language recording. Use ไฟล์บันทึกเสียงเดิม.
- "Upstream" as ต้นน้ำ is a river word. Use ต้นทาง, and keep ต้นฉบับ for the source text.
- "Brief" as สรุป reads as "summary".
- "Validations to endorse" needs a second verb once validate is รับรอง. Suggest การรับรองที่ต้องยืนยัน.

## Church-tradition sensitivities

- Bible is พระคัมภีร์ for Protestants and Catholics. Never drop พระ.
- พระธรรม for a Bible book is Protestant usage. Catholic sources say หนังสือ. Both count with เล่ม.
- Gospel: พระกิตติคุณ is Protestant, พระวรสาร is Catholic. The genre label ships the Protestant word.
- Word of God: พระวจนะ is Protestant, พระวาจา is Catholic. Do not use either as a file or menu label.
- The divine name is disputed: พระยาห์เวห์, พระเยโฮวาห์ or องค์พระผู้เป็นเจ้า. One example in the Language profile shows พระยาห์เวห์. Do not present it as the only right answer.
- Use royal verbs (ทรง…) only when God or Jesus is the subject.
- Book counts differ by canon: 39 Old Testament books for Protestants, 46 for Catholics. Never hard-code the number in text.
- AI output on Scripture is ฉบับร่าง until a person validates it.
- Thai is often the source language for minority-language teams. Do not write as if Thai is always the target.

## Open questions for a native speaker

1. Is รับรอง right for an ordinary contributor who validates a verse, or is it too official?
2. Is ช่องภาษา clear for "language lane"? No other app has this idea.
3. Is พระธรรม acceptable to Catholic teams, or should labels say เล่ม or หนังสือ?
4. Are คำศัพท์สำคัญ (key term) and บรีฟงานแปล (translation brief) what Thai Bible translators say?
5. What should "Living Memory" be called? ความทรงจำที่มีชีวิต is a literal copy.
6. Do users understand สุขภาพ as a score for text, and ปิดประเด็น for "resolve"?

## Sources

Opened in this reconciliation:

- Weblate https://raw.githubusercontent.com/WeblateOrg/weblate/main/weblate/locale/th/LC_MESSAGES/django.po (human and automatic strings mixed)
- Poedit https://raw.githubusercontent.com/vslavik/poedit/master/locales/th.po ; Virtaal https://raw.githubusercontent.com/translate/virtaal/master/po/th.po
- Wikisource proofreading https://raw.githubusercontent.com/wikimedia/mediawiki-extensions-ProofreadPage/master/i18n/th.json
- FlaggedRevs https://raw.githubusercontent.com/wikimedia/mediawiki-extensions-FlaggedRevs/master/i18n/flaggedrevs/th.json
- Immich https://raw.githubusercontent.com/immich-app/immich/main/i18n/th.json
- Open WebUI https://raw.githubusercontent.com/open-webui/open-webui/main/src/lib/i18n/locales/th-TH/translation.json
- WordPress https://translate.wordpress.org/projects/wp/dev/th/default/
- Gemini Help https://support.google.com/gemini/answer/15146780?hl=th ; Netflix Help https://help.netflix.com/th/node/372
- Thailand Bible Society, two articles on https://thai.bible/blog/ (full addresses in the research notes, TBS1 and TBS2)
- Thai Wikipedia, การแปล https://th.wikipedia.org/wiki/การแปล

Seen in search results only: Thai Foreign Ministry guides on certifying translated documents (รับรองคำแปล).

Opened by the two researchers: Microsoft Thai style guide, Mozilla Thai guide, CLDR, Catholic centre kamsonbkk.com, AndBible, Subtitle Edit, YouTube Help and about 40 more. The full lists are in their notes, `th.A.md` and `th.B.md`.
