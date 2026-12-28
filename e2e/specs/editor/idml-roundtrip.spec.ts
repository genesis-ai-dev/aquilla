import { test, expect } from "../../helpers/multi-user"
import { Dashboard } from "../../helpers/page-objects/Dashboard"
import { Workspace } from "../../helpers/page-objects/Workspace"
import { readFile, writeFile } from "node:fs/promises"
import JSZip from "jszip"

const IDML_MIME = "application/vnd.adobe.indesign-idml-package"
const IDPKG = 'xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"'
const UTILITY_STORY_PATH = "Stories/Story_running_header.xml"
const STORY_PATH = "Stories/Story_u100.xml"
const TALL_SOURCE = [
  "Chapter One.",
  "This deliberately long source paragraph makes the opposite empty target well taller than one line. ".repeat(12),
].join(" ")
const PROBE_SOURCE = "Probe line."
const PROBE_TEXT = "Sonde"

async function writeIdmlFixture(
  filePath: string,
  headingStyle = "ParagraphStyle/Heading",
  headingText = TALL_SOURCE,
): Promise<void> {
  const zip = new JSZip()
  zip.file("mimetype", IDML_MIME, { compression: "STORE", createFolders: false })
  zip.file(
    "designmap.xml",
    `<?xml version="1.0" encoding="UTF-8"?><Document ${IDPKG}><idPkg:Story src="${UTILITY_STORY_PATH}"/><idPkg:Story src="${STORY_PATH}"/></Document>`,
    { compression: "DEFLATE", createFolders: false },
  )
  zip.file(
    "Resources/Styles.xml",
    `<?xml version="1.0"?><idPkg:Styles ${IDPKG}></idPkg:Styles>`,
    { compression: "DEFLATE", createFolders: false },
  )
  zip.file(
    UTILITY_STORY_PATH,
    `<?xml version="1.0" encoding="UTF-8"?><idPkg:Story ${IDPKG}><Story Self="running-header"><ParagraphStyleRange Self="running-header-tab"><CharacterStyleRange><Content>	<?ACE 18?><?ACE 8?></Content></CharacterStyleRange></ParagraphStyleRange></Story></idPkg:Story>`,
    { compression: "DEFLATE", createFolders: false },
  )
  zip.file(
    STORY_PATH,
    [
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`,
      `<idPkg:Story ${IDPKG}><Story Self="u100">`,
      `<ParagraphStyleRange Self="heading" AppliedParagraphStyle="${headingStyle}">`,
      `<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>${headingText}</Content></CharacterStyleRange>`,
      "</ParagraphStyleRange>",
      '<ParagraphStyleRange Self="mixed" AppliedParagraphStyle="ParagraphStyle/Body">',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>the </Content></CharacterStyleRange>',
      '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Bold"><Content>LORD</Content></CharacterStyleRange>',
      "</ParagraphStyleRange>",
      // One run, so its preview is placed without a model call. The slot-editor
      // probes below run here and leave it untranslated.
      '<ParagraphStyleRange Self="probe" AppliedParagraphStyle="ParagraphStyle/Body">',
      `<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>${PROBE_SOURCE}</Content></CharacterStyleRange>`,
      "</ParagraphStyleRange>",
      "</Story></idPkg:Story>",
    ].join(""),
    { compression: "DEFLATE", createFolders: false },
  )
  await writeFile(filePath, await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  }))
}

test("IDML import, protected edit, and strict artifact export preserve original style runs", async ({
  alice,
}, testInfo) => {
  test.setTimeout(120_000)
  const fixture = testInfo.outputPath("protected-roundtrip.idml")
  await writeIdmlFixture(fixture)

  const dash = new Dashboard(alice)
  await dash.goto()
  const name = `IDML round-trip ${Date.now()}`
  await dash.createProject({ name, source: "en", target: "fr" })
  await dash.openProject(name)

  const ws = new Workspace(alice)
  await ws.importFile(fixture)
  await ws.openFileBySubstring("protected-roundtrip")
  await ws.waitForEditor()
  await expect(ws.cellRow(0)).toContainText("Chapter One")
  await expect(ws.cellRow(1)).toContainText("the LORD")
  await expect(ws.cellRow(2)).toContainText(PROBE_SOURCE)
  await expect(alice.locator('[data-paragraph-start="true"]')).toHaveCount(0)

  const navigator = alice.getByRole("combobox", {
    name: /Current story: Story 1, cells 1–3/,
  })
  await expect(navigator).toContainText("(1–3)")
  await navigator.click()
  await expect(alice.getByRole("option", { name: /1–3 0% translated 0% validated/ }))
    .toBeVisible()
  await alice.keyboard.press("Escape")

  // An untranslated cell is typed as a preview, outside the style runs.
  // AQU-758 sanitizes whitespace at entry there too: the deliberately doubled
  // space typed before "Un" collapses to one.
  await ws.editIdmlCellFromBlankArea(0, "Chapitre", "  Un", "Chapitre Un")
  // One run: the preview goes into it without a model call, and the cell
  // opens the protected slot editor from then on. The run holds exactly the
  // sanitized sentence.
  await ws.passIdmlPreviewToStyleSegments(0, "Chapitre Un")
  // The first click on a populated cell happens on the cheap read surface.
  // Preserve its exact slot offset across the ProseMirror remount (offset 9
  // is the boundary before "U"), then insert at that clicked position.
  await ws.editIdmlCellAtTextOffset(0, 9, "X", "Chapitre XUn")
  // Re-enter the populated IDML target through its read view. The activation
  // fallback must append at the real ProseMirror slot end, not jump to the
  // beginning as the browser-recorded AQU-740 regression did. The run editor
  // applies AQU-758 as well: the doubled space typed here reaches the exported
  // story as one (asserted on the artifact below).
  await ws.editCell(0, "  — suite")
  await expect(ws.cellRow(0)).toContainText("Chapitre XUn — suite")
  await expect(
    alice.getByText(/This edit would remove protected InDesign formatting/i),
  ).toHaveCount(0)

  // The slot-editor probes need a placed cell: the probe paragraph's preview
  // is passed into its one run first. Each probe starts after PROBE_TEXT and
  // puts it back; the last one deletes it, leaving the cell untranslated so
  // the export assertions below still hold.
  await ws.editCell(2, PROBE_TEXT)
  await ws.passIdmlPreviewToStyleSegments(2, PROBE_TEXT)
  // AQU-810: IME composition (Japanese romaji → kanji) must land exactly
  // once. The regression echoed every intermediate update and leaked raw
  // romaji ("k小日小日子にch子にc…") because the editor intercepted
  // non-cancelable insertCompositionText events and re-dispatched their text.
  // Driven through Chromium's real IME pipeline.
  // The update sequence mirrors a real IME session: romaji keystrokes build
  // the kana reading and Enter commits it (kana commits without kanji
  // conversion are an everyday Japanese flow). Kanji candidate replacement is
  // covered at the unit level — CDP's synthetic IME cannot reproduce a real
  // IME's candidate-swap event timing.
  await ws.composeIdmlImeDraft(
    2,
    PROBE_TEXT,
    ["k", "か", "かn", "かん", "かんし", "かんしゃ"],
    "かんしゃ",
  )
  // AQU-740: a line break typed at a slot's end keeps a caret line box, so the
  // cursor no longer parks at the cell's first line after Enter.
  await ws.verifyIdmlTrailingBreakCaret(2, PROBE_TEXT)
  // AQU-740 manual QA found that word deletion stopped at trailing whitespace,
  // requiring a second keypress for the word itself. One modifier press owns
  // both pieces.
  await ws.deleteIdmlWordPastTrailingSpace(2, PROBE_TEXT)
  // A committed hard break must count as one position when the cheap read view
  // hands a line-two click to ProseMirror. The appended character proves the
  // caret did not land between the final two existing characters.
  await ws.verifyIdmlMultilineReentry(2, PROBE_TEXT)
  // AQU-740: deleting a slot's final character must not trip the protected-
  // formatting guard (native deletion used to drop the emptied slot span).
  await ws.deleteIdmlDraftToEmpty(2, PROBE_TEXT, "xy", 1)

  // A lossless re-import can advance the source event for IDML structure while
  // retaining exactly the same translatable source text. That must preserve
  // the target without raising the source-changed warning (AQU-741).
  await writeIdmlFixture(fixture, "ParagraphStyle/HeadingReimported")
  await ws.reimportFile(fixture)
  await alice.reload()
  await ws.openFileBySubstring("protected-roundtrip")
  await ws.waitForEditor()
  await expect(ws.cellRow(0)).toContainText("Chapitre XUn — suite")
  await expect(alice.getByTestId("stale-source-indicator")).toHaveCount(0)
  await expect(
    alice.getByText(/Source text changed since your last edit/i),
  ).toHaveCount(0)

  // IDML cell locators are file-local and can repeat across packages. A
  // different file with the same story/paragraph locator must not make this
  // file's translated row look stale (AQU-741 cross-file collision).
  const collidingFixture = testInfo.outputPath("other-package.idml")
  await writeIdmlFixture(
    collidingFixture,
    "ParagraphStyle/Heading",
    "Completely different source at the same IDML locator.",
  )
  await ws.importFile(collidingFixture)
  await ws.openFileBySubstring("protected-roundtrip")
  await ws.waitForEditor()
  await expect(ws.cellRow(0)).toContainText("Chapitre XUn — suite")
  await expect(alice.getByTestId("stale-source-indicator")).toHaveCount(0)

  await ws.openExportDialog()

  const dialog = alice.getByRole("dialog")
  await expect(
    dialog.getByText(/your file in its original format/i),
  ).toBeVisible()
  const [download] = await Promise.all([
    alice.waitForEvent("download", { timeout: 30_000 }),
    dialog.getByRole("button", { name: /^Download protected-roundtrip\.idml$/i }).click(),
  ])
  expect(download.suggestedFilename()).toBe("protected-roundtrip.idml")

  const downloadedPath = await download.path()
  expect(downloadedPath).not.toBeNull()
  const output = await JSZip.loadAsync(await readFile(downloadedPath!))
  const story = await output.file(STORY_PATH)!.async("string")

  expect(story).toContain(
    'AppliedCharacterStyle="CharacterStyle/Plain"><Content>Chapitre XUn — suite</Content>',
  )
  expect(story).toContain(
    'AppliedCharacterStyle="CharacterStyle/Plain"><Content>the </Content>',
  )
  expect(story).toContain(
    'AppliedCharacterStyle="CharacterStyle/Bold"><Content>LORD</Content>',
  )
  expect(story).toContain(
    `AppliedCharacterStyle="CharacterStyle/Plain"><Content>${PROBE_SOURCE}</Content>`,
  )
  await expect(dialog.getByText(/1 paragraph translated/i)).toBeVisible()
})

async function writeRepeatedParagraphsIdml(filePath: string): Promise<void> {
  const plain = 'AppliedCharacterStyle="CharacterStyle/Plain"'
  const bold = 'AppliedCharacterStyle="CharacterStyle/Bold"'
  const story = [
    '<ParagraphStyleRange Self="plain" AppliedParagraphStyle="ParagraphStyle/Body">',
    `<CharacterStyleRange ${plain}><Content>Objectives</Content></CharacterStyleRange>`,
    "</ParagraphStyleRange>",
    '<ParagraphStyleRange Self="withBreak" AppliedParagraphStyle="ParagraphStyle/Body">',
    `<CharacterStyleRange ${plain}><Content>Objectives</Content><Br/></CharacterStyleRange>`,
    "</ParagraphStyleRange>",
    '<ParagraphStyleRange Self="twoSlots" AppliedParagraphStyle="ParagraphStyle/Body">',
    `<CharacterStyleRange ${plain}><Content>Objec</Content></CharacterStyleRange>`,
    `<CharacterStyleRange ${bold}><Content>tives</Content></CharacterStyleRange>`,
    "</ParagraphStyleRange>",
  ].join("")
  const zip = new JSZip()
  zip.file("mimetype", IDML_MIME, { compression: "STORE", createFolders: false })
  zip.file(
    "designmap.xml",
    `<?xml version="1.0"?><Document ${IDPKG}><idPkg:Story src="${STORY_PATH}"/></Document>`,
    { compression: "DEFLATE", createFolders: false },
  )
  zip.file(
    STORY_PATH,
    `<?xml version="1.0"?><idPkg:Story ${IDPKG}><Story Self="u100">${story}</Story></idPkg:Story>`,
    { compression: "DEFLATE", createFolders: false },
  )
  await writeFile(filePath, await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  }))
}

// AQU-2923: typing into an untranslated IDML cell saves an unplaced preview
// (empty editable slot + plain value). Repetition auto-fill must still rebuild
// a repeated paragraph on THAT row's own contract (preserving its <Br/> token),
// skip a row whose slots split differently, and let Find & replace degrade per
// cell — naming refused rows in the dialog without a browser alert().
test("IDML repetition auto-fill rebuilds repeated cells on their own contract and Find & replace degrades per cell", async ({
  alice,
}, testInfo) => {
  test.setTimeout(120_000)
  const fixture = testInfo.outputPath("repeated-paragraphs.idml")
  await writeRepeatedParagraphsIdml(fixture)

  const alerts: string[] = []
  alice.on("dialog", async (dialog) => {
    alerts.push(`${dialog.type()}: ${dialog.message()}`)
    await dialog.dismiss()
  })

  const dash = new Dashboard(alice)
  await dash.goto()
  const name = `IDML repetitions ${Date.now()}`
  await dash.createProject({ name, source: "en", target: "fr" })
  await dash.openProject(name)

  const ws = new Workspace(alice)
  await ws.importFile(fixture)
  await ws.openFileBySubstring("repeated-paragraphs")
  await ws.waitForEditor()

  // Type into row 1 (plain, preview mode) and leave the cell.
  await ws.editCell(0, "Objectifs")
  await ws.expectSelfValidated(0)

  // Row 2 (withBreak) is filled on its own contract; only row 3 (twoSlots) is left alone.
  await expect(alice.getByText("Applied to 1 repeated row")).toBeVisible({ timeout: 10_000 })
  await expect(
    alice.getByText("Left 1 repeated row as it was: its InDesign layout can't hold this translation."),
  ).toBeVisible({ timeout: 10_000 })
  await expect.poll(() => ws.readTargetText(1), { timeout: 10_000 }).toContain("Objectifs")
  await expect.poll(() => ws.readTargetText(2), { timeout: 10_000 }).toBe("")

  // Survives reload.
  await alice.reload()
  await ws.openFileBySubstring("repeated-paragraphs")
  await ws.waitForEditor()
  await expect.poll(() => ws.readTargetText(0), { timeout: 10_000 }).toContain("Objectifs")
  await expect.poll(() => ws.readTargetText(1), { timeout: 10_000 }).toContain("Objectifs")
  await expect.poll(() => ws.readTargetText(2), { timeout: 10_000 }).toBe("")

  // Also type into row 3 (twoSlots, stays unplaced preview so Find & replace refuses it).
  await ws.editCell(2, "Objectifs")
  await expect.poll(() => ws.readTargetText(2), { timeout: 10_000 }).toContain("Objectifs")

  // Find & replace -> File -> Replace -> Objectifs -> Buts: replaces rows 1 and 2,
  // refuses row 3 inside the dialog (no browser alert), and jumps to row 3 on click.
  await alice.keyboard.press("Control+Shift+r")
  const panel = alice.getByRole("dialog", { name: /Find & replace/i })
  await expect(panel).toBeVisible({ timeout: 10_000 })
  await panel.getByRole("tab", { name: /^File$/i }).click()
  const findInput = panel.getByRole("combobox").first()
  await findInput.fill("Objectifs")
  await panel.getByRole("textbox", { name: /Replacement/i }).fill("Buts")

  const applyButton = panel.getByRole("button", { name: /Replace 3 cells/i })
  await expect(applyButton).toBeVisible({ timeout: 10_000 })
  await applyButton.click()

  const blockedRowBtn = panel.getByRole("button", {
    name: /Go to row 3, which could not be replaced/i,
  })
  await expect(blockedRowBtn).toBeVisible({ timeout: 10_000 })
  await expect(
    panel.getByText(/1 cell could not be replaced/i),
  ).toBeVisible({ timeout: 10_000 })
  expect(alerts).toEqual([])

  await blockedRowBtn.click()
  await expect(panel).not.toBeVisible({ timeout: 10_000 })

  await expect.poll(() => ws.readTargetText(0), { timeout: 10_000 }).toContain("Buts")
  await expect.poll(() => ws.readTargetText(1), { timeout: 10_000 }).toContain("Buts")
  await expect.poll(() => ws.readTargetText(2), { timeout: 10_000 }).toContain("Objectifs")

  // Clear row 3 so the file exports cleanly, then verify both plain and withBreak
  // exported "Buts" and withBreak kept its <Br/>.
  await ws.replaceCell(2, "")
  await expect.poll(() => ws.readTargetText(2), { timeout: 10_000 }).toBe("")

  await ws.openExportDialog()
  const exportDialog = alice.getByRole("dialog", { name: /Export/i })
  const [download] = await Promise.all([
    alice.waitForEvent("download", { timeout: 30_000 }),
    exportDialog.getByRole("button", { name: /^Download repeated-paragraphs\.idml$/i }).click(),
  ])
  const downloadedPath = await download.path()
  expect(downloadedPath).not.toBeNull()
  const output = await JSZip.loadAsync(await readFile(downloadedPath!))
  const exportedStory = await output.file(STORY_PATH)!.async("string")
  expect(exportedStory).toContain(
    '<ParagraphStyleRange Self="plain" AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>Buts</Content></CharacterStyleRange></ParagraphStyleRange>',
  )
  expect(exportedStory).toContain(
    '<ParagraphStyleRange Self="withBreak" AppliedParagraphStyle="ParagraphStyle/Body"><CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Plain"><Content>Buts</Content><Br/></CharacterStyleRange></ParagraphStyleRange>',
  )
})
