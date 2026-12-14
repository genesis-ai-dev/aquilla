'use no memo'
// Area 6: media (spec phone-view-1127/spec/area-6-fresh; mock-ups m-tl-sermon, -ruth, -selected, -trimming).
// Sam, Dec 1 (q228): "not Clips only: a timeline, much better than before". The screen opens on the Timeline and
// Clips is one tap away (q210). The playhead stays still in the middle and the tracks slide; pinch zooms (q211).
// Track names float above each track and open its sheet (q212). A picked clip has big grips with a magnifier and
// finer steps when the finger slides up; Trim… opens the trim sheet (q213). The film shows a still until it is
// asked for while Data saver is on (q214).
//
// Dec 12 (Sam, the approved "in between" mock-up, phone-notes-1212 #tl): closer to the laptop. The current line's
// card on top (reference · speaker, two lines), the big time readout with "Line 2 of 45", then one white panel with
// the laptop's ruler and two lanes (Lines, the voice's takes), each with its small name above it; the dark play
// button. The undo, redo and zoom buttons are gone (undo is in each change's message, zoom is a pinch). The Source
// audio lane is off on a phone until turned on in ⋯. Record, a line chip or a dashed "Record" slot open the recorder.
//
// Weak phones: the tracks are one native Canvas (MediaNative TimelineView) that draws only what is on screen and
// moves itself between the clock's ten ticks a second; React re-renders only the small time readout on a tick.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { Timeline, type TimelineView } from 'app-medianative'
import { usePalette, useShadows, type Palette } from '../../design/aquilla'
import { playEdits, type AudioUndo, type Take } from '../../data/audio'
import { buildModel, fmtClock, layout, MediaClock, stretchAt, type Layout, type TimingMode, type TLine } from '../../data/timeline'
import { fontMode, fonts, resolveFont } from '../../design/type'
import { useAudio, useProject, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon, type IconName } from '../../ui/Icon'
import { Dot, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { player } from '../../native/audio'
import { DT, useDesk, type Desk } from './parts'
import { FilmPanel } from './FilmPanel'
import { ClipsList } from './ClipsList'
import { ChapterBar } from '../chapterTop'

// Dec 12 (Sam): hide the Clips view for now (not deleted); see the .seg comment below.
const SHOW_CLIPS = false
import { trackNames, type TrackId } from './trackSheets'

/** The lanes' heights in the native view (data/timeline buildModel plus each name's strip and the ruler), in points. */
const RULER_H = 24
const NAME_H = 22

type Change = { label: string; undo: () => void; redo: () => void }

/** The timeline's undo history (the header's History button, as on the laptop): each change undoes and redoes itself. */
class History {
  done: Change[] = []
  undone: Change[] = []
  push(c: Change) {
    this.done.push(c)
    this.undone = []
  }
}

export function MediaScreen() {
  const p = usePalette()
  const D = useDesk()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const { chapterId } = useParams('Media')
  const store = useProject()
  const audio = useAudio()
  const [, uiStore] = useUi()
  const [view, setView] = useState<'timeline' | 'clips'>('timeline')
  const chapter = store.chapter(chapterId)
  const file = chapter ? store.file(chapter.fileId) : undefined
  const film = audio.film(chapterId)
  const [mode, setMode] = useState<TimingMode>('original')
  const [, bump] = useState(0)
  const [selected, setSelected] = useState('')
  const history = useMemo(() => new History(), [])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [pps, setPps] = useState(90)
  const tl = useRef<TimelineView | null>(null)

  const lines: TLine[] = useMemo(
    () => (chapter ? store.chapterLines(chapter.id) : []).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, label: String(l.verse ?? ''), text: l.target, source: l.source, speaker: l.speaker })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chapterId, store.getRevision()],
  )
  const L: Layout = layout(lines, audio, mode, film?.durationSec ?? 0)
  const clock = useMemo(
    () =>
      new MediaClock(L, {
        play: (take, from, to, rate, gainDb) => {
          const source = audio.source(take)
          if (source) void player.play({ key: `media|${take.id}`, source, from, to, rate, label: take.name, edits: playEdits(take, gainDb) })
        },
        stop: () => {
          if (player.get().key?.startsWith('media|')) player.stop()
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  clock.relayout(L)
  const names = file ? trackNames(file) : undefined
  const mixes = { lines: audio.mix('lines'), dub: audio.mix('dub'), src: audio.mix('src'), film: audio.mix('film') }
  const hasSrc = L.st.some((s) => !!s.src)
  // the Source audio lane is off on a phone until it's turned on in ⋯ (then a track's own Hide applies as before);
  // a hidden lane is never heard
  const sourceLane = audio.settings.sourceLane
  clock.setMix({ dub: mixes.dub, src: sourceLane ? mixes.src : { ...mixes.src, hidden: true } })
  const hiddenTracks = (Object.keys(mixes) as TrackId[]).filter((k) => mixes[k].hidden && (k !== 'src' || (hasSrc && sourceLane)) && (k !== 'film' || !!film))
  const modelHidden: string[] = sourceLane ? hiddenTracks : [...hiddenTracks, 'src']

  /** Opens the recorder on a line: the one under the playhead, or the next one. */
  const openRecorder = (lineId?: string) => {
    const s = (lineId ? L.st.find((x) => x.line.id === lineId) : undefined) ?? stretchAt(L, clock.t + 0.01) ?? L.st.find((x) => x.start > clock.t)
    if (!s) {
      uiStore.toast('Move to a line first.')
      return
    }
    clock.pause()
    setSelected('')
    nav.navigate('Record', { lineId: s.line.id })
  }
  // the clock moves the native views; the time readout subscribes on its own
  useEffect(() => {
    player.stop()
    clock.seek((L.st[0]?.start ?? 0) + 0.001) // open on the first line, not on silence
    const off = clock.subscribe((t, playing) => tl.current?.sync(t, playing, clock.rate))
    return () => {
      off()
      clock.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // "Use phone's font": the timeline's words follow it too (the canvas falls back to the phone's faces)
  const systemFont = useSyncExternalStore(fontMode.subscribe, fontMode.get)
  const model = useMemo(
    () =>
      JSON.stringify(
        buildModel(L, {
          targetName: file?.targetLanguage ?? 'Recordings',
          approved: (t) => audio.isApproved(t),
          // the full waveform, worked out once and kept on the phone (data/peaks.ts; the laptop's system)
          peaksFor: (t) => {
            const pk = audio.waveform(t)
            return { peaks: pk, perSec: pk.length / Math.max(0.1, t.durationSec) }
          },
          sourceName: names?.src,
          film: film ? { thumbs: film.thumbs, thumbEvery: film.thumbEvery, thumbCount: film.thumbCount } : undefined,
          hidden: modelHidden,
          muted: (['dub', 'src'] as const).filter((k) => mixes[k].mute || mixes[k].volume === 0 || ((mixes.dub.solo || mixes.src.solo) && !mixes[k].solo)),
          snap: audio.settings.snap ?? true,
          colors: modelColors(p, D),
          fonts: { plain: resolveFont(fonts.grot, systemFont), bold: resolveFont(fonts.grotBold, systemFont), serif: resolveFont(fonts.lit, systemFont) },
        }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [L, p, D, film, audio.getRevision(), sourceLane, systemFont],
  )
  useEffect(() => {
    tl.current?.setModel(model)
    tl.current?.sync(clock.t, clock.playing, clock.rate)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, view, clock])
  // the zoom is set once the view exists (and again when the view comes back from Clips)
  useEffect(() => {
    tl.current?.setZoom(pps)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  if (!chapter || !file) {
    return (
      <View style={{ background: p.mist }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 }}>
        <T t="body" color={p.quiet}>This chapter isn’t here any more.</T>
      </View>
    )
  }

  const pickedTake = selected ? audio.take(selected) : undefined
  const pickedStretch = pickedTake && !pickedTake.free ? L.st.find((s) => s.line.id === pickedTake.lineId) : undefined

  // ---- changes: each goes in the History button's list (undo and redo, as on the laptop) and its message has Undo
  const record = (label: string, undo: AudioUndo | undefined, redo: () => AudioUndo | undefined, message?: string) => {
    if (!undo) return
    let current = undo
    const change: Change = {
      label,
      undo: () => current.run(),
      redo: () => {
        const u = redo()
        if (u) current = u
      },
    }
    history.push(change)
    bump((n) => n + 1)
    uiStore.toast(message ?? label, {
      label: 'Undo',
      run: () => {
        // only while it's still the latest change; otherwise the History list is the way back
        if (history.done[history.done.length - 1] === change) undoLast()
      },
    })
  }
  const undoLast = () => {
    const c = history.done.pop()
    if (!c) return
    c.undo()
    history.undone.push(c)
    bump((n) => n + 1)
  }
  const redoLast = () => {
    const c = history.undone.pop()
    if (!c) return
    c.redo()
    history.done.push(c)
    bump((n) => n + 1)
  }

  const onEdit = (id: string, kind: string, value: number, done: boolean) => {
    const take = audio.take(id)
    const s = take ? L.st.find((x) => x.line.id === take.lineId) : undefined
    if (!take || !s || !done) return
    if (take.free) {
      // a free clip has no line: its place on the clock moves
      const at = take.free.at
      if (kind === 'move') record('Moved', audio.setFreePlace(id, value), () => audio.setFreePlace(id, value), `Free clip moved to ${fmtClock(value)}.`)
      else {
        const trim: [number, number] = kind === 'start' ? [value, take.trim[1]] : [take.trim[0], value]
        const to = kind === 'start' ? at + (value - take.trim[0]) : at
        record('Trimmed', audio.trimInPlace(id, trim, to), () => audio.trimInPlace(id, trim, to), 'Free clip trimmed.')
      }
      return
    }
    if (kind === 'move') {
      const off = Math.round((value - s.start) * 100) / 100
      record('Moved', audio.setPlacement(id, off), () => audio.setPlacement(id, off), `${take.name} moved to ${off >= 0 ? '+' : ''}${off.toFixed(1)} s in its line.`)
    } else {
      const trim: [number, number] = kind === 'start' ? [value, take.trim[1]] : [take.trim[0], value]
      const offset = kind === 'start' ? (take.offset ?? 0) + (value - take.trim[0]) : take.offset ?? 0
      record('Trimmed', audio.trimInPlace(id, trim, offset), () => audio.trimInPlace(id, trim, offset), 'Trimmed. A trimmed recording needs approving again.')
    }
  }

  const onTap = (kind: string, id: string) => {
    if (kind === 'clip') {
      setSelected((cur) => (cur === id ? '' : id))
      return
    }
    if (kind === 'name') {
      nav.navigate('TrackSheet', { chapterId, track: id })
      return
    }
    if (kind === 'empty' || kind === 'line') {
      // a dashed "Record" slot, or a line chip ("Record this line"): go there and open the recorder on it
      const s = L.st.find((x) => x.line.id === id)
      if (s) clock.seek(s.start + 0.001)
      if (audio.canRecord) openRecorder(id)
      else setSelected('')
      return
    }
    setSelected('')
  }

  const jump = (dir: -1 | 1) => {
    const cur = stretchAt(L, clock.t + 0.01)
    const i = cur ? cur.index + dir : dir > 0 ? L.st.findIndex((s) => s.start > clock.t) : -1
    const next = L.st[Math.max(0, Math.min(L.st.length - 1, i))]
    if (next) clock.seek(next.start + 0.001)
  }
  // the panel is as tall as its lanes (the approved mock-up), never stretched over the whole screen
  const lanes = [modelHidden.includes('lines') ? 0 : 42, modelHidden.includes('dub') ? 0 : 64, hasSrc && !modelHidden.includes('src') ? 44 : 0, film && !modelHidden.includes('film') ? 32 : 0].filter((h) => h > 0)
  const panelH = RULER_H + lanes.reduce((a, h) => a + h + NAME_H + 4, 0) + 6

  const synced = store.status.kind === 'synced' && audio.status.waiting === 0
  const statusWords = synced ? 'Synced' : !store.isOnline ? `Offline, ${store.waitingCount + audio.status.waiting} waiting` : 'Saving…'

  return (
    <View style={{ background: p.mist }} layout={{ flex: 1, paddingTop: insets.top }}>
      {/* .hd — ‹ · Psalms 2 / ● Synced · Psalms · Orrin · ⋯ */}
      <View layout={{ height: 64, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 12 }}>
        <RoundButton icon="chevron-left" onPress={() => nav.goBack()} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <T t="headerTitle" color={p.ink} numberOfLines={1}>{chapter.title}</T>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
            <Dot color={synced ? p.leaf : store.isOnline ? p.quiet : p.amber} />
            <T t="headerSub" color={p.quiet} numberOfLines={1}>{`${statusWords} · ${file.book} · ${file.targetLanguage}`}</T>
          </View>
        </View>
        <RoundButton icon="ellipsis" onPress={() => nav.navigate('MediaMenu', { chapterId })} />
      </View>
      {/* The chapter's editor bar, as on Text: History (this timeline's own list) and the switcher on Media */}
      <ChapterBar view="media" onHistory={() => setHistoryOpen((o) => !o)} />
      {historyOpen ? <HistoryCard history={history} onUndo={undoLast} onRedo={redoLast} onClose={() => setHistoryOpen(false)} /> : null}

      {/* .seg — Clips | Timeline; it opens on the Timeline (q210). Hidden Dec 12 (Sam): Clips has no laptop
          counterpart; he'll raise removing it with the other devs. Flip SHOW_CLIPS to bring it back. */}
      {SHOW_CLIPS && <Segmented
        options={[
          { key: 'clips', label: 'Clips' },
          { key: 'timeline', label: 'Timeline' },
        ]}
        value={view}
        onChange={(v) => {
          clock.pause()
          setSelected('')
          setView(v)
        }}
        layout={{ marginHorizontal: 12, marginBottom: 12 }}
      />}

      {SHOW_CLIPS && view === 'clips' ? (
        <ClipsList chapterId={chapterId} lines={lines} />
      ) : (
        <>
          <TopPanel clock={clock} L={L} chapterTitle={chapter.title} film={film} mode={mode} small={!!pickedTake} />
          <TimeRow
            clock={clock}
            L={L}
            picked={pickedTake && pickedStretch ? { take: pickedTake, lineLabel: pickedStretch.line.label, lineLen: pickedStretch.origLen, timed: !!audio.window(pickedStretch.line.id) } : pickedTake?.free ? { take: pickedTake, lineLabel: '', lineLen: 0, timed: false } : undefined}
            hidden={hiddenTracks.length}
            onHidden={() => nav.navigate('HiddenTracks', { chapterId })}
          />
          <Timeline
            ref={tl}
            selectedId={selected}
            onTouch={() => {
              clock.pause()
            }}
            onScrub={(t) => {
              clock.seek(t)
            }}
            onTap={onTap}
            onEdit={onEdit}
            onZoom={(v) => setPps(v)}
            layout={{ height: panelH, marginHorizontal: 10 }}
          />
          <View layout={{ flex: 1, overflow: 'hidden' }}>
            {!pickedTake ? <DT size={12} color={p.quiet as string} layout={{ marginTop: 8, marginHorizontal: 14 }}>Pinch to zoom · drag to move through the chapter</DT> : null}
          </View>
          {pickedTake ? (
            <ClipTools
              take={pickedTake}
              clock={clock}
              L={L}
              onDone={() => setSelected('')}
              record={record}
              onDeleted={() => setSelected('')}
            />
          ) : (
            <TimelineDock
              clock={clock}
              L={L}
              onJump={jump}
              mode={mode}
              onTiming={() => nav.navigate('MediaMenu', { chapterId })}
              onRecord={() => openRecorder()}
            />
          )}
          <View layout={{ height: insets.bottom + 8 }} />
        </>
      )}
      <MediaToast bottom={insets.bottom + (view === 'clips' ? 16 : pickedTake ? 150 : 82)} />
      <ModeBridge chapterId={chapterId} setMode={setMode} />
    </View>
  )
}

/** Messages sit just above this screen's own bottom bar (the app's toast sits above the dock, which isn't here). */
function MediaToast({ bottom }: { bottom: number }) {
  const p = usePalette()
  const shadows = useShadows()
  const [ui, uiStore] = useUi()
  const t = ui.toast
  if (!t) return null
  return (
    <View style={{ background: p.inverse, cornerRadius: 20, boxShadow: shadows.float }} layout={{ position: 'absolute', left: 16, right: 16, bottom, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 18, paddingRight: 6, paddingVertical: 8 }}>
      <T t="toast" color={p.onInverse} layout={{ flex: 1 }}>{t.text}</T>
      {t.action ? (
        <Pressable
          onPress={() => {
            t.action?.run()
            uiStore.hideToast()
          }}
          layout={{ height: 42, minWidth: 84, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
        >
          <T t="toastAction" color={p.inverseLink} numberOfLines={1}>{t.action.label}</T>
        </Pressable>
      ) : null}
    </View>
  )
}

/** The Timing sheet sets the mode through the UI store's media mode (one per chapter, this session). */
function ModeBridge({ chapterId, setMode }: { chapterId: string; setMode: (m: TimingMode) => void }) {
  const m = useSyncExternalStore(mediaModes.subscribe, () => mediaModes.get(chapterId))
  useEffect(() => setMode(m), [m, setMode])
  return null
}

/** The Timing choice per chapter, for this session (switching moves and deletes nothing). */
export const mediaModes = (() => {
  const modes = new Map<string, TimingMode>()
  const subs = new Set<() => void>()
  return {
    get: (id: string): TimingMode => modes.get(id) ?? 'original',
    set: (id: string, m: TimingMode) => {
      modes.set(id, m)
      for (const s of subs) s()
    },
    subscribe: (f: () => void) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
  }
})()

/** The canvas's colours: the app's, plus the laptop's timeline colours in the scheme in use (dark: parts.tsx DESK_DARK). */
function modelColors(p: Palette, D: Desk): Record<string, string> {
  const c = (v: unknown) => (typeof v === 'string' ? v : '#000000')
  const k = { kPanel: D.panel, kRule: D.line, kSub: D.sub, kText: D.text, kChipEdge: D.chipEdge, kChipSub: D.chipSub, kSelected: D.link, kTake: D.take, kTakeBody: D.takeBody, kTakeEdge: D.takeEdgeTl, kTakeStrip: D.takeStrip, kTakeWave: D.takeInk, kAiBody: D.aiBody, kAiEdge: D.aiEdgeTl, kAiStrip: D.aiStrip, kAiWave: D.aiWave, kSrcBody: D.srcBody, kSrcEdge: D.srcEdge, kSrcWave: D.srcWave, kLinesDot: D.linesDot, kFilmDot: D.filmDot, kEmpty: D.empty, kHead: D.head }
  return { ...k, plum: c(p.plum), paper: c(p.paper), ink: c(p.ink), quiet: c(p.quiet), slate: c(p.slate), blue: c(p.blue), blueWash: c(p.tint), line: c(p.line), amber: c(p.amber), violet: c(p.violet), mist: c(p.mist), red: c(p.red) }
}

/** Re-renders on every clock tick: only the small pieces that show the time. */
function useClock(clock: MediaClock): [number, boolean] {
  const [s, set] = useState<[number, boolean]>([clock.t, clock.playing])
  useEffect(() => clock.subscribe((t, playing) => set([t, playing])), [clock])
  return s
}

/** The film (with the line's words under it) or, with no film, the verse under the playhead in big type. */
function TopPanel({ clock, L, chapterTitle, film, mode, small, recording }: { clock: MediaClock; L: Layout; chapterTitle: string; film: ReturnType<ReturnType<typeof useAudio>['film']>; mode: TimingMode; small: boolean; recording?: boolean }) {
  const p = usePalette()
  const shadows = useShadows()
  const [t] = useClock(clock)
  const s = stretchAt(L, t)
  const shown = s ?? L.st.find((x) => x.start > t) ?? L.st[L.st.length - 1]
  if (film) {
    return (
      <View layout={{ marginHorizontal: 12, marginBottom: 8 }}>
        <FilmPanel clock={clock} L={L} film={film} mode={mode} height={small ? 120 : undefined} recording={recording} />
        {!small ? (
          <T t="filmWords" color={p.ink} align="center" numberOfLines={2} layout={{ marginTop: 8, minHeight: 58, paddingHorizontal: 8 }}>
            {s ? s.line.text : ' '}
          </T>
        ) : null}
      </View>
    )
  }
  // the current line's card: "1:2 · Narrator", then its words on two lines
  const ref = shown ? `${chapterTitle}:${shown.line.label}${shown.line.speaker ? ` · ${shown.line.speaker}` : ''}` : chapterTitle
  void shadows
  return (
    <View style={{ background: p.paper, cornerRadius: 14 }} layout={{ marginHorizontal: 10, marginBottom: 4, paddingHorizontal: 12, paddingVertical: 9 }}>
      <DT size={11.5} color={p.quiet as string} numberOfLines={1}>{ref}</DT>
      <T t="bigLine" scale={15 / 25} color={p.ink} numberOfLines={small ? 1 : 2} layout={{ marginTop: 2 }}>{shown ? shown.line.text || shown.line.source : ''}</T>
    </View>
  )
}

/** 0:05.2 / 6:28 · Line 2 of 45 (or, with a clip picked, its length against the line), and "1 hidden track". */
function TimeRow({ clock, L, picked, hidden, onHidden }: { clock: MediaClock; L: Layout; picked?: { take: Take; lineLabel: string; lineLen: number; timed: boolean }; hidden: number; onHidden: () => void }) {
  const p = usePalette()
  const [t] = useClock(clock)
  const s = stretchAt(L, t)
  let sub = s ? `Line ${s.index + 1} of ${L.st.length}` : `${L.st.length} lines`
  if (picked?.take.free) sub = `Free clip · ${(picked.take.trim[1] - picked.take.trim[0]).toFixed(1)} s`
  else if (picked) {
    const len = picked.take.trim[1] - picked.take.trim[0]
    const diff = len - picked.lineLen
    // against the original only where the line has a length of its own (a timed file)
    sub = `Line ${picked.lineLabel} · ${len.toFixed(1)} s${picked.timed ? ` (${diff >= 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} s)` : ''}`
  }
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 14, paddingRight: 14, paddingTop: 6, paddingBottom: 6, minHeight: 40 }}>
      <DT size={19} mono weight="bold" color={p.ink as string}>{fmtClock(t)}</DT>
      <DT size={13} mono color={p.quiet as string}>{`/ ${fmtClock(L.dur).replace(/\.\d$/, '')}`}</DT>
      <View layout={{ flex: 1 }} />
      {hidden > 0 ? (
        <Pressable onPress={onHidden} layout={{ height: 36, justifyContent: 'center', paddingHorizontal: 4 }}>
          <DT size={12} color={p.blue as string} numberOfLines={1}>{hidden === 1 ? '1 hidden' : `${hidden} hidden`}</DT>
        </Pressable>
      ) : null}
      <DT size={12} color={p.quiet as string} numberOfLines={1} layout={{ flexShrink: 1 }}>{sub}</DT>
    </View>
  )
}

/**
 * Nothing picked: ‹ Previous · Record · Play · Timing · Next › in a floating bar, the play button dark as on the
 * laptop. Record opens the recorder on the line under the playhead.
 */
function TimelineDock({ clock, L, onJump, onTiming, onRecord }: { clock: MediaClock; L: Layout; onJump: (d: -1 | 1) => void; mode: TimingMode; onTiming: () => void; onRecord: () => void }) {
  const p = usePalette()
  const D = useDesk()
  const shadows = useShadows()
  const audio = useAudio()
  const [t, playing] = useClock(clock)
  const lineAt = stretchAt(L, t + 0.01) ?? L.st.find((s) => s.start > t)
  const item = (icon: IconName, label: string, onPress: () => void, isDisabled = false) => (
    <Pressable onPress={onPress} isDisabled={isDisabled} style={{ opacity: isDisabled ? 0.45 : 1 }} layout={{ flex: 1, height: 56, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
      <Icon name={icon} size={22} color={p.ink} />
      <DT size={11} color={p.ink as string}>{label}</DT>
    </Pressable>
  )
  return (
    <View style={{ background: p.dock, cornerRadius: 30, boxShadow: shadows.float }} layout={{ marginHorizontal: 12, height: 62, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }}>
      {item('chevron-left', 'Previous', () => onJump(-1))}
      {item('mic', 'Record', onRecord, !audio.canRecord || !lineAt)}
      <Pressable onPress={() => clock.toggle()} pressedScale={0.94} style={{ background: D.head, cornerRadius: 23 }} layout={{ width: 46, height: 46, alignItems: 'center', justifyContent: 'center', marginHorizontal: 4 }}>
        <Icon name={playing ? 'pause' : 'play'} size={22} color={D.onHead} />
      </Pressable>
      {item('timer', 'Timing', onTiming)}
      {item('chevron-right', 'Next', () => onJump(1))}
    </View>
  )
}

/** A clip picked: the dark tool bar, two rows, every tool in words (m-tl-selected). */
function ClipTools({ take, clock, L, onDone, record, onDeleted }: { take: Take; clock: MediaClock; L: Layout; onDone: () => void; record: (label: string, undo: AudioUndo | undefined, redo: () => AudioUndo | undefined, message?: string) => void; onDeleted: () => void }) {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const [, uiStore] = useUi()
  const [t, playing] = useClock(clock)
  const placed = [...L.st.flatMap((s) => s.clips), ...L.free].find((c) => c.take.id === take.id)
  const inside = !!placed && t > placed.at + 0.2 && t < placed.at + placed.len - 0.2
  const mine = audio.approvedByMe(take)
  const tool = (icon: IconName, label: string, onPress: () => void, opts: { color?: string; fill?: string; isDisabled?: boolean } = {}) => (
    <Pressable
      onPress={onPress}
      isDisabled={opts.isDisabled}
      pressedScale={0.95}
      style={{ background: opts.fill, cornerRadius: 18, opacity: opts.isDisabled ? 0.4 : 1 }}
      layout={{ flex: 1, height: 58, alignItems: 'center', justifyContent: 'center', gap: 4 }}
    >
      <Icon name={icon} size={24} color={opts.color ?? p.onInverse} />
      <T t="toolLabel" color={opts.color ?? p.onInverse} numberOfLines={1}>{label}</T>
    </Pressable>
  )
  return (
    <View style={{ background: p.inverse, cornerRadius: 28 }} layout={{ marginHorizontal: 12, paddingHorizontal: 6, paddingVertical: 6, gap: 4 }}>
      <View layout={{ flexDirection: 'row', gap: 2 }}>
        {tool(playing ? 'pause' : 'play', playing ? 'Pause' : 'Play', () => {
          if (playing) clock.pause()
          else {
            if (placed && !(t >= placed.at && t < placed.at + placed.len - 0.05)) clock.seek(placed.at + 0.001)
            clock.play()
          }
        })}
        {tool('scissors', 'Split', () => {
          if (!placed) return
          const at = take.trim[0] + (t - placed.at)
          const r = audio.split(take.id, at)
          if (r) record('Split', r.undo, () => audio.split(take.id, at)?.undo, 'Split in two at the playhead. Both parts need approving.')
        }, { isDisabled: !inside || !audio.canRecord })}
        {take.free
          ? tool('check', 'Free clip', () => {}, { isDisabled: true })
          : audio.canApprove
          ? tool(mine ? 'x' : 'check', mine ? 'Unapprove' : 'Approve', () => {
              const why = mine ? undefined : audio.whyNotApprove(take)
              if (why) return uiStore.toast(why)
              audio.setApproved(take.id, !mine)
              uiStore.toast(mine ? 'Your approval was taken back.' : `${take.name} approved by you.`, { label: 'Undo', run: () => audio.setApproved(take.id, mine) })
            }, { fill: mine ? undefined : p.plum })
          : tool('check', 'Approve', () => uiStore.toast('Approving is for Reviewers and up.'), { isDisabled: true })}
        {tool('crop', 'Trim…', () => nav.navigate('Station', { takeId: take.id }), { isDisabled: !audio.canRecord })}
        {tool('move-horizontal', 'Move…', () => nav.navigate('MoveClip', { takeId: take.id }), { isDisabled: !audio.canRecord })}
      </View>
      <View layout={{ flexDirection: 'row', gap: 2 }}>
        {tool('layers', 'Takes', () => nav.navigate('Takes', { lineId: take.lineId }))}
        {tool('mic', 'Re-record', () => nav.navigate('Record', { lineId: take.lineId }), { isDisabled: !audio.canRecord })}
        {take.free
          ? tool('link', 'Link', () => {
              // tie it to the line under its start (or, if it starts in a gap, the line under its middle)
              const at = placed?.at ?? take.free!.at
              const s = stretchAt(L, at + 0.01) ?? stretchAt(L, at + (placed?.len ?? 0) / 2)
              if (!s) {
                uiStore.toast('Move it over a line first: Link ties a free clip to the line under it.')
                return
              }
              const off = Math.round((at - s.start) * 100) / 100
              record('Linked', audio.link(take.id, s.line.id, off), () => audio.link(take.id, s.line.id, off), `Linked to line ${s.line.label}. It plays there now and needs approving.`)
            }, { isDisabled: !audio.canRecord })
          : tool('unlink', 'Unlink', () => {
              if (!placed) return
              const at = placed.at
              record('Unlinked', audio.unlink(take.id, at), () => audio.unlink(take.id, at), 'Unlinked: a free clip that stays where it is and counts for no line.')
            }, { isDisabled: !audio.canRecord })}
        {tool('trash-2', 'Delete', () => {
          const undo = audio.remove(take.id)
          onDeleted()
          if (undo) record('Deleted', undo, () => audio.remove(take.id), `${take.name} deleted.`)
        }, { color: '#F08A80', isDisabled: !audio.canRecord })}
        {tool('x', 'Done', onDone, { color: p.inverseLink })}
      </View>
    </View>
  )
}

/** The History button's list: this visit's timeline changes, newest first, with Undo and Redo. */
function HistoryCard({ history, onUndo, onRedo, onClose }: { history: History; onUndo: () => void; onRedo: () => void; onClose: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const recent = history.done.slice(-6).reverse()
  const btn = (icon: IconName, label: string, on: boolean, run: () => void) => (
    <Pressable onPress={on ? run : undefined} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingLeft: 10, paddingRight: 10 }}>
      <Icon name={icon} size={16} color={on ? p.ink : p.quiet} />
      <DT size={13} weight="medium" color={on ? (p.ink as string) : (p.quiet as string)}>{label}</DT>
    </Pressable>
  )
  return (
    <View style={{ background: p.paper, cornerRadius: 14, ...shadows.card }} layout={{ marginLeft: 12, marginRight: 12, marginBottom: 8, paddingTop: 6, paddingBottom: 8, paddingLeft: 6, paddingRight: 6 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
        {btn('undo-2', 'Undo', history.done.length > 0, onUndo)}
        {btn('redo-2', 'Redo', history.undone.length > 0, onRedo)}
        <View layout={{ flex: 1 }} />
        <Pressable onPress={onClose} layout={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="x" size={16} color={p.quiet} />
        </Pressable>
      </View>
      {recent.length === 0 ? (
        <DT size={12} color={p.quiet as string} layout={{ marginLeft: 10, marginTop: 2 }}>No timeline changes yet.</DT>
      ) : (
        recent.map((c, i) => (
          <DT key={i} size={12} color={(i === 0 ? p.ink : p.quiet) as string} numberOfLines={1} layout={{ marginLeft: 10, marginTop: 4 }}>{c.label}</DT>
        ))
      )}
    </View>
  )
}
