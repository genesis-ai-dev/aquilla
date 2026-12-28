import { test, type Locator, type Page } from "@playwright/test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Showcase, type ClickMark, type Target } from "../helpers/showcase"
import { TAKE } from "../../../scripts/tutorials/brand"
import { auditScreenLeaks } from "../../../scripts/tutorials/quality"
import { tutorialById, type TutorialDef, type TutorialId } from "./catalog"
import { hashText, lookOf, steadyScreen } from "./look"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
/** Where scripts/tutorials/voice.ts keeps each line's recording. */
const VOICE_INDEX = path.resolve(__dirname, "../../../.video-staging/tutorials/voice/voice.json")

/** Mirrors M_PROJECT_ID in auth-worker/src/routes/marketing-seed.ts. */
const DEMO_PROJECT = "demo-john"

/** Calm breath after each line so ESL learners can read captions and absorb the UI step. */
const BREATH_MS = 750

/** Tutorials are filmed at TAKE's size and the composer enlarges the take to
 * fill the frame (scripts/tutorials/compose.ts). Asking for more pixels from
 * the browser (a device scale factor of 1.5, a 1920-wide video) does not
 * help: Playwright's recorder takes the screencast at CSS pixels and draws it
 * in the corner of the bigger canvas, unscaled. */
const VIEWPORT = { width: TAKE.width, height: TAKE.height }

/** What a test stack shows that a viewer should not see: the environment tag
 * ("LOCAL DEV" / "LOCAL BETA") and the build stamp in VersionBadge.tsx.
 * Hidden, not removed, so nothing shifts in layout. */
const HIDE_TEST_STACK = '[data-slot="version-tag"],[data-testid="environment-tag"]{visibility:hidden !important}'

export interface LineMark {
  key: string
  text: string
  /** ms since the take started when the line begins. */
  t: number
  /** How long the take held for it: its voice's length, or a reading-speed
   * guess when the line has no voice yet. */
  ms: number
  voiced: boolean
}

interface VoiceIndex {
  lines: Record<string, { file: string; durationMs: number }>
}

function loadVoice(): VoiceIndex["lines"] {
  if (!existsSync(VOICE_INDEX)) return {}
  return (JSON.parse(readFileSync(VOICE_INDEX, "utf-8")) as VoiceIndex).lines
}

/** About 2.2 words a second, matching our calmer ESL-friendly voice pace, for a line not said yet. */
export function guessSpokenMs(text: string): number {
  const words = text.trim().split(/\s+/).length
  return Math.round(700 + (words / 2.2) * 1000)
}

/**
 * One tutorial video's take. `say()` is the script: each line is held for as
 * long as its voice lasts, so what is on screen is what is being said, and
 * the screen is read as text for the video's look. The camera and the cursor
 * are the Showcase's (`show`); the app is driven with the e2e page objects, so
 * a tutorial clicks what a test clicks.
 */
export interface SayBeat {
  /** Exact spoken audio duration (ms) of the current line (excluding trailing breath). */
  readonly speechMs: number
  /** Wait until `fraction` (0..1) of the current line's speech has elapsed, so
   * multi-step cursor glides and menu clicks land in sync with the narrator. */
  at(fraction: number): Promise<void>
  /** Calm fixed dwell (ms) so a newly opened popup menu or state is readable. */
  pause(ms: number): Promise<void>
}

export class Tutorial {
  readonly page: Page
  readonly show: Showcase
  readonly def: TutorialDef
  private readonly voice = loadVoice()
  private readonly lines: LineMark[] = []
  private readonly screens: string[] = []
  private readonly rawScreens: { key: string; text: string }[] = []
  private readonly startedAt = Date.now()

  constructor(page: Page, def: TutorialDef) {
    this.page = page
    this.def = def
    this.show = new Showcase(page, {
      persona: "tutorial",
      feature: def.id,
      title: def.title,
      cta: "Aquilla. Translators, lifted.",
      mode: "doc",
      overlay: "pointer",
    })
  }

  /**
   * Say one of the video's lines (catalog.ts) and hold while it is said.
   * `during` receives a `SayBeat` synced to this line's exact voice duration:
   * use `beat.at(0.5)` to pace a second click or menu choice right when the
   * narrator reaches that clause.
   */
  async say(
    key: string,
    during?: (beat: SayBeat) => Promise<void>,
    opts: { breathMs?: number } = {},
  ): Promise<void> {
    const text = this.def.lines[key]
    if (!text) throw new Error(`tutorial ${this.def.id}: no line "${key}" in catalog.ts`)
    const spoken = this.voice[hashText(text)]
    const breathMs = opts.breathMs ?? BREATH_MS
    const speechMs = spoken?.durationMs ?? guessSpokenMs(text)
    const ms = speechMs + breathMs
    // The app's screen is its #root; a page that is not the app (the help
    // site) is read whole.
    const app = this.page.locator("#root")
    const screen = (await app.count()) > 0 ? app : this.page.locator("body")
    const rawSnapshot = await screen.ariaSnapshot()
    this.rawScreens.push({ key, text: rawSnapshot })
    this.screens.push(steadyScreen(rawSnapshot))
    const lineStartedAt = Date.now()
    this.lines.push({ key, text, t: lineStartedAt - this.startedAt, ms, voiced: Boolean(spoken) })
    const held = this.show.caption(text, { holdMs: ms })
    if (!during) return held
    const beat: SayBeat = {
      speechMs,
      at: async (fraction: number) => {
        const clamped = Math.max(0, Math.min(1, fraction))
        const remaining = Math.round(speechMs * clamped) - (Date.now() - lineStartedAt)
        if (remaining > 0) await this.page.waitForTimeout(remaining)
      },
      pause: async (dwellMs: number) => {
        if (dwellMs > 0) await this.page.waitForTimeout(dwellMs)
      },
    }
    // Let both finish, so a failed action does not leave the caption half held.
    const [hold, action] = await Promise.allSettled([held, during(beat)])
    if (action.status === "rejected") throw action.reason
    if (hold.status === "rejected") throw hold.reason
  }

  /** Lead the eye to something without clicking it. */
  async point(target: Target | Locator): Promise<void> {
    await this.show.point(target)
  }

  /** Move in smoothly on something, hold while `during` runs, and ease back out. */
  async closeUp(target: Target | Locator, during: () => Promise<void>, scale = 1.35): Promise<void> {
    await this.show.zoomTo(target, { scale })
    try {
      await during()
    } finally {
      await this.show.zoomReset()
    }
  }

  /** @param videoPath where Playwright leaves this take's recording. */
  async finish(verified: boolean, preludeMs: number, videoPath: string): Promise<void> {
    const said = new Set(this.lines.map((line) => line.key))
    const unsaid = Object.keys(this.def.lines).filter((key) => !said.has(key))
    const leaks = auditScreenLeaks(this.rawScreens)
    const clicks: readonly ClickMark[] = this.show.getClicks()
    await this.show.save(verified && unsaid.length === 0, {
      tutorial: {
        id: this.def.id,
        audience: this.def.audience,
        // The recording starts when the page opens; the take starts after the
        // sign-in. The composer cuts this much off the front.
        preludeMs,
        // Where Playwright writes this take's recording, from the output folder.
        video: path.relative(path.resolve(__dirname, "../output"), videoPath),
        lines: this.lines,
        clicks,
        leaks,
        unsaid,
        look: lookOf(this.screens),
        voiced: this.lines.length > 0 && this.lines.every((line) => line.voiced),
      },
    })
    // Each line's screen as the look read it, beside the storyboard: when a
    // look changes, a diff of this file between two runs says what changed.
    writeFileSync(
      path.resolve(__dirname, `../output/tutorial__${this.def.id}.screens.txt`),
      this.lines.map((line, index) => `=== ${line.key} ===\n${this.screens[index]}`).join("\n\n") + "\n",
    )
    // Only when the body finished: its own error says more than this one.
    if (verified && unsaid.length > 0) {
      throw new Error(`tutorial ${this.def.id}: never said ${unsaid.join(", ")}. Say every line in catalog.ts or remove it.`)
    }
  }
}

/**
 * Define a tutorial video. The body drives the app and says the video's
 * lines; it must end having shown what the video promises, with an `expect`.
 *
 * Unlike the older showcase takes, a tutorial that cannot finish fails: a
 * video that stops half way is not published, and the last good film stays up.
 */
export interface TutorialOptions {
  /** Gets the project ready before the take starts (recordings, say). Not filmed. */
  setup?: (page: Page) => Promise<void>
}

export function tutorial(id: TutorialId, body: (t: Tutorial) => Promise<void>, options: TutorialOptions = {}): void {
  const def = tutorialById(id)
  // `video` cannot be set inside a describe group, so this is the file's own:
  // each tutorial is a spec file of its own, and the other takes keep the
  // config's frame.
  test.use({ viewport: VIEWPORT, video: { mode: "on", size: VIEWPORT } })
  test(`Tutorial · ${def.title}`, async ({ page, baseURL }, testInfo) => {
    const pageOpenedAt = Date.now()
    test.setTimeout(180_000)

    // Persist the test-stack hiding style across any full-page navigations
    // (such as `startOn(...)` in admin tutorials or opening other routes).
    await page.addInitScript((css: string) => {
      const inject = () => {
        if (document.getElementById("__tutorial_hide_test_stack")) return
        const style = document.createElement("style")
        style.id = "__tutorial_hide_test_stack"
        style.textContent = css
        ;(document.head ?? document.documentElement)?.appendChild(style)
      }
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", inject, { once: true })
      } else {
        inject()
      }
    }, HIDE_TEST_STACK)

    // The curated demo project, seeded again at each sign-in
    // (auth-worker/src/routes/marketing-seed.ts), so every video starts from
    // the same verses whatever ran before it.
    await page.context().addCookies([{ name: "aq_hint", value: "1", url: baseURL ?? "http://127.0.0.1:6173" }])
    await page.goto("/__marketing/login")
    await page.waitForURL(new RegExp(`/project/${DEMO_PROJECT}`), { timeout: 45_000 })
    const editor = page.locator('[data-showcase="editor.source"]').first()
    // A project with one file opens it by itself. With two (the tutorial demo
    // has John 1 and Mark) the editor waits for a pick: every video starts on
    // John 1, as it would for a person who had opened it.
    const opened = await editor.waitFor({ state: "visible", timeout: 8_000 }).then(() => true, () => false)
    if (!opened) {
      await page.locator('[data-showcase="sidebar.file"]').filter({ hasText: "John 1" }).first().click()
      await editor.waitFor({ state: "visible", timeout: 30_000 })
    }
    await page.addStyleTag({ content: HIDE_TEST_STACK })

    // The rename suggestion for the demo's Bible book is not what any video
    // is about; it comes a moment after the editor does, if at all.
    const rename = page.getByText(/apply friendly names\?/)
    if (await rename.waitFor({ state: "visible", timeout: 4_000 }).then(() => true, () => false)) {
      await page.getByRole("button", { name: "Dismiss" }).filter({ visible: true }).first().click()
      await rename.waitFor({ state: "hidden" })
    }

    await options.setup?.(page)
    await page.addStyleTag({ content: HIDE_TEST_STACK })

    const t = new Tutorial(page, def)
    const preludeMs = Date.now() - pageOpenedAt
    let verified = false
    try {
      await body(t)
      verified = true
    } finally {
      // Playwright moves the recording here when the page closes.
      await t.finish(verified, preludeMs, testInfo.outputPath("video.webm"))
    }
  })
}
