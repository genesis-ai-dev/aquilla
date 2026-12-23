// AQU-2664 (board 74, Sam Nov 19: "good to go"): a timeline track's header
// controls, in Logic's order — the joined M | S pair, a horizontal volume
// fader, and ≈ (Even out) as a real button the same size as M and S.
//
// - M and S are PERSONAL (audibility.ts, kept in this browser per file): M
//   silences the track for you; S plays only the soloed tracks. A track's own M
//   stays as it was while another is soloed.
// - The fader is SHARED and exported (track-volume.ts, `file.track.set`
//   `volumeDb`), on the one fader scale (fader-scale.ts, shared with AQU-2668: Logic's
//   taper, +6 dB down to −∞, which silences the track). It moves the mixer's track gain live, one frame at a time, and
//   writes once when the drag ends; arrow keys write after a 400 ms pause. So a
//   slow device draws and plays smoothly and the outbox sees one write.
// - ≈ opens the Even out window on this track. Grey until the track is evened,
//   blue when it is. Question 129: takes too quiet to bring all the way up are
//   normal, so they don't change it; the window says so quietly.
//
// Sizes and colours are board 74's (`lg_btn`, `lg_fader` in even_out.py); the
// `--lg-*` tokens live in index.css for both themes.

import { EqualApproximately } from "lucide-react"
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from "react"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n/I18nProvider"
import { FADER_MAX_DB, FADER_TICKS, faderDb, faderPos, formatDbValue, parseDbValue } from "@/lib/audio/fader-scale"
import { TRACK_VOLUME_FLOOR_DB, clampTrackVolumeDb } from "@/lib/audio/track-volume-store"

/** One button's box: 20×18, a 1px border, the letter 11px bold. On a touch screen it
 *  is drawn the same but takes taps 8px above and below it too (never sideways:
 *  M and S touch). */
const BOX = "relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2 pointer-coarse:after:content-[''] inline-flex h-[18px] w-5 shrink-0 items-center justify-center border p-0 text-[11px] leading-none font-bold outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
const OFF = "border-[var(--lg-btn-bd)] bg-[var(--lg-btn)] text-[var(--lg-ink)]"
const LIT = {
  m: "relative z-[2] border-[var(--lg-m)] bg-[var(--lg-m)] text-[var(--lg-m-ink)]",
  s: "relative z-[2] border-[var(--lg-s)] bg-[var(--lg-s)] text-[var(--lg-s-ink)]",
  ev: "border-[var(--lg-ev)] bg-[var(--lg-ev)] text-[var(--lg-ev-ink)]",
} as const

/** The row is a drag handle and a click target; a control's own press is not. */
const keep = (e: SyntheticEvent) => e.stopPropagation()

export function MuteSoloPair({ name, testKey, muted, soloed, onMute, onSolo, muteOnly = false }: {
  name: string
  /** Names the buttons for tests: `tl-mute-<key>`, `tl-solo-<key>`. */
  testKey: string
  muted: boolean
  soloed: boolean
  onMute(): void
  onSolo(): void
  /** The collapsed gutter strip: M alone. */
  muteOnly?: boolean
}) {
  const t = useT()
  return (
    <span role="group" aria-label={t("editor.mix.group")} className="inline-flex shrink-0">
      <button
        type="button"
        data-testid={`tl-mute-${testKey}`}
        aria-pressed={muted}
        aria-label={t("editor.mix.mute", { name })}
        title={t("editor.mix.muteTitle")}
        onPointerDown={keep}
        onClick={(e) => { keep(e); onMute() }}
        className={cn(BOX, muteOnly ? "rounded-[4px]" : "rounded-l-[4px]", muted ? LIT.m : cn("relative z-[1]", OFF))}
      >
        {t("editor.mix.muteLetter")}
      </button>
      {muteOnly ? null : (
        <button
          type="button"
          data-testid={`tl-solo-${testKey}`}
          aria-pressed={soloed}
          aria-label={t("editor.mix.solo", { name })}
          title={t("editor.mix.soloTitle")}
          onPointerDown={keep}
          onClick={(e) => { keep(e); onSolo() }}
          className={cn(BOX, "-ml-px rounded-r-[4px]", soloed ? LIT.s : cn("relative z-[1]", OFF))}
        >
          {t("editor.mix.soloLetter")}
        </button>
      )}
    </span>
  )
}

export type EvenState = "none" | "full"

export function EvenOutButton({ testKey, state, onClick }: { testKey: string; state: EvenState; onClick(): void }) {
  const t = useT()
  const label = state === "full" ? t("editor.mix.evenFull") : t("editor.mix.evenOff")
  return (
    <button
      type="button"
      data-testid={`tl-even-${testKey}`}
      data-even={state}
      aria-pressed={state !== "none"}
      aria-label={label}
      title={label}
      onPointerDown={keep}
      onClick={(e) => { keep(e); onClick() }}
      className={cn(BOX, "rounded-[4px]", state === "full" ? LIT.ev : OFF)}
    >
      <EqualApproximately className="size-[13px]" strokeWidth={2.6} aria-hidden />
    </button>
  )
}

/** The fader is 64px across; its thumb 10px, so it travels 54px. */
const FADER_W = 64
const THUMB_W = 10
const TRAVEL = FADER_W - THUMB_W
/** How far a press must travel before it is a drag, px. */
const DRAG_SLOP = 3
/** The arrow keys' lowest finite step: the scale's lowest stop. */
const KEY_FLOOR_DB = -60
/** The ticks drawn on this small fader: +6, 0, −6, −20, −40, −∞. */
const DRAWN_TICKS = FADER_TICKS.filter((tick) => [6, 0, -6, -20, -40, -Infinity].includes(tick.db))
/** Arrow keys write this long after the last press. */
const KEY_SAVE_MS = 400

export function TrackFader({ name, testKey, db, onLive, onCommit, disabled = false }: {
  name: string
  testKey: string
  /** The saved volume, dB. */
  db: number
  /** Every drawn change, for the mixer (no write). */
  onLive(db: number): void
  /** The value to save (once per drag, typed value, Option-click or key pause). */
  onCommit(db: number): void
  /** Not this person's to change: drawn, never moved. */
  disabled?: boolean
}) {
  const t = useT()
  // What was drawn here, and the saved value it was drawn over: a saved value
  // from anywhere (this write coming back, another person, an Undo) takes
  // over from it.
  const [drawn, setDrawn] = useState<{ over: number; v: number } | null>(null)
  // Evidence pass, Nov 27: and once the saved value moves, what was drawn is
  // done with, so an Undo that takes the saved value back to where a drag
  // began shows that value, not the drag drawn over it.
  const [savedSeen, setSavedSeen] = useState(db)
  if (!Object.is(savedSeen, db)) {
    setSavedSeen(db)
    if (drawn) setDrawn(null)
  }
  const local = drawn && drawn.over === db ? drawn.v : null
  const setLocal = (v: number) => setDrawn({ over: db, v })
  const [dragging, setDragging] = useState(false)
  const [hover, setHover] = useState(false)
  const [typing, setTyping] = useState(false)
  const frame = useRef<number | null>(null)
  const pending = useRef<number | null>(null)
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typedRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => {
    if (frame.current != null) cancelAnimationFrame(frame.current)
    if (keyTimer.current) clearTimeout(keyTimer.current)
  }, [])
  useEffect(() => {
    if (typing) typedRef.current?.select()
  }, [typing])

  const shown = local ?? db
  const x = faderPos(shown) * TRAVEL

  // Review S4: a drag moves the level by how far the pointer travels from
  // where it was pressed, and only once it has travelled DRAG_SLOP px. A
  // click, or the first click of a double-click, moves and writes nothing;
  // an off-centre grab of the thumb doesn't jump the level.
  const press = useRef<{ x: number; pos: number; moved: boolean } | null>(null)
  const dbFrom = (clientX: number) => {
    const p = press.current!
    return clampTrackVolumeDb(faderDb(p.pos + (clientX - p.x) / TRAVEL))
  }
  const draw = (next: number) => {
    pending.current = next
    if (frame.current != null) return
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      const v = pending.current
      if (v == null) return
      setLocal(v)
      onLive(v)
    })
  }
  const commit = (next: number) => {
    const v = clampTrackVolumeDb(next)
    setLocal(v)
    onLive(v)
    onCommit(v)
  }

  const onPointerDown = (e: PointerEvent<HTMLSpanElement>) => {
    keep(e)
    if (disabled || e.button !== 0) return
    if (e.altKey) {
      commit(0)
      return
    }
    e.currentTarget.setPointerCapture?.(e.pointerId)
    press.current = { x: e.clientX, pos: faderPos(shown), moved: false }
    setDragging(true)
  }
  const onPointerMove = (e: PointerEvent<HTMLSpanElement>) => {
    const p = press.current
    if (!dragging || !p) return
    if (!p.moved && Math.abs(e.clientX - p.x) < DRAG_SLOP) return
    p.moved = true
    draw(dbFrom(e.clientX))
  }
  const onPointerUp = (e: PointerEvent<HTMLSpanElement>) => {
    const p = press.current
    if (!dragging || !p) return
    setDragging(false)
    if (frame.current != null) cancelAnimationFrame(frame.current)
    frame.current = null
    pending.current = null
    const moved = p.moved || Math.abs(e.clientX - p.x) >= DRAG_SLOP
    const v = moved ? dbFrom(e.clientX) : null
    press.current = null
    if (v != null) commit(v)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (disabled) return
    const step = e.shiftKey ? 3 : 0.5
    let next: number | null = null
    // Under −60 dB (the scale's lowest stop) is −∞, and up from −∞ is −60.
    if (e.key === "ArrowUp" || e.key === "ArrowRight") next = shown === -Infinity ? KEY_FLOOR_DB : shown + step
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft") next = shown <= KEY_FLOOR_DB ? -Infinity : Math.max(KEY_FLOOR_DB, shown - step)
    else if (e.key === "Home") next = 0
    else if (e.key === "End") next = -Infinity
    else if (e.key === "Enter") {
      setTyping(true)
      e.preventDefault()
      return
    }
    if (next == null) return
    e.preventDefault()
    keep(e)
    const v = clampTrackVolumeDb(next)
    setLocal(v)
    onLive(v)
    if (keyTimer.current) clearTimeout(keyTimer.current)
    keyTimer.current = setTimeout(() => {
      keyTimer.current = null
      onCommit(v)
    }, KEY_SAVE_MS)
  }
  // A ref as well as state: Escape unmounts the field, and a blur fired on the
  // way out must not save what Escape threw away.
  const typingRef = useRef(false)
  useEffect(() => { typingRef.current = typing }, [typing])
  const finishTyping = (text: string | null) => {
    if (!typingRef.current) return
    typingRef.current = false
    setTyping(false)
    if (text == null) return
    const n = parseDbValue(text)
    if (n != null) commit(n)
  }

  if (typing) {
    return (
      <span className="inline-flex h-[18px] w-16 shrink-0 items-center gap-0.5 rounded-[4px] border border-sky-500 bg-background px-1 font-mono text-[10.5px] text-foreground shadow-[0_0_0_2px_rgba(0,166,244,.20)] dark:border-sky-400 dark:shadow-[0_0_0_2px_rgba(0,188,255,.22)]">
        <input
          ref={typedRef}
          autoFocus
          aria-label={t("editor.mix.fader", { name })}
          defaultValue={shown === -Infinity ? "−∞" : (Math.round(shown * 10) / 10).toString().replace("-", "−")}
          onPointerDown={keep}
          onClick={keep}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === "Enter") finishTyping(e.currentTarget.value)
            else if (e.key === "Escape") finishTyping(null)
          }}
          onBlur={(e) => finishTyping(e.currentTarget.value)}
          className="w-0 min-w-0 flex-1 bg-transparent p-0 outline-none"
        />
        <span aria-hidden className="text-muted-foreground">dB</span>
      </span>
    )
  }

  return (
    <span
      role="slider"
      tabIndex={0}
      data-testid={`tl-fader-${testKey}`}
      aria-label={t("editor.mix.fader", { name })}
      // −∞ is announced by its text; the number stays in range.
      aria-valuemin={TRACK_VOLUME_FLOOR_DB}
      aria-valuemax={FADER_MAX_DB}
      aria-valuenow={shown === -Infinity ? TRACK_VOLUME_FLOOR_DB : shown}
      aria-valuetext={formatDbValue(shown)}
      aria-disabled={disabled || undefined}
      title={disabled ? t("editor.mix.faderLocked") : t("editor.mix.faderTitle")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onClick={keep}
      onDoubleClick={(e) => {
        keep(e)
        if (!disabled) setTyping(true)
      }}
      onKeyDown={onKeyDown}
      className={cn(
        "relative h-4 w-16 shrink-0 touch-none rounded-[3px] outline-none focus-visible:ring-2 focus-visible:ring-sky-500",
        disabled ? "cursor-default opacity-60" : "cursor-ew-resize",
      )}
    >
      {(hover || dragging) && (
        <span
          role="status"
          data-testid={`tl-fader-readout-${testKey}`}
          className="pointer-events-none absolute top-[-1px] right-[calc(100%+6px)] z-30 inline-flex h-[18px] items-center rounded-[4px] border border-foreground/25 bg-popover px-[5px] font-mono text-[10.5px] whitespace-nowrap text-foreground shadow-[0_2px_6px_-2px_rgba(0,0,0,.25)]"
        >
          {formatDbValue(shown)}
        </span>
      )}
      <span aria-hidden className="absolute inset-x-0 top-[5px] h-1.5 rounded-[3px] bg-[var(--lg-groove)] shadow-[inset_0_1px_1px_rgba(0,0,0,.18)]" />
      <span aria-hidden className="absolute top-[5px] left-0 h-1.5 rounded-[3px] bg-[var(--lg-fill)]" style={{ width: `${(x + THUMB_W / 2).toFixed(1)}px` }} />
      {/* The scale's ticks: +6, 0, −6, −20, −40, −∞ (0 dB the strongest). */}
      {DRAWN_TICKS.map((tick) => (
        <span
          key={tick.label}
          aria-hidden
          data-testid={`tl-fader-tick-${testKey}`}
          data-db={tick.label}
          className={cn("absolute top-[13px] h-[3px] w-px", tick.db === 0 ? "bg-foreground/50" : "bg-foreground/25")}
          style={{ left: `${(tick.pos * TRAVEL + THUMB_W / 2).toFixed(1)}px` }}
        />
      ))}
      <span
        aria-hidden
        data-testid={`tl-fader-thumb-${testKey}`}
        className={cn(
          "absolute top-0 h-4 w-2.5 rounded-[3px] border border-[var(--lg-thumb-bd)] bg-[var(--lg-thumb)]",
          dragging
            ? "shadow-[0_0_0_2px_rgba(0,166,244,.20),0_1px_2px_rgba(0,0,0,.25)] dark:shadow-[0_0_0_2px_rgba(0,188,255,.22),0_1px_2px_rgba(0,0,0,.25)]"
            : "shadow-[0_1px_2px_rgba(0,0,0,.25)]",
        )}
        style={{ left: `${x.toFixed(1)}px` }}
      >
        <span className="absolute top-[3px] bottom-[3px] left-1 w-px bg-foreground/50" />
      </span>
    </span>
  )
}

/**
 * AQU-2837: in the fader's place on the film's row, where the device plays
 * the film at its own volume (iPhone, iPad: film-volume.ts). Mute still
 * works, so the row keeps its M; an (i) says why there is no slider, opening
 * the reason under it on a click.
 */
export function FilmVolumeMuteOnlyNote() {
  const t = useT()
  const [open, toggle] = useInfoOpen()
  const id = useId()
  return (
    <span className="relative inline-flex items-center" data-testid="tl-film-volume-mute-only">
      <InfoToggle open={open} onToggle={toggle} controls={id} label={t("editor.timeline.filmVolumeMuteOnlyWhy")} testId="tl-film-volume-why" />
      <span className="absolute left-0 top-full z-20 w-56">
        <InfoReveal open={open} id={id} className="rounded-md border border-border bg-popover p-2 text-xs text-muted-foreground shadow-md">
          {t("editor.timeline.filmVolumeMuteOnly")}
        </InfoReveal>
      </span>
    </span>
  )
}
