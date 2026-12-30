import { type Locator, type Page } from "@playwright/test"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUTPUT_DIR = path.resolve(__dirname, "../output")

export interface ChapterMark {
  /** ms since the take started */
  t: number
  title: string
  subtitle?: string
}
export interface CaptionMark {
  t: number
  text: string
}
export interface ClickMark {
  /** ms since the take started, captured when the visual ripple fires */
  t: number
  kind: "click" | "point"
}

export interface ShowcaseOpts {
  /** Persona slug from docs/distribution/PERSONAS.md, e.g. "p1-field-translator". */
  persona: string
  /** The feature/value the take showcases, e.g. "consistency-guardrails". */
  feature: string
  /** Human title for the assembled video. */
  title: string
  /** One-line value proposition rendered as the closing card. */
  cta: string
  /**
   * Editorial profile, recorded in the storyboard so the assembler can pick
   * pacing + framing:
   *  - "doc"   → clarity-first: programmatic cursor, zoom-into-click, slow
   *               captioned steps. The default when you use cursor()/zoom().
   *  - "promo" → amaze-first: fast cuts, big claims (the trailer pipeline).
   * Defaults to "promo" to preserve existing takes.
   */
  mode?: "doc" | "promo"
  /**
   * What the take draws over the app:
   *  - "full" (default) → brand bug, chapter lower-thirds, burned-in captions
   *    and the cursor. A take that stands alone as raw footage.
   *  - "pointer" → the cursor and click ripple only. For tutorial videos
   *    (docs/TUTORIAL-VIDEOS.md), whose title sits in the frame around the app
   *    and whose lines are the voice and a captions track, not pixels.
   */
  overlay?: "full" | "pointer"
}

/** A cursor/zoom target: a CSS selector or Playwright locator (resolved to its
 * centre), or a point. */
export type Target = string | Locator | { x: number; y: number }

function isLocator(target: Target): target is Locator {
  return typeof target === "object" && "boundingBox" in target
}

/**
 * Showcase driver — wraps a Playwright Page to produce *legible marketing
 * footage* of the real app, plus a machine-readable storyboard that the
 * assembler (scripts/assemble-showcase.ts) turns into announce / docs / market
 * cuts with title cards and (optionally) ElevenLabs voiceover.
 *
 * What it does:
 *  - `chapter()` paints an on-screen lower-third so the recording is
 *    self-narrating even before any VO is added, and logs a chapter mark.
 *  - `caption()` shows a subtitle line — this doubles as the VO script,
 *    aligned to a timestamp so narration lands on the right action.
 *  - `beat()` is a deliberate pause so a human viewer can register what just
 *    happened (slowMo handles per-action pacing; beats handle "let it land").
 *  - `save()` writes the storyboard JSON next to the recorded video.
 *
 * Everything it overlays is removed from the DOM before `save()` so it never
 * interferes with assertions and only ever lives inside the video frame.
 */
export class Showcase {
  private readonly page: Page
  private readonly opts: ShowcaseOpts
  private readonly startedAt = Date.now()
  private readonly chapters: ChapterMark[] = []
  private readonly captions: CaptionMark[] = []
  private readonly clicks: ClickMark[] = []
  private overlayReady = false
  private zoomed = false

  constructor(page: Page, opts: ShowcaseOpts) {
    this.page = page
    this.opts = opts
  }

  private now(): number {
    return Date.now() - this.startedAt
  }

  /** Inject the caption/lower-third overlay layer + a persistent brand bug. */
  private async ensureOverlay(): Promise<void> {
    // A take that goes to another page (a tutorial that opens the help site)
    // loses the layer with the page: put it in again there.
    if (this.overlayReady && (await this.page.locator("#__showcase_layer").count()) > 0) return
    await this.page.addStyleTag({
      content: `
        #__showcase_layer{position:fixed;inset:0;z-index:2147483647;pointer-events:none;font-family:Inter,system-ui,sans-serif}
        #__showcase_chapter{position:absolute;left:48px;bottom:64px;max-width:62%;
          background:linear-gradient(90deg,rgba(12,16,24,.92),rgba(12,16,24,.72));
          color:#f6f8fc;padding:18px 24px;border-radius:14px;border-left:4px solid #6aa9ff;
          box-shadow:0 12px 40px rgba(0,0,0,.45);opacity:0;transform:translateY(12px);
          transition:opacity .35s ease,transform .35s ease}
        #__showcase_chapter.on{opacity:1;transform:translateY(0)}
        #__showcase_chapter .t{font-size:26px;font-weight:700;letter-spacing:-.01em}
        #__showcase_chapter .s{font-size:17px;opacity:.82;margin-top:4px;font-weight:500}
        #__showcase_caption{position:absolute;left:50%;bottom:32px;transform:translateX(-50%);
          max-width:80%;text-align:center;background:rgba(12,16,24,.82);color:#fff;
          padding:10px 20px;border-radius:999px;font-size:18px;font-weight:600;
          opacity:0;transition:opacity .25s ease}
        #__showcase_caption.on{opacity:1}
        #__showcase_bug{position:absolute;right:28px;top:24px;color:#fff;opacity:.85;
          font-size:15px;font-weight:700;letter-spacing:.04em;
          text-shadow:0 1px 6px rgba(0,0,0,.6)}
        #__showcase_cursor{position:absolute;left:0;top:0;width:30px;height:30px;
          transform:translate(-120px,-120px);
          transition:transform .7s cubic-bezier(.22,.61,.36,1);
          will-change:transform;filter:drop-shadow(0 3px 7px rgba(0,0,0,.5))}
        #__showcase_ring{position:absolute;left:0;top:0;width:26px;height:26px;border-radius:999px;
          border:3px solid #6aa9ff;opacity:0;
          transform:translate(-50%,-50%) scale(.3)}
        #__showcase_ring.pulse{animation:__sc_ring .55s ease-out}
        @keyframes __sc_ring{
          0%{opacity:.85;transform:translate(-50%,-50%) scale(.3)}
          100%{opacity:0;transform:translate(-50%,-50%) scale(2.6)}}
      `,
    })
    if (this.opts.overlay === "pointer") {
      await this.page.addStyleTag({
        content: "#__showcase_bug,#__showcase_chapter,#__showcase_caption{display:none}",
      })
    }
    await this.page.evaluate(() => {
      const layer = document.createElement("div")
      layer.id = "__showcase_layer"
      // Cursor tip sits at the element's translate origin (~3,3 inside the SVG).
      layer.innerHTML = `
        <div id="__showcase_bug">AQUILLA</div>
        <div id="__showcase_ring"></div>
        <div id="__showcase_cursor">
          <svg viewBox="0 0 24 24" width="30" height="30">
            <path d="M3 2 L3 20 L8 15 L11.5 22 L14.5 20.5 L11 13.5 L18 13.5 Z"
              fill="#fff" stroke="#0c1018" stroke-width="1.4" stroke-linejoin="round"/>
          </svg>
        </div>
        <div id="__showcase_chapter"><div class="t"></div><div class="s"></div></div>
        <div id="__showcase_caption"></div>`
      document.body.appendChild(layer)
    })
    this.overlayReady = true
  }

  /** Title-card / lower-third moment. Stays on screen until the next chapter. */
  async chapter(title: string, subtitle?: string): Promise<void> {
    await this.ensureOverlay()
    this.chapters.push({ t: this.now(), title, subtitle })
    await this.page.evaluate(
      ([t, s]) => {
        const el = document.getElementById("__showcase_chapter")
        if (!el) return
        ;(el.querySelector(".t") as HTMLElement).textContent = t
        ;(el.querySelector(".s") as HTMLElement).textContent = s ?? ""
        el.classList.add("on")
      },
      [title, subtitle ?? ""],
    )
    await this.page.waitForTimeout(900)
  }

  /** Subtitle line — doubles as the timestamped VO script. `holdMs` replaces
   * the reading-speed hold, for a line whose voice has a known length. */
  async caption(text: string, { holdMs }: { holdMs?: number } = {}): Promise<void> {
    await this.ensureOverlay()
    this.captions.push({ t: this.now(), text })
    await this.page.evaluate((tx) => {
      const el = document.getElementById("__showcase_caption")
      if (!el) return
      el.textContent = tx
      el.classList.add("on")
    }, text)
    // Hold long enough to read (~3 wps + base).
    await this.page.waitForTimeout(holdMs ?? Math.min(5000, 700 + text.length * 45))
    await this.page.evaluate(() => document.getElementById("__showcase_caption")?.classList.remove("on"))
  }

  /** Let the last action land on screen. */
  async beat(ms = 800): Promise<void> {
    await this.page.waitForTimeout(ms)
  }

  // ───────────────────────── documentation toolkit ─────────────────────────
  // A programmatic cursor + zoom-into-click so doc takes read clearly: the
  // viewer's eye is led to the exact control, the click is punctuated, and the
  // region of interest is magnified — all as overlay/visual-only transforms
  // that never touch assertions and are stripped in save().

  /**
   * Resolve a target string to a CSS selector. A leading "@" addresses a
   * readable showcase label, i.e. `@sidebar.file` → `[data-showcase="sidebar.file"]`
   * (see docs/distribution/SHOWCASE-LABELS.md). Anything else is a raw selector.
   * This is what lets a doc script read like directions — `click("@sidebar.file")`
   * lands on a real, addressable list item rather than a guessed coordinate.
   */
  private toSelector(target: string): string {
    return target.startsWith("@") ? `[data-showcase="${target.slice(1)}"]` : target
  }

  /** Smoothly scroll any scrollable ancestor (dropdown menu, dialog body, or
   * page) when `locator` is clipped outside that container or outside the
   * viewport, so no cursor glide or click ever happens off-screen. */
  private async ensureInView(locator: Locator): Promise<void> {
    if (this.zoomed) return
    const scrolled = await locator
      .evaluate((el) => {
        const margin = 36
        let didScroll = false
        // 1. Scroll any scrollable ancestor (Radix dropdown menu, dialog body, etc.).
        let parent = el.parentElement
        while (parent && parent !== document.body && parent !== document.documentElement) {
          const style = getComputedStyle(parent)
          const scrollableY =
            (style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay") &&
            parent.scrollHeight > parent.clientHeight + 2
          if (scrollableY) {
            const er = el.getBoundingClientRect()
            const pr = parent.getBoundingClientRect()
            if (er.top < pr.top + 20 || er.bottom > pr.bottom - 20) {
              const delta = er.top + er.height / 2 - (pr.top + pr.height / 2)
              parent.scrollTo({ top: parent.scrollTop + delta, behavior: "smooth" })
              didScroll = true
            }
          }
          parent = parent.parentElement
        }
        // 2. Also scroll the window/nearest scroll container if outside viewport.
        const er = el.getBoundingClientRect()
        if (!didScroll && (er.top < margin || er.bottom > window.innerHeight - margin)) {
          el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" })
          didScroll = true
        }
        return didScroll
      })
      .catch(() => false)
    if (scrolled) {
      await this.page.waitForTimeout(480)
    }
  }

  /** Centre of a selector (Playwright box, so it reflects any active zoom). */
  private async resolvePoint(target: Target): Promise<{ x: number; y: number }> {
    if (typeof target !== "string" && !isLocator(target)) return target
    const locator = isLocator(target) ? target : this.page.locator(this.toSelector(target)).first()
    // Bounded: boundingBox() alone waits for the whole test timeout on a
    // target that never appears, and the take then fails without saying where.
    await locator.waitFor({ state: "visible", timeout: 10_000 })
    await this.ensureInView(locator)
    const box = await locator.boundingBox()
    if (!box) throw new Error(`showcase: cursor target not visible: ${String(target)}`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }

  /** Glide the on-screen cursor to a target. Lower-level; prefer point()/click(). */
  async cursorTo(target: Target, { ms = 700 }: { ms?: number } = {}): Promise<void> {
    await this.ensureOverlay()
    const { x, y } = await this.resolvePoint(target)
    await this.page.evaluate(
      ([x, y, ms]) => {
        const c = document.getElementById("__showcase_cursor")
        if (!c) return
        c.style.transition = `transform ${ms}ms cubic-bezier(.22,.61,.36,1)`
        c.style.transform = `translate(${x - 3}px, ${y - 3}px)`
      },
      [x, y, ms] as const,
    )
    await this.page.waitForTimeout(ms + 120)
  }

  /** Returns recorded click/point timestamps (ms since the take started). */
  getClicks(): readonly ClickMark[] {
    return this.clicks
  }

  /** Pulse a click ripple at a screen point and log its timestamp (non-blocking
   * so the visual cue, audible click SFX, and actual UI click land simultaneously). */
  private async fireRipple(pt: { x: number; y: number }, kind: ClickMark["kind"] = "click"): Promise<void> {
    this.clicks.push({ t: this.now(), kind })
    await this.page.evaluate(
      ([x, y]) => {
        const r = document.getElementById("__showcase_ring")
        if (!r) return
        r.style.left = `${x}px`
        r.style.top = `${y}px`
        r.classList.remove("pulse")
        void r.offsetWidth // force reflow so the animation re-fires
        r.classList.add("pulse")
      },
      [pt.x, pt.y] as const,
    )
  }

  /** Lead the eye: glide the cursor smoothly to a target without pulsing a click ring.
   * When `hover` is true, also moves the real pointer onto the target so
   * hover-revealed controls (like row `•••` menus) appear as the cursor arrives. */
  async point(
    target: Target,
    { ms = 720, hover = false }: { ms?: number; hover?: boolean } = {},
  ): Promise<void> {
    const pt = await this.resolvePoint(target)
    await this.cursorTo(pt, { ms })
    if (hover) {
      await this.page.mouse.move(pt.x, pt.y)
      await this.page.waitForTimeout(180)
    }
  }

  /** Glide smoothly to a target, hover briefly so the viewer sees the control
   * highlighted (longer inside popup menus / dropdowns), then fire the visual
   * click ring, audible click mark, and real click simultaneously. */
  async click(
    target: Target,
    {
      ms = 720,
      real = true,
      button = "left",
      menu = false,
      hoverMs,
      settleMs = 280,
    }: {
      ms?: number
      real?: boolean
      button?: "left" | "right"
      /** Set true for popup menu items, dropdown options, or nested icons so the
       * menu stays readable and the highlighted item holds briefly before clicking. */
      menu?: boolean
      hoverMs?: number
      settleMs?: number
    } = {},
  ): Promise<void> {
    const pt = await this.resolvePoint(target)
    await this.cursorTo(pt, { ms })
    // Move the real mouse onto the target so CSS hover highlight & tooltips show.
    await this.page.mouse.move(pt.x, pt.y)
    const dwell = hoverMs ?? (menu ? 360 : 200)
    if (dwell > 0) await this.page.waitForTimeout(dwell)
    await this.fireRipple(pt, "click")
    if (!real) return
    if (isLocator(target)) await target.click({ button })
    else if (typeof target === "string") await this.page.locator(this.toSelector(target)).first().click({ button })
    else await this.page.mouse.click(pt.x, pt.y, { button })
    if (settleMs > 0) await this.page.waitForTimeout(settleMs)
  }

  /** Magnify the app smoothly around a target (visual emphasis on #root only —
   * the overlay stays crisp). Locks viewport overflow while zoomed so CSS
   * scaling never creates scrollbars or causes left/right scroll jumps. */
  async zoomTo(
    target: Target,
    { scale = 1.3, ms = 950, wait = true }: { scale?: number; ms?: number; wait?: boolean } = {},
  ): Promise<void> {
    await this.ensureOverlay()
    if (this.zoomed) await this.zoomReset({ ms: 400 })
    const pt = await this.resolvePoint(target)
    await this.page.evaluate(
      ([x, y, scale, ms]) => {
        const root = document.getElementById("root")
        if (!root) return
        document.documentElement.style.overflow = "hidden"
        document.body.style.overflow = "hidden"
        const rb = root.getBoundingClientRect()
        const ox = Math.max(0, Math.min(rb.width, x - rb.left))
        const oy = Math.max(0, Math.min(rb.height, y - rb.top))
        root.style.transition = `transform ${ms}ms cubic-bezier(0.25,0.1,0.25,1)`
        root.style.transformOrigin = `${ox}px ${oy}px`
        root.style.transform = `scale(${scale})`
      },
      [pt.x, pt.y, scale, ms] as const,
    )
    this.zoomed = true
    if (wait) await this.page.waitForTimeout(ms + 80)
  }

  /** Ease the app smoothly back to 1×. */
  async zoomReset({ ms = 850, wait = true }: { ms?: number; wait?: boolean } = {}): Promise<void> {
    if (!this.zoomed) return
    await this.page.evaluate((ms) => {
      const root = document.getElementById("root")
      if (!root) return
      root.style.transition = `transform ${ms}ms cubic-bezier(0.25,0.1,0.25,1)`
      root.style.transform = "none"
    }, ms)
    this.zoomed = false
    if (wait) {
      await this.page.waitForTimeout(ms + 60)
      await this.page.evaluate(() => {
        document.documentElement.style.overflow = ""
        document.body.style.overflow = ""
      })
    }
  }

  /** Strip the overlay and persist the storyboard contract for assembly.
   *
   * @param verified whether the take's value/money moment actually rendered
   *   (asserted by the spec). When false the storyboard is a partial cut —
   *   the assembler/human must not ship it as a value claim.
   * @param extra fields a wrapper adds to the storyboard (a tutorial's lines
   *   and look). */
  async save(verified = true, extra: Record<string, unknown> = {}): Promise<string> {
    // Capture the take's end timestamp *before* tearing down zoom/overlay so
    // the composed video never shows an abrupt snap-back frame on exit.
    const durationMs = this.now()
    // Clear any zoom transform so the DOM is pristine for post-take assertions.
    await this.page
      .evaluate(() => {
        document.documentElement.style.overflow = ""
        document.body.style.overflow = ""
        const root = document.getElementById("root")
        if (root) {
          root.style.transform = ""
          root.style.transformOrigin = ""
          root.style.transition = ""
        }
      })
      .catch(() => {})
    this.zoomed = false
    if (this.overlayReady) {
      await this.page.evaluate(() => document.getElementById("__showcase_layer")?.remove())
    }
    mkdirSync(OUTPUT_DIR, { recursive: true })
    const slug = `${this.opts.persona}__${this.opts.feature}`
    const file = path.join(OUTPUT_DIR, `${slug}.storyboard.json`)
    writeFileSync(
      file,
      JSON.stringify(
        {
          slug,
          persona: this.opts.persona,
          feature: this.opts.feature,
          title: this.opts.title,
          cta: this.opts.cta,
          mode: this.opts.mode ?? "promo",
          verified,
          durationMs,
          chapters: this.chapters,
          captions: this.captions,
          clicks: this.clicks,
          generatedAt: new Date().toISOString(),
          ...extra,
        },
        null,
        2,
      ),
    )
    return file
  }
}
