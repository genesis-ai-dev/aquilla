import { type Page, type Locator, type FrameLocator, expect } from "@playwright/test"
import { EXTENSION_DOCUMENT, EXTENSION_EDITOR_FRAME, editorUnderTest, type EditorUnderTest } from "../editor-mode"

// A cold editor route hydrates project access, file metadata, sync state, and
// source/target cells before the first row can render. Three isolated smoke
// shards deliberately contend for local CPU/Postgres; 10 seconds is therefore
// an assertion budget, not a safe cold-start watchdog. Keep this below the
// 60-second per-test ceiling so a genuinely stuck editor still fails promptly.
const EDITOR_READY_TIMEOUT_MS = 30_000

// A target cell's editable surface — see `editCell` for the two shapes.
const EDITABLE_TARGET_SELECTOR =
  'textarea, .ProseMirror[contenteditable="true"], [contenteditable="true"]'

interface FilePayload {
  name: string
  mimeType: string
  buffer: Buffer
}

/** Page object for the project workspace route ("/project/:id/editor"). */
export class Workspace {
  private readonly page: Page
  private readonly editor: EditorUnderTest

  /** `editor`: drive this editor regardless of E2E_EDITOR (a spec that
   *  switches editors itself, e.g. the perf comparison). */
  constructor(page: Page, editor: EditorUnderTest = editorUnderTest()) {
    this.page = page
    this.editor = editor
  }

  /** Where editor rows live: the page (built-in editor), or the first-party
   *  extension editor's sandboxed frame when the run targets it
   *  (E2E_EDITOR=extension, see e2e/helpers/editor-mode.ts). The extension
   *  renders the same row anatomy (data-cell-id, data-cell-type, the read
   *  view, the action rail and its aria-labels), so journeys run unchanged. */
  private get root(): Page | FrameLocator {
    return this.editor === "extension" ? this.page.frameLocator(EXTENSION_EDITOR_FRAME).frameLocator(EXTENSION_DOCUMENT) : this.page
  }

  /** Select a file and stop at the human-review preview boundary. */
  async previewImportFile(filePath: string): Promise<void> {
    await this.chooseImportFiles(filePath)
    const confirmBtn = this.page.getByRole("button", { name: /Confirm import/i })
    await expect(confirmBtn).toBeVisible({ timeout: 10_000 })
  }

  /** Select an in-memory payload. Useful when the bytes are a real fixture but
   * its supplied filename intentionally has an unknown legacy extension. */
  async previewImportPayload(payload: FilePayload): Promise<void> {
    await this.chooseImportFiles(payload)
    await expect(this.page.getByRole("button", { name: /Confirm import/i }))
      .toBeVisible({ timeout: 180_000 })
  }

  /** Commit the currently visible import preview and await publication. */
  async confirmImportPreview(): Promise<void> {
    const confirmBtn = this.page.getByRole("button", { name: /Confirm import/i })
    await expect(confirmBtn).toBeVisible({ timeout: 10_000 })
    await confirmBtn.click()
    await this.waitForImportSettled()
  }

  async importFile(filePath: string): Promise<void> {
    await this.previewImportFile(filePath)
    await this.confirmImportPreview()
  }

  async importYouTubeCaptions(url: string, payload: FilePayload): Promise<void> {
    await this.dismissSetupChecklist()
    await this.openImportDialog()
    const dialog = this.page.getByRole("dialog")
    await dialog.getByRole("button", { name: /^YouTube video/i }).click()
    await dialog.getByLabel("YouTube video link").fill(url)
    await dialog.getByLabel("Import a caption export", { exact: true }).check()
    await dialog.getByLabel("Your caption export").setInputFiles(payload)
    await dialog.getByRole("button", { name: "Preview captions" }).click()
    await expect(dialog.getByRole("button", { name: "Import captions" }))
      .toBeEnabled({ timeout: 10_000 })
    await dialog.getByRole("button", { name: "Import captions" }).click()
    await this.waitForImportSettled()
  }

  async importYouTubePicture(url: string, name: string): Promise<void> {
    await this.dismissSetupChecklist()
    await this.openImportDialog()
    const dialog = this.page.getByRole("dialog")
    await dialog.getByRole("button", { name: /^YouTube video/i }).click()
    await dialog.getByLabel("YouTube video link").fill(url)
    await dialog.getByLabel("Film name", { exact: true }).fill(name)
    await dialog.getByRole("button", { name: "Preview import" }).click()
    await dialog.getByRole("button", { name: "Link film", exact: true }).click()
    await this.waitForImportSettled()
  }

  async previewYouTubeOriginalMedia(url: string, filePath: string): Promise<void> {
    await this.dismissSetupChecklist()
    await this.openImportDialog()
    const dialog = this.page.getByRole("dialog")
    await dialog.getByRole("button", { name: /^YouTube video/i }).click()
    await dialog.getByLabel("YouTube video link").fill(url)
    await dialog.getByLabel("Use original audio or video", { exact: true }).check()
    await expect(dialog.getByTestId("youtube-media-disabled")).toBeHidden({ timeout: EDITOR_READY_TIMEOUT_MS })
    await dialog.getByLabel("Your original audio or video").setInputFiles(filePath)
    await dialog.getByRole("button", { name: "Preview import" }).click()
  }

  /** The original media came with captions: publish them with the film. */
  async confirmYouTubeOriginalMedia(): Promise<void> {
    const confirm = this.page.getByRole("button", { name: "Import media and link the film" })
    await expect(confirm).toBeVisible({ timeout: 30_000 })
    await confirm.click()
    await this.waitForImportSettled()
  }

  /**
   * AQU-2426: a recording with no subtitle file stops at a choice — nothing
   * is cut or transcribed on its own. "whole" presses Import (the note
   * above it says the recording comes in whole, as one line); "transcribe"
   * goes through the cost step and starts transcription.
   */
  async answerRecordingChoice(choice: "whole" | "transcribe"): Promise<void> {
    const dialog = this.page.getByTestId("recording-import-choice")
    await expect(dialog).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    if (choice === "whole") {
      await dialog.getByRole("button", { name: "Import", exact: true }).click()
    } else {
      await dialog.getByTestId("recording-import-transcribe").click()
      await dialog.getByTestId("recording-import-transcribe-go").click()
    }
  }

  async importPayload(payload: FilePayload): Promise<void> {
    await this.previewImportPayload(payload)
    await this.confirmImportPreview()
  }

  /** Select a spreadsheet through the normal Upload files card, accept the
   * auto-detected column mapping, and stop at the shared human-review preview. */
  async previewMappedSpreadsheet(filePath: string): Promise<void> {
    await this.chooseImportFiles(filePath)
    const mapColumns = this.page.getByRole("button", { name: /^Map columns$/i })
    await expect(mapColumns).toBeVisible({ timeout: 10_000 })
    await mapColumns.click()
    await expect(this.page.getByRole("button", { name: /Confirm import/i }))
      .toBeVisible({ timeout: 10_000 })
  }

  /** Import media without companion or embedded captions, answering the
   *  AQU-2426 recording choice. */
  async importMediaFile(filePath: string, choice: "whole" | "transcribe"): Promise<void> {
    await this.chooseImportFiles(filePath, { media: true })
    await this.answerRecordingChoice(choice)
    await this.waitForImportSettled()
  }

  /**
   * Import media and wait only for the authoritative sidebar row.
   *
   * `importMediaFile` additionally waits for the import dialog's overlay to
   * go, which AQU-1917's specs cannot use: they hold a transcription request
   * open on purpose, and the resulting long-lived progress toast keeps that
   * overlay check busy. Those specs assert the "no modal over the workspace"
   * rule themselves, against `modalDialogs()`, so the settle heuristic here
   * would only add a second, flakier copy of it.
   */
  async startMediaImport(filePath: string, fileName: string, choice: "whole" | "transcribe"): Promise<void> {
    await this.chooseImportFiles(filePath, { media: true })
    await this.answerRecordingChoice(choice)
    await this.waitForFileInSidebar(fileName)
  }

  /** Review companion captions before publishing the media file. */
  async previewMediaWithCaptions(
    media: FilePayload,
    captions: FilePayload,
  ): Promise<void> {
    await this.chooseImportFiles([media, captions], { media: true })
    await expect(this.page.getByRole("button", { name: "Edit caption 1", exact: true }))
      .toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
  }

  async previewEmbeddedMedia(media: FilePayload): Promise<void> {
    await this.chooseImportFiles(media, { media: true })
    await expect(this.page.getByRole("button", { name: "Edit caption 1", exact: true }))
      .toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
  }

  async confirmMediaPreview(mediaName: string): Promise<void> {
    await this.page.getByRole("button", { name: "Continue import", exact: true }).click()
    // Existing sidebar rows cannot prove this import completed.
    await expect(this.page.getByTestId("shell-dock")
      .getByRole("button", { name: mediaName, exact: true }))
      .toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    await expect(this.modalDialogs()).toHaveCount(0)
  }

  /** Every open dialog except toasts. AQU-1352's "Created … in …" success toast
   * is also role="dialog" and outlives the import, so a bare role lookup cannot
   * prove the import dialog closed. */
  modalDialogs(): Locator {
    return this.page.getByRole("dialog").and(this.page.locator(':not([data-slot="toast"])'))
  }

  sourceAudioClips(): Locator {
    // A source recording clip's ⋯ button (AQU-2426) is `tl-card-<id>-more`;
    // count the clips, not their buttons.
    return this.page.locator('[data-variant="dialogue"] [data-testid^="tl-card-"]:not([data-testid$="-more"])')
  }

  async previewCaptionTrack(captions: FilePayload): Promise<void> {
    await this.page.getByTestId("tl-sources-menu").click()
    await this.page.getByRole("menuitem", { name: /Attach captions/i }).click()
    await this.page.getByLabel("Caption file", { exact: true }).setInputFiles(captions)
    await expect(this.page.getByRole("button", { name: "Edit caption 1", exact: true }))
      .toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
  }

  /** The file menu's "Add captions as a reference…": the captions come in as
   *  their own file, linked to the open one. */
  async addCaptionsAsReference(captions: FilePayload): Promise<void> {
    await this.openFileOverflowMenu()
    await this.page.getByTestId("file-menu-add-captions-reference").click()
    await this.page.getByLabel("Caption file", { exact: true }).setInputFiles(captions)
    await this.page.getByRole("button", { name: "Add as a reference", exact: true }).click({ timeout: EDITOR_READY_TIMEOUT_MS })
    await expect(this.modalDialogs()).toHaveCount(0, { timeout: EDITOR_READY_TIMEOUT_MS })
  }

  async confirmCaptionTrack(overwrite = false): Promise<void> {
    await this.page.getByRole("button", {
      name: overwrite ? "Overwrite caption track" : "Add caption track", exact: true,
    }).click()
    await expect(this.modalDialogs()).toHaveCount(0, { timeout: EDITOR_READY_TIMEOUT_MS })
  }

  /** AQU-1566: on a linked video with no rows, the empty table's "Attach
   * captions" adds the reviewed captions as the file's own rows. */
  async attachCaptionsAsRows(captions: FilePayload): Promise<void> {
    const empty = this.page.getByTestId("linked-video-empty")
    await empty.getByRole("button", { name: "Attach captions", exact: true })
      .click({ timeout: EDITOR_READY_TIMEOUT_MS })
    await this.page.getByLabel("Caption file", { exact: true }).setInputFiles(captions)
    await expect(this.page.getByRole("button", { name: "Edit caption 1", exact: true }))
      .toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    // Rows mode asks for no destination track or track name.
    await expect(this.page.getByLabel("Destination track", { exact: true })).toHaveCount(0)
    await this.page.getByRole("button", { name: "Add captions as rows", exact: true }).click()
    await expect(this.modalDialogs()).toHaveCount(0, { timeout: EDITOR_READY_TIMEOUT_MS })
  }

  /** AQU-2196: zoom lives in the timeline's corner ⋯ (Timeline settings) now,
   * as a stepper that leaves the menu open, so Escape closes it again. */
  async zoomTimelineIn(): Promise<void> {
    await this.page.getByTestId("dock-more-tl").click()
    await this.page.getByRole("button", { name: "Zoom in", exact: true }).click()
    await this.page.keyboard.press("Escape")
    await expect(this.page.getByRole("button", { name: "Zoom in", exact: true })).toHaveCount(0)
  }

  async declineWhisperDownload(): Promise<void> {
    const dialog = this.page.getByRole("dialog", { name: /Whisper/i })
    await expect(dialog).toBeVisible()
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }

  linkedVideo(): Locator {
    return this.page.getByTestId("video-pane-media")
  }

  async playMedia(): Promise<void> {
    await this.page.getByRole("button", { name: /Play all/i }).click()
  }

  async pauseMedia(): Promise<void> {
    await this.page.getByRole("button", { name: "Pause", exact: true }).click()
  }

  async waitForLinkedVideo(): Promise<void> {
    await expect(this.linkedVideo()).toBeVisible()
    await expect.poll(() => this.linkedVideo().evaluate((element: HTMLVideoElement) =>
      element.readyState), { timeout: EDITOR_READY_TIMEOUT_MS }).toBeGreaterThanOrEqual(2)
  }

  /** AQU-2196: the media view's playback strip has no scrubber ("the timeline
   * is the scrubber"), so seek the way a person does: click the ruler. Its
   * left edge is 0 s; the scale comes from two of its own tick labels. */
  async seekLinkedVideo(seconds: number): Promise<void> {
    const ruler = this.page.getByTestId("tl-ruler")
    const pxPerSec = await ruler.evaluate((element) => {
      const clock = (text: string) => {
        const [m, s] = text.trim().split(":")
        return Number(m) * 60 + Number(s)
      }
      const ticks = Array.from(element.children)
        .map((tick) => ({ left: parseFloat((tick as HTMLElement).style.left), text: tick.textContent ?? "" }))
        .filter((tick) => Number.isFinite(tick.left) && /^\d+:\d\d(\.\d+)?$/.test(tick.text.trim()))
      if (ticks.length < 2) return 0
      return (ticks[1].left - ticks[0].left) / (clock(ticks[1].text) - clock(ticks[0].text))
    })
    expect(pxPerSec).toBeGreaterThan(0)
    const bounds = await ruler.boundingBox()
    expect(bounds).not.toBeNull()
    await ruler.click({ position: { x: seconds * pxPerSec, y: bounds!.height / 2 } })
    await expect.poll(() => this.linkedVideo().evaluate((element: HTMLVideoElement, time) =>
      element.seeking ? 1 : Math.abs(element.currentTime - time), seconds))
      .toBeLessThan(0.05)
  }

  /** Select and commit one translation through the eBible corpus picker. */
  async importEBibleCorpus(translationTitle: string): Promise<void> {
    await this.dismissSetupChecklist()
    await this.openImportDialog()

    const dialog = this.page.getByRole("dialog")
    const ebibleCard = dialog.getByRole("button", { name: /^eBible Corpus/i }).first()
    await expect(ebibleCard).toBeVisible({ timeout: 5_000 })
    await ebibleCard.click()

    const search = dialog.getByRole("textbox", { name: "Search eBible translations" })
    await expect(search).toBeEnabled({ timeout: 10_000 })
    await search.fill(translationTitle)

    const result = dialog.locator("button").filter({ hasText: translationTitle }).first()
    await expect(result).toBeVisible({ timeout: 5_000 })
    await result.click()

    const importButton = dialog.getByRole("button", { name: /^Import$/i }).last()
    await expect(importButton).toBeEnabled({ timeout: 5_000 })
    await importButton.click()
    await this.waitForImportSettled()
  }

  /**
   * Import through a specialized importer's own panel (Biblica, Macula,
   * Translation Notes …). These panels commit from their own Import button
   * instead of the shared preview/confirm boundary.
   *
   * `optionName` matches the landing card, e.g. /Biblica Study Bible Notes/i.
   */
  async importViaSpecializedPanel(
    optionName: RegExp,
    filePath: string | FilePayload,
    /**
     * Optional panel setup after the file is chosen and before Import —
     * assert or toggle importer options (e.g. Biblica sentence split).
     */
    configure?: (dialog: Locator) => Promise<void>,
  ): Promise<void> {
    await this.dismissSetupChecklist()
    await this.openImportDialog()

    const dialog = this.page.getByRole("dialog")
    const option = dialog.getByRole("button", { name: optionName }).first()
    await expect(option).toBeVisible({ timeout: 8_000 })
    await option.click()

    // Each specialized panel labels its picker after the format it accepts, so
    // scope to the panel's own file input rather than any input on the page.
    const chooseBtn = dialog.getByRole("button", { name: /^Choose .*file$/i }).first()
    await expect(chooseBtn).toBeVisible({ timeout: 5_000 })
    await chooseBtn.locator('input[type="file"]').setInputFiles(filePath)

    if (configure) await configure(dialog)

    const importBtn = dialog.getByRole("button", { name: /^Import$/i }).last()
    await expect(importBtn).toBeEnabled({ timeout: 5_000 })
    await importBtn.click()
    await this.waitForImportSettled()
  }

  /**
   * Start the same specialized import but stop at the panel, so a test can
   * assert what the panel says when the importer rejects the file. Returns the
   * open dialog.
   */
  async attemptImportViaSpecializedPanel(
    optionName: RegExp,
    filePath: string | FilePayload,
    configure?: (dialog: Locator) => Promise<void>,
  ): Promise<Locator> {
    await this.dismissSetupChecklist()
    await this.openImportDialog()

    const dialog = this.page.getByRole("dialog")
    const option = dialog.getByRole("button", { name: optionName }).first()
    await expect(option).toBeVisible({ timeout: 8_000 })
    await option.click()

    const chooseBtn = dialog.getByRole("button", { name: /^Choose .*file$/i }).first()
    await expect(chooseBtn).toBeVisible({ timeout: 5_000 })
    await chooseBtn.locator('input[type="file"]').setInputFiles(filePath)

    if (configure) await configure(dialog)

    const importBtn = dialog.getByRole("button", { name: /^Import$/i }).last()
    await expect(importBtn).toBeEnabled({ timeout: 5_000 })
    await importBtn.click()
    return dialog
  }

  /** AQU-244 auto-opens the "Project setup" checklist sheet once per fresh
   * project, and the modal sheet intercepts workspace clicks. Pre-mark it as
   * already-shown for this project, then dismiss it if it beat us to it. */
  private async dismissSetupChecklist(): Promise<void> {
    const projectId = this.page.url().match(/\/project\/([^/?#]+)/)?.[1]
    if (projectId) {
      await this.page.evaluate(
        (key) => localStorage.setItem(key, "1"),
        `aquilla.setupAutoShown.${decodeURIComponent(projectId)}`,
      )
    }
    const skipChecklist = this.page.getByRole("button", { name: /Skip for now/i })
    if (await skipChecklist.isVisible()) {
      await skipChecklist.click()
      await expect(skipChecklist).toBeHidden({ timeout: 5_000 })
    }
  }

  /** Shared import prologue: dismiss the setup checklist, open the
   * ImportDialog's Upload Files panel, and select `filePath`. */
  private async chooseImportFiles(
    filePath: string | FilePayload | string[] | FilePayload[],
    { media = false } = {},
  ): Promise<void> {
    await this.dismissSetupChecklist()
    // Open the ImportDialog — lands on the "landing" screen (card grid).
    // Use the card's accessible button name rather than a case-sensitive text
    // locator; the product label is "Upload files".
    const uploadCard = this.uploadFilesCard()
    await this.openImportDialog()
    // Navigate to the Upload Files panel by clicking its card.
    await uploadCard.click()
    // UploadPanel is now visible with a "Choose files" button.
    // Prefer the import dialog's file picker — cell audio upload inputs also
    // match a bare `input[type=file]:not([webkitdirectory])` once the editor
    // has hydrated, which trips Playwright's strict mode.
    const chooseFilesBtn = this.page.getByRole("button", { name: /Choose Files/i })
    await expect(chooseFilesBtn).toBeVisible({ timeout: 5_000 })
    if (media) {
      await expect(this.page.getByTestId("upload-media-disabled")).toBeHidden({ timeout: EDITOR_READY_TIMEOUT_MS })
    }
    await chooseFilesBtn.locator('input[type="file"]').setInputFiles(filePath)
  }

  /** Accessible name of the dialog still covering the workspace, so a stuck
   *  import names itself instead of timing out on a click the overlay ate. */
  private async openDialogAccessibleName(): Promise<string> {
    const dialog = this.modalDialogs().first()
    const labelled = (await dialog.getAttribute("aria-label").catch(() => null))?.trim()
    if (labelled) return labelled
    const title = (await dialog.locator('[data-slot="dialog-title"]').first().textContent().catch(() => null))?.trim()
    if (title) return title
    const heading = (await dialog.getByRole("heading").first().textContent().catch(() => null))?.trim()
    return heading || "dialog"
  }

  private async waitForImportSettled(): Promise<void> {
    // A hidden confirm button is only the transient "Uploading…" state, not a
    // success signal. Wait for the authoritative sidebar row, while surfacing
    // any import error immediately instead of timing out on an unrelated row.
    // A file row under an open dialog is not settled: the overlay still eats
    // the next click. If that overlay is still up when the wait ends, the
    // error names the dialog.
    const fileActions = this.page
      .locator("aside")
      .locator('button[aria-label="File actions"]')
      .first()
    const importError = this.page.getByText(/^Import failed:/i).first()
    const overlay = this.page.locator(
      '[data-slot="dialog-overlay"][data-open], [data-slot="alert-dialog-overlay"][data-open]',
    )
    let outcome = "pending"
    let blockedBy = ""
    try {
      await expect.poll(async () => {
        if (await importError.isVisible().catch(() => false)) {
          outcome = `error:${(await importError.textContent())?.trim() ?? "Import failed"}`
          return "settled"
        }
        const rowReady = await fileActions.isVisible().catch(() => false)
        const overlayOpen = rowReady && await overlay.first().isVisible().catch(() => false)
        if (rowReady && overlayOpen) {
          blockedBy = await this.openDialogAccessibleName()
          return "blocked"
        }
        if (rowReady) {
          outcome = "success"
          blockedBy = ""
          return "settled"
        }
        return "pending"
      }, { timeout: 30_000 }).toBe("settled")
    } catch (error) {
      if (blockedBy) throw new Error(`Import dialog still open: ${blockedBy}`)
      throw error
    }
    if (outcome.startsWith("error:")) throw new Error(outcome.slice("error:".length))
  }

  /** Re-import a colliding file through the safe identity-based update path. */
  async reimportFile(filePath: string): Promise<void> {
    await this.openImportDialog()
    await this.uploadFilesCard().click()
    const chooseFilesBtn = this.page.getByRole("button", { name: /Choose Files/i })
    await expect(chooseFilesBtn).toBeVisible({ timeout: 5_000 })
    await chooseFilesBtn.locator('input[type="file"]').setInputFiles(filePath)

    await expect(this.page.getByText(/re-import detected/i)).toBeVisible({ timeout: 10_000 })
    const update = this.page.getByRole("button", { name: "Update existing" }).first()
    await expect(update).toBeVisible()
    await update.click()
    await this.page.getByRole("button", { name: /^Continue$/i }).click()

    const confirm = this.page.getByRole("button", { name: /Confirm import/i })
    await expect(confirm).toBeVisible({ timeout: 10_000 })
    const reconciled = this.page.waitForResponse(
      (response) =>
        (response.url().endsWith("/import/reconcile") || response.url().endsWith("/revisions"))
        && response.request().method() === "POST",
      { timeout: 30_000 },
    )
    await confirm.click()
    const response = await reconciled
    if (!response.ok()) {
      throw new Error(`Re-import failed (${response.status()}): ${await response.text()}`)
    }
  }

  /** Sidebar Re-import → Update this file. The file was already chosen. */
  async sidebarReimportUpdate(filePath: string): Promise<void> {
    const row = this.page.locator('[data-showcase="sidebar.file"]').filter({ hasText: /genesis\.usfm/i }).first()
    await row.hover()
    await row.getByRole("button", { name: /^File actions$/i }).click()
    await this.page.getByRole("menuitem", { name: /^Re-import$/i }).click()

    const chooseFilesBtn = this.page.getByRole("button", { name: /Choose Files/i })
    await expect(chooseFilesBtn).toBeVisible({ timeout: 10_000 })
    await chooseFilesBtn.locator('input[type="file"]').setInputFiles(filePath)

    const update = this.page.getByRole("button", { name: /^Update this file$/i })
    await expect(update).toBeVisible({ timeout: 30_000 })
    const reconciled = this.page.waitForResponse(
      (response) =>
        (response.url().endsWith("/import/reconcile") || response.url().endsWith("/revisions"))
        && response.request().method() === "POST",
      { timeout: 30_000 },
    )
    await update.click()
    const response = await reconciled
    if (!response.ok()) {
      throw new Error(`Sidebar re-import failed (${response.status()}): ${await response.text()}`)
    }
    await expect(this.page.getByRole("button", { name: /^Update this file$/i })).toBeHidden({ timeout: 30_000 })
  }

  /** Index of the editor row whose source contains this text. */
  async cellIndexBySource(text: string): Promise<number> {
    // A restored row can render before its latest source text hydrates.
    // Wait for the requested source, rather than taking a one-time snapshot.
    await expect(
      this.cellRows().locator('[data-cell-type="source"]').filter({ hasText: text }).first(),
    ).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    const count = await this.cellRows().count()
    for (let index = 0; index < count; index += 1) {
      const source = await this.cellRow(index).locator('[data-cell-type="source"]').innerText()
      if (source.includes(text)) return index
    }
    throw new Error(`No source cell contains ${JSON.stringify(text)}`)
  }

  private uploadFilesCard(): Locator {
    return this.page.getByRole("button", { name: /^Upload files/i }).first()
  }

  async openImportDialog(): Promise<void> {
    const uploadCard = this.uploadFilesCard()
    const importButton = this.page
      .getByRole("button", { name: /^Import(?: a file)?$/i })
      .filter({ visible: true })
      .first()
    const moreButton = this.page.getByRole("banner")
      .getByRole("button", { name: /^More actions$/i })

    // Wait for cold project hydration before choosing the available surface.
    // An already-open dialog is also valid (for example, setup opened it).
    await expect(uploadCard.or(importButton).or(moreButton).first())
      .toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    // These immediate probes only select between the ready UI branches.
    if (await uploadCard.isVisible()) return

    if (await importButton.isVisible()) {
      await importButton.click()
    } else {
      await moreButton.click()
      await this.page.getByRole("menuitem", { name: /^Import$/i })
        .filter({ visible: true }).last().click()
    }

    // ImportDialog is lazy-loaded. isVisible() does not wait;
    // retrying clicks races the module load and can hit a modal overlay.
    await expect(uploadCard).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
  }

  /** Click a file row in the sidebar, identified by a substring of its name.
   * Anchored to the file rows themselves: sidebar chrome (e.g. the history
   * arrows) embeds the current file's name in its accessible labels, so a
   * bare role+name match inside <aside> can grab the wrong button. */
  async openFileBySubstring(nameSubstring: string): Promise<void> {
    const row = this.page
      .locator('aside [data-showcase="sidebar.file"]')
      .filter({ hasText: new RegExp(nameSubstring, "i") })
      .first()
    await expect(row).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    await row.click()
  }

  /** Wait for a named file to be present in the authoritative sidebar inventory. */
  async waitForFileInSidebar(nameSubstring: string): Promise<void> {
    await expect(
      this.page.locator("aside").getByText(nameSubstring, { exact: false }).first(),
    ).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
  }

  /** First-cell sparkle: Translate with AI, or Set up AI before the chooser. */
  private firstCellSparkle(): { row: Locator; sparkle: Locator } {
    const row = this.root.locator("[data-cell-id]").first()
    const sparkle = row
      .locator(
        "[data-tooltip*='Translate with AI'] button, [data-tooltip*='Set up AI'] button, " +
          "button[aria-label*='Translate with AI'], button[aria-label*='Set up AI']",
      )
      .first()
    return { row, sparkle }
  }

  private async revealAndClickSparkle(): Promise<string> {
    const { row, sparkle } = this.firstCellSparkle()
    await sparkle.scrollIntoViewIfNeeded()
    await row.hover()
    await expect(row.locator('[data-slot="cell-action-rail"]')).toHaveAttribute(
      "data-revealed",
      "true",
      { timeout: 5_000 },
    )
    await expect(sparkle).toBeVisible()
    await expect(sparkle).toBeEnabled({ timeout: 15_000 })
    const label = (await sparkle.getAttribute("aria-label")) ?? ""
    await row.hover()
    // The unrevealed rail wrapper intercepts Playwright's hit-test even after
    // data-revealed=true if idle-hide races the click. force skips that check;
    // the button is already asserted visible and enabled.
    await sparkle.click({ force: true })
    return label
  }

  /** Open the per-project Set up AI chooser from the first cell's sparkle. */
  async openAiSetupFromFirstCell(): Promise<Locator> {
    await this.revealAndClickSparkle()
    const dialog = this.page.getByRole("dialog", { name: /Set up AI/i })
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    return dialog
  }

  async confirmAiSetup(): Promise<void> {
    const dialog = this.page.getByRole("dialog", { name: /Set up AI/i })
    await dialog.getByRole("button", { name: /^Continue$/i }).click()
    await expect(dialog).toBeHidden()
  }

  /** Hover the first cell until the action rail reveals, then click sparkle.
   *  If this project still needs the Set up AI chooser, Continue with the
   *  default selection and click sparkle again to draft. */
  async clickSparkleOnFirstCell(): Promise<void> {
    const label = await this.revealAndClickSparkle()
    if (!label.includes("Set up AI")) return
    await this.confirmAiSetup()
    await this.revealAndClickSparkle()
  }

  /**
   * AQU-200: the rail keeps only the AI-generate group as direct buttons —
   * comments, history, TTS and footnote live behind a single `⋯`. (Record was
   * promoted back out by AQU-2287; Play for the line's recording by AQU-2401,
   * which put it in the left validation gutter beside the audio check — reach
   * it by its own `cell-audio-play-button` testid, not through here.) Reveal
   * the row's rail, open that overflow, and return the named action. The popup
   * is portalled to the body, so the returned locator is page-scoped, NOT
   * row-scoped: only one row's overflow is ever open.
   */
  async openRowAction(row: Locator, ariaLabel: string): Promise<Locator> {
    await row.scrollIntoViewIfNeeded()
    // A parked pointer can already be inside an idle-collapsed row. Leave it
    // before entering again so this is a fresh reveal gesture.
    await this.page.getByRole("banner").hover()
    await row.hover()
    const rail = row.locator('[data-slot="cell-action-rail"]')
    await expect(rail).toHaveAttribute("data-revealed", "true", { timeout: 5_000 })
    const overflow = rail.locator('[data-slot="cell-action-rail-overflow"]')
    await expect(overflow).toBeVisible({ timeout: 5_000 })
    // force for the same reason as the sparkle above: the unrevealed rail
    // wrapper can still intercept the hit-test if idle-hide races the click.
    await overflow.click({ force: true })
    const action = this.root.locator(`button[aria-label="${ariaLabel}"]`).first()
    await expect(action).toBeVisible({ timeout: 5_000 })
    return action
  }

  /** The branded recovery screen an ErrorBoundary shows after a render throw
   * (src/components/ErrorBoundary.tsx). The root and AppShell boundaries both
   * render it; the side-panel boundaries pass their own `fallback` instead, so
   * this never matches a panel that failed on its own. */
  private get crashScreen(): Locator {
    return this.page.locator('[data-slot="error-boundary-fallback"]').first()
  }

  /** Report a crashed editor as a crash. AQU-642 sat open for three months as
   * "all editor smokes fail at waitForEditor" because a render throw in the
   * cell grid is indistinguishable, from the locator's point of view, from a
   * slow route: the boundary swaps the grid for the recovery screen and
   * `[data-cell-id]` simply never appears. */
  private async failCrashedEditor(): Promise<never> {
    const screen = this.crashScreen
    const boundary = await screen.getAttribute("data-boundary")
    const heading = (await screen.locator("h3").first().textContent())?.trim()
    throw new Error(
      `Editor crashed at mount: the "${boundary ?? "unknown"}" ErrorBoundary is showing `
        + `("${heading ?? "no heading"}") in place of the cell grid, so no [data-cell-id] row `
        + "can ever appear. A component threw during render — re-run this spec with "
        + "`--trace on` and read the console entries at editor mount for the throw itself.",
    )
  }

  async waitForEditor(expectedCellId?: string): Promise<void> {
    // Seeded fixture ids are UUIDs, so they are safe in this quoted attribute
    // selector. Passing the expected id prevents a file navigation from being
    // satisfied by a stale row that belonged to the previously open file.
    const firstCell = expectedCellId
      ? this.root.locator(`[data-cell-id="${expectedCellId}"]`)
      : this.root.locator("[data-cell-id]").first()

    // Race the first row against the crash screen. Both branches resolve
    // rather than reject, so neither can win merely by timing out first, and
    // the whole wait stays bounded by the one EDITOR_READY_TIMEOUT_MS budget —
    // this is a better diagnosis of the same stall, not a shorter deadline.
    let rowFailure: unknown = null
    const ready = firstCell
      .waitFor({ state: "visible", timeout: EDITOR_READY_TIMEOUT_MS })
      .then(() => true, (error: unknown) => {
        rowFailure = error
        return false
      })
    const crashed = this.crashScreen
      .waitFor({ state: "visible", timeout: EDITOR_READY_TIMEOUT_MS })
      .then(() => true, () => false)

    const first = await Promise.race<"ready" | "no-row" | "crashed" | "no-crash">([
      ready.then((ok) => (ok ? "ready" : "no-row")),
      crashed.then((ok) => (ok ? "crashed" : "no-crash")),
    ])
    if (first === "crashed") await this.failCrashedEditor()
    if (first === "ready") return

    // The race was settled by a branch that only reports what did *not*
    // happen, so consult both before deciding which stall this is.
    if (await crashed) await this.failCrashedEditor()
    if (await ready) return
    // Only the locator's own deadline means "still hydrating". Anything else
    // (the page or context closed under the wait, a navigation) is the reason
    // the row never showed up, and the wait did not run its full budget, so
    // report that rather than a 30-second stall that never happened.
    if (rowFailure instanceof Error && rowFailure.name !== "TimeoutError") throw rowFailure
    throw new Error(
      `Editor never mounted: ${expectedCellId ? `[data-cell-id="${expectedCellId}"]` : "[data-cell-id]"} `
        + `was not visible within ${EDITOR_READY_TIMEOUT_MS} ms and the editor did not crash — `
        + "the route is still hydrating, or the cells request returned no rows.",
    )
  }

  async showFilesSidebar(): Promise<void> {
    const files = this.page.getByRole("button", { name: "Files", exact: true })
    await expect(files).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    // Media view selects Voices; ensure Files without toggling an open panel.
    if (await files.getAttribute("aria-pressed") !== "true") await files.click()
    await expect(files).toHaveAttribute("aria-pressed", "true")
  }

  /** The view switch's Text tab. AQU-2196's media view also has a Text PANEL
   * tab in its dock (`dock-tab-text`), with the same name. */
  viewTab(name: "Text" | "Media"): Locator {
    return this.page.getByRole("tab", { name, exact: true })
      .and(this.page.locator(':not([data-testid^="dock-tab-"])'))
  }

  async openTextView(): Promise<void> {
    const tab = this.viewTab("Text")
    await expect(tab).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    await tab.click()
    await expect(tab).toHaveAttribute("aria-selected", "true")
  }

  async openMediaView(): Promise<void> {
    const tab = this.viewTab("Media")
    await expect(tab).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    await tab.click()
    await expect(tab).toHaveAttribute("aria-selected", "true")
  }

  /** Every rendered editor row (built-in table or extension frame). */
  cellRows(): Locator {
    return this.root.locator("[data-cell-id]")
  }

  cellRow(index = 0): Locator {
    return this.root.locator("[data-cell-id]").nth(index)
  }

  /**
   * AQU-599: the always-visible badge on a row that carries an open thread
   * ("1 open comment — view comments"). The hover rail's comment button is
   * named only "1 open comment", so the "— view comments" tail is what tells
   * the two apart.
   */
  commentBadge(index = 0): Locator {
    return this.cellRow(index).getByRole("button", { name: /open comments? — view comments$/i })
  }

  private editableTarget(index: number): Locator {
    return this.targetColumn(index).locator(EDITABLE_TARGET_SELECTOR).first()
  }

  private targetColumn(index: number): Locator {
    return this.cellRow(index).locator('[data-cell-type="target"]').first()
  }

  private targetReadView(index: number): Locator {
    return this.targetColumn(index).locator("[data-target-read-view]").first()
  }

  /** The one surface that takes an activating click right now: the mounted
   * editor, or the read view while it accepts activation. The column renders
   * exactly one of the two. A read view is `aria-readonly` while an AI draft
   * is still saving (or another user holds the focus lock); a click there is
   * a no-op by design, so it is not a match and callers wait it out. */
  private activatableTarget(index: number): Locator {
    return this.targetColumn(index)
      .locator(`[data-target-read-view]:not([aria-readonly="true"]), ${EDITABLE_TARGET_SELECTOR}`)
      .filter({ visible: true })
      .first()
  }

  async activateTargetCell(index: number): Promise<Locator> {
    const row = this.cellRow(index)
    await row.scrollIntoViewIfNeeded()

    // Exactly ONE click, on whichever surface is activatable when the click
    // lands. Do not sample "editor or read view?" first and then act on the
    // answer: the app swaps the two on its own — the sparkle flow mounts and
    // focuses the editor when its draft's save settles — so the sampled read
    // view can be gone by the time it is clicked. The locator re-resolves on
    // every retry of this single action instead.
    //
    // One click also keeps first activation honest: a read-view click is the
    // user's one activation, and clicking the newly mounted editor again
    // would normalize IDML's caret through handleClick and hide
    // focus-placement regressions that only occur on first activation.
    await this.activatableTarget(index).click({ timeout: EDITOR_READY_TIMEOUT_MS })

    const target = this.editableTarget(index)
    await expect(target).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    await expect(target).toBeFocused({ timeout: EDITOR_READY_TIMEOUT_MS })
    return target
  }

  private async commitTargetCellEdit(
    index: number,
    text: string,
  ): Promise<{ writeMs: number; ackedAt: number }> {
    const isEventsPost = (url: string, method: string): boolean => {
      if (method !== "POST") return false
      try {
        return new URL(url).pathname.endsWith("/events")
      } catch {
        return false
      }
    }
    // Blurring commits immediately. Register waiters before the blur so a
    // fast local worker cannot complete the request first.
    const committed = this.page.waitForResponse((response) => {
      return response.ok() && isEventsPost(response.url(), response.request().method())
    }, { timeout: 20_000 })
    let requestAt = 0
    const requestSeen = this.page.waitForRequest((request) => {
      return isEventsPost(request.url(), request.method())
    }, { timeout: 20_000 }).then(() => {
      requestAt = Date.now()
    })
    const blurStarted = Date.now()
    await this.blurEditor()
    const response = await committed
    await requestSeen
    const ackedAt = Date.now()
    // Cell-write latency is request-sent → ack (the AQU-1005 seq-lock convoy
    // shows up here). Blur→ack also includes TipTap idle debounce and
    // Playwright protocol delay across many contexts — that is not the lock.
    const timing = response.request().timing()
    const timedRoundTrip =
      timing.responseEnd >= 0 && timing.requestStart >= 0
        ? Math.round(timing.responseEnd - timing.requestStart)
        : 0
    const writeMs = timedRoundTrip > 0
      ? timedRoundTrip
      : (requestAt > 0 ? ackedAt - requestAt : ackedAt - blurStarted)
    await expect(this.targetColumn(index)).toContainText(text, { timeout: 10_000 })
    return { writeMs, ackedAt }
  }

  /** Click into a cell, type text, blur. Persists on blur per editor design.
   *
   * Cell editable surface is either:
   * - a `<textarea>` (plain markdown / fallback path), or
   * - a TipTap `<EditorContent>` which renders as `.ProseMirror[contenteditable]`
   *   (NOT `.tiptap` — `.tiptap` is a className the user sets, not a default).
   *
   * `[contenteditable="true"]` covers any contenteditable target. Order matters
   * for `.first()`: list textarea first since plain cells are common and the
   * TipTap editor inside the row also has a few non-editable contenteditable
   * children we don't want to match. */
  async editCell(index: number, text: string): Promise<void> {
    await this.activateTargetCell(index)
    await this.page.keyboard.type(text)
    await this.commitTargetCellEdit(index, text)
  }

  /** Like `editCell`, but returns blur → `POST /events` ack timing. */
  async editCellMeasuringWrite(
    index: number,
    text: string,
  ): Promise<{ writeMs: number; ackedAt: number }> {
    await this.activateTargetCell(index)
    await this.page.keyboard.type(text)
    return this.commitTargetCellEdit(index, text)
  }

  /**
   * Reproduce the IDML pointer path from AQU-740: activate a tall empty target
   * from below its text line, type, click that same blank area again, and keep
   * typing. Both clicks must resolve to the real single-line caret.
   *
   * `expectedText` is what the cell should hold after the commit. It defaults
   * to the concatenated input, but AQU-758 sanitizes whitespace at entry
   * (doubled spaces collapse to one), so callers typing deliberate whitespace
   * runs must pass the sanitized result explicitly.
   */
  async editIdmlCellFromBlankArea(
    index: number,
    firstText: string,
    secondText: string,
    expectedText = `${firstText}${secondText}`,
  ): Promise<void> {
    const row = this.cellRow(index)
    await row.scrollIntoViewIfNeeded()
    const column = this.targetColumn(index)
    const initialBox = await column.boundingBox()
    expect(initialBox).not.toBeNull()
    expect(initialBox!.height).toBeGreaterThan(60)

    const blankPosition = {
      x: Math.max(4, initialBox!.width / 2),
      y: initialBox!.height - 4,
    }
    await column.click({ position: blankPosition })
    const target = this.editableTarget(index)
    await expect(target).toBeVisible({ timeout: 10_000 })
    await expect(target).toBeFocused({ timeout: 10_000 })
    await this.page.keyboard.type(firstText)

    const caretTop = async (): Promise<number> => target.evaluate((surface) => {
      const selection = surface.ownerDocument.getSelection()
      if (!selection || selection.rangeCount === 0) throw new Error("IDML caret is missing")
      const range = selection.getRangeAt(0)
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
      return rect.top
    })
    const textLineTop = await caretTop()

    const activeBox = await target.boundingBox()
    expect(activeBox).not.toBeNull()
    expect(activeBox!.height).toBeGreaterThan(60)
    await target.click({
      position: {
        x: Math.max(4, activeBox!.width / 2),
        y: activeBox!.height - 4,
      },
    })
    await expect(target).toBeFocused({ timeout: 10_000 })
    expect(Math.abs((await caretTop()) - textLineTop)).toBeLessThan(5)

    await this.page.keyboard.type(secondText)
    await this.commitTargetCellEdit(index, expectedText)
  }

  /**
   * Activate a populated IDML cell at an exact read-view text offset. This exercises
   * the read-view → ProseMirror remount boundary from a single real pointer
   * click; a second editor click would hide activation-placement regressions.
   */
  async editIdmlCellAtTextOffset(
    index: number,
    textOffset: number,
    insertedText: string,
    expectedText: string,
  ): Promise<void> {
    const row = this.cellRow(index)
    await row.scrollIntoViewIfNeeded()
    const readView = this.targetReadView(index)
    await expect(readView).toBeVisible({ timeout: 10_000 })

    const point = await readView.evaluate((element, offset) => {
      const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      let remaining = offset
      let node: Text | null = null
      let nodeOffset = 0
      while (walker.nextNode()) {
        const candidate = walker.currentNode as Text
        if (remaining <= candidate.data.length) {
          node = candidate
          nodeOffset = remaining
          break
        }
        remaining -= candidate.data.length
      }
      if (!node) throw new Error(`IDML slot has no text position at offset ${offset}`)
      const range = element.ownerDocument.createRange()
      range.setStart(node, nodeOffset)
      range.collapse(true)
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
      return { x: rect.left, y: rect.top + Math.max(1, rect.height / 2) }
    }, textOffset)

    await this.page.mouse.click(point.x, point.y)
    const target = this.editableTarget(index)
    await expect(target).toBeVisible({ timeout: 10_000 })
    await expect(target).toBeFocused({ timeout: 10_000 })
    await expect.poll(() => target.evaluate((surface) => {
      const editor = (surface as HTMLElement & {
        editor?: { state: { selection: { $from: { parentOffset: number } } } }
      }).editor
      return editor?.state.selection.$from.parentOffset ?? -1
    })).toBe(textOffset)

    await this.page.keyboard.type(insertedText)
    await this.commitTargetCellEdit(index, expectedText)
  }

  /**
   * An untranslated IDML cell is typed as one unstyled preview: the plain
   * editor, and a saved target whose words sit outside the source's style
   * runs. "Pass to style segments" puts a one-run cell's preview into that
   * run without a model call. Only a placed cell opens the protected slot
   * editor, so every slot-editing probe starts here.
   */
  async passIdmlPreviewToStyleSegments(index: number, expectedText: string): Promise<void> {
    const readView = this.targetReadView(index)
    await expect(readView).toBeVisible({ timeout: 10_000 })
    await expect(readView.locator("[data-idml-slot]")).toHaveCount(0)
    const placed = this.page.waitForResponse((response) => {
      if (response.request().method() !== "POST" || !response.ok()) return false
      try {
        return new URL(response.url()).pathname.endsWith("/events")
      } catch {
        return false
      }
    }, { timeout: 20_000 })
    await this.cellRow(index).getByTestId("pass-to-style-segments").click()
    await placed
    // Exact text: toHaveText collapses whitespace, and the run must hold
    // exactly what the preview held.
    await expect.poll(() => readView.locator('span[data-idml-slot="0"]')
      .evaluate((element) => element.textContent)).toBe(expectedText)
    await expect(this.cellRow(index).getByTestId("pass-to-style-segments")).toHaveCount(0)
  }

  /**
   * AQU-740: Backspace a placed IDML target down to nothing. Deleting a slot's
   * final character used to let the browser drop the emptied slot span, which
   * the round-trip guard refused — the character stuck and the "protected
   * formatting" banner appeared. `base` is the placed slot text the caret
   * lands after; it and the typed draft are both deleted. Escape then saves
   * the emptied cell, which reads as untranslated again, with every protected
   * anchor intact.
   */
  async deleteIdmlDraftToEmpty(
    index: number,
    base: string,
    draft: string,
    expectedSlotCount: number,
  ): Promise<void> {
    const target = await this.activateTargetCell(index)
    // Character-style IDs are structural metadata, not translator-facing UI.
    // Native title attributes used to show a distracting raw InDesign tooltip
    // whenever the pointer rested over an active slot.
    await expect(target.locator(".idml-style-boundary[title]")).toHaveCount(0)
    await expect(target.locator("span[data-idml-slot][data-idml-character-style]"))
      .toHaveCount(expectedSlotCount)
    await this.page.keyboard.type(draft)
    await expect(target).toContainText(`${base}${draft}`)

    for (let press = 0; press < base.length + draft.length; press += 1) {
      await this.page.keyboard.press("Backspace")
    }
    await this.expectEmptyIdmlTarget(target)
    // The protected anchors must survive the emptied draft.
    await expect(target.locator("span[data-idml-slot]")).toHaveCount(expectedSlotCount)
    await expect(
      this.page.getByText(/This edit would remove protected InDesign formatting/i),
    ).toHaveCount(0)
    const emptied = this.page.waitForResponse((response) => {
      if (response.request().method() !== "POST" || !response.ok()) return false
      try {
        return new URL(response.url()).pathname.endsWith("/events")
      } catch {
        return false
      }
    }, { timeout: 20_000 })
    await this.page.keyboard.press("Escape")
    await emptied
    await expect(target).toBeHidden()
  }

  /**
   * AQU-810: type into an IDML target through a real IME composition session.
   * The raw keydown (keyCode 229) plus CDP `Input.imeSetComposition` drive
   * Chromium's actual IME pipeline — the same compositionstart/update and
   * non-cancelable `insertCompositionText` beforeinput sequence a macOS
   * Japanese or Devanagari input method produces — and `Input.insertText`
   * commits the candidate. The committed text must land exactly once: the
   * regression echoed every intermediate update and left the raw romaji
   * keystrokes between the copies. `base` is the placed slot text the caret
   * lands after. Ends as it started (draft backspaced away, Escape), so later
   * assertions on the cell still hold.
   */
  /**
   * An emptied IDML target is not textually blank in the DOM: the slot holding
   * the caret renders a zero-width-space caret anchor (AQU-810) so the browser
   * can keep the caret — and IME compositions — inside the span. The anchor is
   * decoration-only and never committed, so "empty" means no text beyond it.
   */
  private async expectEmptyIdmlTarget(target: Locator): Promise<void> {
    await expect.poll(() => target.evaluate((element) =>
      (element.textContent ?? "").replace(/\u200b/g, ""))).toBe("")
  }

  async composeIdmlImeDraft(
    index: number,
    base: string,
    compositionUpdates: string[],
    committedText: string,
  ): Promise<void> {
    const target = await this.activateTargetCell(index)
    const slot = target.locator('span[data-idml-slot="0"]')
    const session = await this.page.context().newCDPSession(this.page)
    try {
      // The keystroke that starts a composition reaches the page as a plain
      // keydown with keyCode 229 and isComposing still false — the exact
      // shape that used to leak a literal "k" into the slot.
      await session.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: compositionUpdates[0] ?? "k",
        code: "KeyK",
        windowsVirtualKeyCode: 229,
        nativeVirtualKeyCode: 229,
      })
      for (const update of compositionUpdates) {
        await session.send("Input.imeSetComposition", {
          text: update,
          selectionStart: update.length,
          selectionEnd: update.length,
        })
        // Real IME keystrokes arrive at human cadence, so ProseMirror's
        // batched mutation reads keep pace with the browser's composition
        // node. CDP can outrun them, which no keyboard can — wait for the
        // editor state to absorb each update before sending the next.
        await expect.poll(() => target.evaluate((el) => {
          const editor = (el as HTMLElement & { editor?: { state: { doc: { textContent: string } } } }).editor
          return (editor?.state.doc.textContent ?? "").replace(/\u200b/g, "")
        })).toBe(`${base}${update}`)
      }
      await session.send("Input.insertText", { text: committedText })
    } finally {
      await session.detach()
    }
    await expect.poll(() => slot.evaluate((element) => element.textContent))
      .toBe(`${base}${committedText}`)

    for (let press = 0; press < committedText.length; press += 1) {
      await this.page.keyboard.press("Backspace")
    }
    await expect.poll(() => slot.evaluate((element) =>
      (element.textContent ?? "").replace(/\u200b/g, ""))).toBe(base)
    await this.page.keyboard.press("Escape")
    await expect(target).toBeHidden()
  }

  /**
   * AQU-740: Option/Ctrl+Backspace at the end of a trailing space must remove
   * that space and its adjacent word in one operation, not require one press
   * for whitespace and another for the word.
   */
  async deleteIdmlWordPastTrailingSpace(index: number, base: string): Promise<void> {
    const target = await this.activateTargetCell(index)
    await this.page.keyboard.type(" alpha beta ")
    const slot = target.locator('span[data-idml-slot="0"]')
    await expect.poll(() => slot.evaluate((element) => element.textContent))
      .toBe(`${base} alpha beta `)

    await this.page.keyboard.press("Alt+Backspace")
    await expect.poll(() => slot.evaluate((element) => element.textContent))
      .toBe(`${base} alpha `)

    // Back to the placed text, so Escape has no change to save.
    for (let press = 0; press < " alpha ".length; press += 1) {
      await this.page.keyboard.press("Backspace")
    }
    await expect(target).toHaveText(base)
    await this.page.keyboard.press("Escape")
    await expect(target).toBeHidden()
  }

  /**
   * AQU-740: the cheap read view and ProseMirror must count a rendered <br>
   * identically. Commit two lines, click after the final character on line two,
   * and prove the next character appends instead of landing one position early.
   */
  async verifyIdmlMultilineReentry(index: number, base: string): Promise<void> {
    let target = await this.activateTargetCell(index)
    await this.page.keyboard.type("abc")
    await this.page.keyboard.press("Enter")
    await this.page.keyboard.type("xyz")
    const multilineCommitted = this.page.waitForResponse((response) => {
      if (response.request().method() !== "POST" || !response.ok()) return false
      try {
        return new URL(response.url()).pathname.endsWith("/events")
      } catch {
        return false
      }
    }, { timeout: 20_000 })
    await this.blurEditor()
    await multilineCommitted

    const readView = this.targetReadView(index)
    await expect(readView).toBeVisible({ timeout: 10_000 })
    const slot = readView.locator('span[data-idml-slot="0"]')
    await expect(slot.locator("br")).toHaveCount(1)
    await expect(slot).toHaveText(`${base}abcxyz`)
    // A raw mouse click needs the line on screen; Playwright only scrolls for
    // its own locator clicks.
    await slot.scrollIntoViewIfNeeded()
    const point = await slot.evaluate((element) => {
      const lastLine = element.lastChild
      if (!lastLine || lastLine.nodeType !== Node.TEXT_NODE) {
        throw new Error("IDML second line text node is missing")
      }
      const range = element.ownerDocument.createRange()
      range.setStart(lastLine, lastLine.textContent?.length ?? 0)
      range.collapse(true)
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
      return { x: rect.left, y: rect.top + Math.max(1, rect.height / 2) }
    })

    await this.page.mouse.click(point.x, point.y)
    target = this.editableTarget(index)
    await expect(target).toBeVisible({ timeout: 10_000 })
    await expect(target).toBeFocused({ timeout: 10_000 })
    await expect.poll(() => target.evaluate((surface) => {
      const editor = (surface as HTMLElement & {
        editor?: { state: { selection: { $from: { parentOffset: number } } } }
      }).editor
      return editor?.state.selection.$from.parentOffset ?? -1
    })).toBe(base.length + 7)

    await this.page.keyboard.type("q")
    await expect(target.locator('span[data-idml-slot="0"]')).toHaveText(`${base}abcxyzq`)

    // a, b, c, break, x, y, z, q — back to the placed text, saved, so this
    // probe leaves the cell as it found it.
    for (let press = 0; press < 8; press += 1) {
      await this.page.keyboard.press("Backspace")
    }
    await expect(target.locator('span[data-idml-slot="0"]')).toHaveText(base)
    await this.commitTargetCellEdit(index, base)
    await expect(target).toBeHidden()
  }

  /**
   * AQU-740: a line break typed at the end of an IDML slot must keep a caret
   * line box. Without the synthetic trailing-break compensation the empty last
   * line had no height and the browser parked the visible cursor back at the
   * cell's first line. Types a draft with a break, asserts the compensation
   * and the extra line box, then deletes the draft back so the cell ends
   * exactly as it started (its placed `base` text, no commit).
   */
  async verifyIdmlTrailingBreakCaret(index: number, base: string): Promise<void> {
    const target = await this.activateTargetCell(index)
    await this.page.keyboard.type("xy")
    await expect(target).toContainText("xy")
    const paragraphHeight = () => target.evaluate((element) => {
      const paragraph = element.querySelector("p")
      if (!paragraph) throw new Error("IDML paragraph missing")
      return paragraph.getBoundingClientRect().height
    })
    const heightBefore = await paragraphHeight()

    await this.page.keyboard.press("Enter")
    await expect(target.locator(".idml-trailing-break")).toHaveCount(1)
    // The empty new line must own real height — that is the caret's line box.
    await expect.poll(paragraphHeight).toBeGreaterThan(heightBefore * 1.5)

    // The next character lands after the break and retires the compensation.
    await this.page.keyboard.type("z")
    await expect(target.locator(".idml-trailing-break")).toHaveCount(0)

    // x, y, break, z — four presses back to the placed text.
    for (let press = 0; press < 4; press += 1) {
      await this.page.keyboard.press("Backspace")
    }
    await expect(target).toHaveText(base)
    await expect(
      this.page.getByText(/This edit would remove protected InDesign formatting/i),
    ).toHaveCount(0)
    await this.page.keyboard.press("Escape")
    await expect(target).toBeHidden()
  }

  /** Replace the complete target value, then wait for its authoritative commit. */
  async replaceCell(index: number, text: string): Promise<void> {
    await this.replaceCellMeasuringCommit(index, text)
  }

  /** `replaceCell`, returning the wall-clock milliseconds from the committing
   * blur to the server's authoritative `/events` acknowledgement.
   *
   * Activation and typing are deliberately outside the measurement: the number
   * the production timing probe (AQU-1024) asserts on is the write round-trip,
   * not how long Playwright took to focus a cell. */
  async replaceCellMeasuringCommit(index: number, text: string): Promise<number> {
    const target = await this.activateTargetCell(index)
    await target.fill(text)
    const startedAt = Date.now()
    await this.commitTargetCellEdit(index, text)
    return Date.now() - startedAt
  }

  async readCell(index: number): Promise<string> {
    return (await this.cellRow(index).textContent()) ?? ""
  }

  /** The per-cell validation toggle. `aria-pressed="true"` means the current
   * user is one of the cell's active validators. */
  validationToggle(index: number): Locator {
    // Scoped to the validation column: since AQU-2260 the health ribbon is a
    // button too ("100% assurance · human validated") and comes first in the row.
    return this.cellRow(index).getByTestId("validation-gutter").getByRole("button", { name: /Validate|Validated/i }).first()
  }

  /** Assert the current user has validated this cell (green self-validated). */
  async expectSelfValidated(index: number): Promise<void> {
    const row = this.cellRow(index)
    // CellActionRail children are opacity:0 until hover/focus — reveal first.
    await row.hover()
    await expect(this.validationToggle(index)).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 })
  }

  /** Tick a row's selection checkbox, which opens the bottom selection bar. */
  async selectRow(index: number): Promise<void> {
    const toggle = this.cellRow(index).getByRole("checkbox", { name: /^Select cell/ })
    await toggle.click()
    await expect(this.cellRow(index).getByRole("checkbox", { name: /^Selected cell/ })).toBeVisible()
  }

  /** The selection bar's "Validate text cells" — bulk-validates the selected rows.
   *  Its name carries the eligible count ("Validate text cells 2"). */
  async validateSelection(): Promise<void> {
    await this.page.getByRole("button", { name: /^Validate text cells \d+$/ }).click()
  }

  /** Remove the current user's validation and wait for the row state to settle. */
  async unvalidateCell(index: number): Promise<void> {
    const row = this.cellRow(index)
    const validationButton = this.validationToggle(index)
    await row.hover()
    await expect(validationButton).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 })
    await validationButton.click()

    const removeButton = this.root.getByRole("button", {
      name: "Remove your validation",
      exact: true,
    })
    await expect(removeButton).toBeVisible({ timeout: 8_000 })
    // The validation popover is hover-aware. Moving the pointer from the
    // trigger to its portalled content can close and remount the content while
    // Playwright is checking pointer stability. Keep the pointer on the
    // trigger and activate the real focused button from the keyboard instead.
    await removeButton.focus()
    await this.page.keyboard.press("Enter")
    await expect(validationButton).toHaveAttribute("aria-pressed", "false", { timeout: 15_000 })
  }

  /** Validate a cell and assert the emerald indicator appears.
   *
   * The health button uses Base UI's Popover with openOnHover — hover events
   * fire before the click's trigger-press, which can open the popover instead
   * of firing emitValidationChange(). We work around this by:
   *   1. Focusing the button (no hover side-effects)
   *   2. Pressing Space (fires trigger-press without a preceding hover)
   * This routes through the `details.reason === "keyboard"` branch (same
   * effect as trigger-press for EditorTable's handleOpenChange). */
  async validateCell(index: number): Promise<void> {
    const row = this.cellRow(index)
    // Hover the row first to reveal the CellActionRail (its children have
    // opacity: 0 when not hovered/focused, which makes them invisible to
    // Playwright's toBeVisible() check).
    await row.hover()
    const validationButton = row.getByTestId("validation-gutter").getByRole("button", { name: /Validate|Validated/i }).first()
    await expect(validationButton).toBeVisible({ timeout: 10_000 })
    // After validation, the validation button reports the current user's
    // validation through aria-pressed. This is a server-round-trip
    // (IDB → sync-worker → D1 → push back). Check ARIA state instead of CSS
    // because the CellActionRail might have opacity:0 if focus moved away.
    // Retry the keyboard press under full-suite load; occasionally the first
    // focus/Space pair races with the hover-triggered popover and is ignored.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if ((await validationButton.getAttribute("aria-pressed")) === "true") return
      await row.hover()
      await validationButton.focus()
      await this.page.keyboard.press("Space")
      try {
        await expect(validationButton).toHaveAttribute("aria-pressed", "true", { timeout: 5_000 })
        return
      } catch (err) {
        if (attempt === 2) throw err
      }
    }
  }

  /** Open the workspace header ⋯ overflow menu (project-scoped actions). */
  async openHeaderOverflowMenu(): Promise<void> {
    const moreBtn = this.page.getByRole("button", { name: /^More actions$/i })
    await expect(moreBtn).toBeVisible({ timeout: 10_000 })
    await moreBtn.click()
  }

  /** Open the chapter-row File options ⋯ menu (file-scoped actions). */
  async openFileOverflowMenu(): Promise<void> {
    const fileOptionsBtn = this.page.getByRole("button", { name: /^File options$/i })
    await expect(fileOptionsBtn).toBeVisible({ timeout: 10_000 })
    await fileOptionsBtn.click()
  }

  /** Editor settings live in the file options overflow menu. */
  async openViewSettingsMenu(): Promise<void> {
    await this.openFileOverflowMenu()
    await this.page.getByRole("menuitem", { name: /Editor settings/i }).click()
  }

  /** Confirm a draft for every empty cell in the current file. */
  async draftAllEmptyCells(): Promise<void> {
    await this.openFileOverflowMenu()
    await this.page.getByRole("menuitem", { name: /Draft all \(review required\)/i }).click()
    const dialog = this.page.getByRole("dialog", { name: "Draft this file", exact: true })
    await expect(dialog).toBeVisible({ timeout: 5_000 })
    await dialog.getByRole("checkbox", { name: /empty cells$/ }).check()
    await dialog.getByRole("button", { name: "Draft", exact: true }).click()
  }

  /** Export lives in the file options overflow menu. */
  async openExportDialog(): Promise<void> {
    await this.openFileOverflowMenu()
    await this.page.getByRole("menuitem", { name: /^Export$/i }).click()
  }

  /** AQU-656: download the exact imported blob (not translation-injected USFM). */
  async clickDownloadOriginal(): Promise<void> {
    await this.openFileOverflowMenu()
    await this.page.getByRole("menuitem", { name: /^Download original$/i }).click()
  }

  /** First editor row whose source column contains `sourceSubstring`. */
  async cellIndexWithSource(sourceSubstring: string): Promise<number> {
    const rows = this.root.locator("[data-cell-id]")
    await expect.poll(async () => {
      const n = await rows.count()
      for (let i = 0; i < n; i++) {
        const text = await rows.nth(i).locator('[data-cell-type="source"]').innerText()
        if (text.includes(sourceSubstring)) return i
      }
      return -1
    }, { timeout: EDITOR_READY_TIMEOUT_MS }).not.toBe(-1)
    const n = await rows.count()
    for (let i = 0; i < n; i++) {
      const text = await rows.nth(i).locator('[data-cell-type="source"]').innerText()
      if (text.includes(sourceSubstring)) return i
    }
    throw new Error(`No cell whose source contains "${sourceSubstring}"`)
  }

  /**
   * Expand the ExportDialog's "Export to another format" section (collapsed
   * by default when the file has a native round-trip download). No-op when
   * already open (e.g. file types without a native format).
   */
  async openExportFormatsSection(): Promise<void> {
    const dialog = this.page.getByRole("dialog")
    const details = dialog
      .locator("details", { has: this.page.getByText("Export to another format") })
      .first()
    await expect(details).toBeVisible({ timeout: 5_000 })
    if ((await details.getAttribute("open")) == null) {
      await details.locator("summary").first().click()
    }
  }

  /** Next unfinished lives in the file options overflow menu. */
  async jumpNextUnfinished(): Promise<void> {
    await this.openFileOverflowMenu()
    await this.page.getByRole("menuitem", { name: /Next unfinished/i }).click()
  }

  /** Read the currently active target cell's text (empty string if untranslated). */
  async readTargetText(index: number): Promise<string> {
    return ((await this.targetColumn(index).textContent()) ?? "").trim()
  }

  /** The mounted rich-text editor for a target cell (absent while the row
   * shows its read view). TipTap mirrors read-only into
   * `contenteditable="false"`, so this is the observable for "another user
   * holds the focus lock" while the editor stays mounted. */
  targetEditor(index: number): Locator {
    return this.editableTarget(index)
  }

  /** True when the target column is currently blocked by another user's
   * focus lock: either the mounted editor went `contenteditable="false"` or
   * the read view carries `aria-readonly="true"`. */
  async isTargetLockedByOther(index: number): Promise<boolean> {
    const column = this.targetColumn(index)
    const blocked = column.locator(
      '.ProseMirror[contenteditable="false"], [data-target-read-view][aria-readonly="true"]',
    )
    return (await blocked.count()) > 0
  }

  /** Replace the text of an ALREADY active editor in place (no blur, no
   * commit wait) — the idle debounce commits it. Callers pace themselves on
   * the resulting `POST /events` request. */
  async replaceActiveTargetText(index: number, text: string): Promise<void> {
    const target = this.editableTarget(index)
    await expect(target).toBeVisible({ timeout: EDITOR_READY_TIMEOUT_MS })
    await target.fill(text)
  }

  /** Keyboard cell navigation from an ACTIVE editor: Tab steps to the next
   * cell, Shift+Tab to the previous one. Leaving the cell commits it. Waits
   * for the destination's editor to take focus. */
  async tabFromTargetCell(index: number, direction: "next" | "previous"): Promise<Locator> {
    await expect(this.editableTarget(index)).toBeFocused({ timeout: EDITOR_READY_TIMEOUT_MS })
    await this.page.keyboard.press(direction === "next" ? "Tab" : "Shift+Tab")
    const destination = this.editableTarget(direction === "next" ? index + 1 : index - 1)
    await expect(destination).toBeFocused({ timeout: EDITOR_READY_TIMEOUT_MS })
    return destination
  }

  /** Leave the active editor by clicking the source metadata lane. Unlike editCell this
   * does not wait for a commit — the value may already be committed by the
   * idle debounce, in which case blur only releases the focus lock. */
  async blurEditor(): Promise<void> {
    // The sidebar's center can land on Comments and navigate away. The source
    // metadata lane has inert padding and keeps the current editor mounted.
    // `root`: the extension editor renders the same lane inside its frame.
    await this.root.getByTestId("source-context-line")
      .filter({ visible: true }).first().click({ position: { x: 1, y: 1 } })
  }

  /** Open the per-cell "Edit history" drawer through the action overflow. */
  async openHistoryDrawer(index: number): Promise<void> {
    const button = await this.openRowAction(this.cellRow(index), "Edit history")
    await button.click()
    await expect(this.page.getByRole("heading", { name: /^Edit history/ })).toBeVisible()
  }

  /** The history drawer's Retry control, shown when a history load failed. */
  historyRetryButton(): Locator {
    return this.page.getByRole("button", { name: "Retry", exact: true })
  }

  /** A history-drawer revision card whose shown (terminal) value is `text`. */
  historyEntry(text: string): Locator {
    return this.page.locator("ol > li").filter({ hasText: text })
  }

  /** A history card flagged "bumped by a concurrent edit" (stale branch)
   * showing `text`. */
  bumpedHistoryEntry(text: string): Locator {
    return this.historyEntry(text).filter({ hasText: "bumped by a concurrent edit" })
  }

  /** "Promote to current" → Confirm on the bumped card showing `text`. The
   * promoted value is emitted as a new commit chained on the current head. */
  async promoteBumpedHistoryEntry(text: string): Promise<void> {
    const entry = this.bumpedHistoryEntry(text)
    await expect(entry).toHaveCount(1)
    await entry.getByRole("button", { name: "Promote to current" }).click()
    await entry.getByRole("button", { name: "Confirm" }).click()
  }

  /**
   * AQU-602 / AQU-1601: the lane switcher is the TARGET language tag in the
   * editor's column header (`data-testid="lane-switcher"`). A maintainer sees
   * it at one lane. The trigger carries `data-active-lane="<tag>"` (default
   * lane is `""`). Opening it reveals `data-testid="lane-option-<tag>"` items.
   */
  laneSwitcher(): Locator {
    return this.page.getByTestId("lane-switcher")
  }

  /**
   * Switch the active target lane by its tag. Since AQU-1594 a project's first
   * target lane is tagged with its language ("fr"; "Swahili" on a project from
   * `seedProjectWithFile`), not `""`. Read the tag with `readActiveLane()`
   * before switching away if the spec needs to come back to it.
   */
  async switchLane(tag: string): Promise<void> {
    await expect(this.laneSwitcher()).toBeVisible({ timeout: 10_000 })
    await this.laneSwitcher().click()
    const option = this.page.getByTestId(`lane-option-${tag}`)
    await option.click()
    await expect(this.laneSwitcher()).toHaveAttribute("data-active-lane", tag, { timeout: 5_000 })
  }

  /** Read the currently active lane's tag (`""` = default) off the switcher. */
  async readActiveLane(): Promise<string> {
    await expect(this.laneSwitcher()).toBeVisible({ timeout: 10_000 })
    return (await this.laneSwitcher().getAttribute("data-active-lane")) ?? ""
  }
}
