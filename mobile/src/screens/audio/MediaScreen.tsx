'use no memo'
// Area 6: media (spec phone-view-1127/spec/area-6-fresh; mock-ups m-tl-sermon, -ruth, -selected, -trimming).
// Sam, Dec 1 (q228): "not Clips only: a timeline, much better than before". The screen opens on the Timeline and
// Clips is one tap away (q210). The playhead stays still in the middle and the tracks slide; pinch zooms (q211).
// Track names float above each track and open its sheet (q212). A picked clip has big grips with a magnifier and
// finer steps when the finger slides up; Trim… opens the trim sheet (q213). The film shows a still until it is
// asked for while Save mobile data is on (q214).
//
// Weak phones: the tracks are one native Canvas (MediaNative TimelineView) that draws only what is on screen and
// moves itself between the clock's ten ticks a second; React re-renders only the small time readout on a tick.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { Timeline, type TimelineView } from 'app-medianative'
import { usePalette, useShadows, type Palette } from '../../design/aquilla'
import { playEdits, type AudioUndo, type Take } from '../../data/audio'
import { buildModel, fmtClock, layout, MediaClock, stretchAt, type Layout, type ModelLive, type TimingMode, type TLine } from '../../data/timeline'
import { fonts } from '../../design/type'
import { useAudio, useProject, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon, type IconName } from '../../ui/Icon'
import { Dot, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { filePeaks, player } from '../../native/audio'
import { FilmPanel } from './FilmPanel'
import { ClipsList } from './ClipsList'

// Dec 12 (Sam): hide the Clips view for now (not deleted); see the .seg comment below.
const SHOW_CLIPS = false
import { trackNames, type TrackId } from './trackSheets'
import { useRecorder, type Recorded } from './useRecorder'
import { usePressHold } from '../../ui/gestures'

type Change = { label: string; undo: () => void; redo: () => void }

/** Sharper peaks read from each take's file (20 a second, decoded natively in small chunks), kept for the session. */
const sharp = new Map<string, number[]>()
const PEAKS_PER_SEC = 20

/** The screen's own Undo and Redo (beside the time): each timeline change knows how to undo and redo itself. */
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
  const [peaksRev, setPeaksRev] = useState(0)
  const [pps, setPps] = useState(90)
  const history = useMemo(() => new History(), [])
  const tl = useRef<TimelineView | null>(null)

  const lines: TLine[] = useMemo(
    () => (chapter ? store.chapterLines(chapter.id) : []).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, label: String(l.verse ?? ''), text: l.target, source: l.source })),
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
  clock.setMix({ dub: mixes.dub, src: mixes.src })
  const hiddenTracks = (Object.keys(mixes) as TrackId[]).filter((k) => mixes[k].hidden && (k !== 'src' || L.st.some((s) => !!s.src)) && (k !== 'film' || !!film))

  // ---- recording straight onto the timeline (q228): hold Record to talk and let go to keep, or tap for the
  // count-in and tap again to keep. The clock runs silently from the line's start, the film plays along muted,
  // and the new clip grows under the playhead; then on to the next line.
  const [recLine, setRecLine] = useState<{ id: string; label: string; start: number; held: boolean } | undefined>()
  const recLineRef = useRef(recLine)
  recLineRef.current = recLine
  const onRecorded = (r: Recorded) => {
    const line = recLineRef.current
    if (!line) {
      // the second call: a sharper waveform for the take just kept
      if (keptId.current) audio.setPeaks(keptId.current, r.peaks)
      return
    }
    finishRec()
    if (r.durationSec < 0.4) {
      audio.discard(r.file)
      uiStore.toast(line.held ? 'Too short to keep. Hold Record for as long as you speak.' : 'Too short to keep.')
      return
    }
    const text = store.line(line.id)?.target
    const { take, approvedByMe, undo } = audio.keep(line.id, r, { text })
    keptId.current = take.id
    uiStore.toast(`Kept for line ${line.label}${approvedByMe ? ', approved by you' : ''}. It plays for the line now.`, undo)
    if (audio.settings.nextAfterKeep) {
      const L2 = layout(lines, audio, mode, film?.durationSec ?? 0)
      const i = L2.st.findIndex((x) => x.line.id === line.id)
      const next = L2.st[i + 1] ?? L2.st[i]
      clock.relayout(L2)
      if (next) clock.seek(next.start + 0.001)
    }
  }
  const keptId = useRef<string | undefined>(undefined)
  const R = useRecorder(audio.settings, onRecorded, (minutes) => uiStore.toast(`A take stops by itself at ${minutes} minutes. This one was kept.`), () => recLineRef.current?.id)
  const finishRec = () => {
    clock.pause()
    clock.silent = false
    setRecLine(undefined)
  }
  const recArm = (held: boolean, lineId?: string) => {
    if (recLineRef.current || R.phase !== 'idle') return
    if (!audio.canRecord) {
      uiStore.toast('Recording is for Contributors and up.')
      return
    }
    const s = (lineId ? L.st.find((x) => x.line.id === lineId) : undefined) ?? stretchAt(L, clock.t + 0.01) ?? L.st.find((x) => x.start > clock.t)
    if (!s) {
      uiStore.toast('Move to a line first.')
      return
    }
    clock.pause()
    clock.seek(s.start + 0.001)
    setSelected('')
    keptId.current = undefined
    const line = { id: s.line.id, label: s.line.label, start: s.start, held }
    setRecLine(line)
    recLineRef.current = line
    void R.start(held)
  }
  // the microphone is on: run the clock silently from the line's start
  useEffect(() => {
    if (R.phase !== 'rec') return
    const line = recLineRef.current
    // let go (or Discard) before the microphone started: nothing to keep
    if (!line) {
      R.cancel()
      return
    }
    clock.silent = true
    clock.seek(line.start + 0.001)
    clock.play()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R.phase])
  useEffect(() => {
    if (!R.problem || !recLine) return
    const line = recLine
    finishRec()
    uiStore.toast(R.problem === 'space' ? 'The phone is nearly full: free some space to record.' : R.problem === 'blocked' || R.problem === 'denied' ? 'Aquilla can’t use the microphone yet.' : 'The microphone didn’t start.', { label: 'Recorder', run: () => nav.navigate('Record', { lineId: line.id }) })
    R.setProblem(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R.problem])
  const recStop = () => {
    if (R.phase === 'count') {
      R.cancelCount()
      finishRec()
    } else if (R.phase === 'rec') void R.stop()
  }
  const recDiscard = () => {
    if (R.phase === 'count') R.cancelCount()
    else if (R.phase === 'rec') R.cancel()
    finishRec()
  }
  const recording = !!recLine
  // the live clip's levels go to the native view twice a second (the view grows it to the playhead every frame)
  const liveKey = recording && R.phase === 'rec' ? Math.floor(R.elapsed * 2) : -1
  const live: ModelLive | undefined = useMemo(
    () => (recLine && R.phase === 'rec' ? { row: 'dub', lineId: recLine.id, at: recLine.start, peaks: R.levels.current.map((v) => Math.round(v * 100) / 100), perSec: 10 } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveKey, recLine],
  )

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

  // sharper waveforms, read once per take in the background
  useEffect(() => {
    let alive = true
    for (const s of L.st)
      for (const c of [...s.clips, ...(s.src ? [s.src] : []), ...(s.index === 0 ? L.free : [])]) {
        const f = c.take.file
        if (!f || sharp.has(f)) continue
        sharp.set(f, c.take.peaks)
        void filePeaks(f, Math.max(16, Math.round(c.take.durationSec * PEAKS_PER_SEC))).then((pk) => {
          if (pk && alive) {
            sharp.set(f, pk)
            setPeaksRev((n) => n + 1)
          }
        })
      }
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L.st.length, store.getRevision()])

  const model = useMemo(
    () =>
      JSON.stringify(
        buildModel(L, {
          targetName: file?.targetLanguage ?? 'Recordings',
          approved: (t) => audio.isApproved(t),
          peaksFor: (t) => {
            const pk = (t.file && sharp.get(t.file)) || t.peaks
            return { peaks: pk, perSec: pk.length / Math.max(0.1, t.durationSec) }
          },
          sourceName: names?.src,
          film: film ? { thumbs: film.thumbs, thumbEvery: film.thumbEvery, thumbCount: film.thumbCount } : undefined,
          hidden: hiddenTracks,
          muted: (['dub', 'src'] as const).filter((k) => mixes[k].mute || mixes[k].volume === 0 || ((mixes.dub.solo || mixes.src.solo) && !mixes[k].solo)),
          snap: audio.settings.snap ?? true,
          colors: modelColors(p),
          fonts: { plain: fonts.grot, bold: fonts.grotBold, serif: fonts.lit },
          live,
        }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [L, peaksRev, p, film, audio.getRevision(), live],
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

  // ---- changes, each with Undo in a message and in the history beside the time
  const record = (label: string, undo: AudioUndo | undefined, redo: () => AudioUndo | undefined, message?: string) => {
    if (!undo) return
    let current = undo
    history.push({
      label,
      undo: () => current.run(),
      redo: () => {
        const u = redo()
        if (u) current = u
      },
    })
    bump((n) => n + 1)
    uiStore.toast(message ?? label, {
      label: 'Undo',
      run: () => undoLast(),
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
    if (!take || !s || !done || recording) return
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
    if (recording) return
    if (kind === 'clip') {
      setSelected((cur) => (cur === id ? '' : id))
      return
    }
    if (kind === 'name') {
      nav.navigate('TrackSheet', { chapterId, track: id })
      return
    }
    if (kind === 'empty') {
      // a dashed "Record N": go there; Record in the bar records it in place
      const s = L.st.find((x) => x.line.id === id)
      if (s) clock.seek(s.start + 0.001)
      setSelected('')
      return
    }
    if (kind === 'line') {
      const s = L.st.find((x) => x.line.id === id)
      if (s) clock.seek(s.start + 0.001)
    }
    setSelected('')
  }

  const jump = (dir: -1 | 1) => {
    const cur = stretchAt(L, clock.t + 0.01)
    const i = cur ? cur.index + dir : dir > 0 ? L.st.findIndex((s) => s.start > clock.t) : -1
    const next = L.st[Math.max(0, Math.min(L.st.length - 1, i))]
    if (next) clock.seek(next.start + 0.001)
  }
  const zoom = (f: number) => {
    const v = Math.max(3, Math.min(400, pps * f))
    setPps(v)
    tl.current?.setZoom(v)
  }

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
          <TopPanel clock={clock} L={L} chapterTitle={chapter.title} film={film} mode={mode} small={!!pickedTake && !recording} recording={recording} />
          <TimeRow
            clock={clock}
            L={L}
            picked={pickedTake && pickedStretch ? { take: pickedTake, lineLabel: pickedStretch.line.label, lineLen: pickedStretch.origLen, timed: !!audio.window(pickedStretch.line.id) } : pickedTake?.free ? { take: pickedTake, lineLabel: '', lineLen: 0, timed: false } : undefined}
            hidden={hiddenTracks.length}
            onHidden={() => nav.navigate('HiddenTracks', { chapterId })}
            recording={recording ? { phase: R.phase, elapsed: R.elapsed, label: recLine!.label } : undefined}
            canUndo={history.done.length > 0}
            canRedo={history.undone.length > 0}
            onUndo={undoLast}
            onRedo={redoLast}
            onZoom={zoom}
          />
          <Timeline
            ref={tl}
            selectedId={selected}
            onTouch={() => {
              if (!recording) clock.pause()
            }}
            onScrub={(t) => {
              if (!recording) clock.seek(t)
            }}
            onTap={onTap}
            onEdit={onEdit}
            onZoom={(v) => setPps(v)}
            layout={{ flex: 1, marginBottom: 6 }}
          />
          {pickedTake && !recording ? (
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
              rec={recording ? { phase: R.phase, count: R.count, elapsed: R.elapsed, held: recLine!.held } : undefined}
              onRecHold={() => recArm(true)}
              onRecUp={(wasHold) => {
                if (wasHold) {
                  if (R.phase === 'rec') void R.stop()
                  else if (recLineRef.current) recDiscard()
                } else if (recLineRef.current) recStop()
                else recArm(false)
              }}
              onDiscard={recDiscard}
            />
          )}
          <View layout={{ height: insets.bottom + 8 }} />
        </>
      )}
      <MediaToast bottom={insets.bottom + (view === 'clips' ? 16 : pickedTake && !recording ? 150 : 96)} />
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

function modelColors(p: Palette): Record<string, string> {
  const c = (v: unknown) => (typeof v === 'string' ? v : '#000000')
  return { plum: c(p.plum), paper: c(p.paper), ink: c(p.ink), quiet: c(p.quiet), slate: c(p.slate), blue: c(p.blue), blueWash: c(p.tint), line: c(p.line), amber: c(p.amber), violet: c(p.violet), mist: c(p.mist), red: c(p.red) }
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
  return (
    <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ marginHorizontal: 12, marginBottom: 8, paddingHorizontal: 18, paddingVertical: 14, minHeight: small ? 0 : 150 }}>
      <T t="meta" color={p.slate}>{shown ? `${chapterTitle}:${shown.line.label}` : chapterTitle}</T>
      <T t="bigLine" color={p.ink} numberOfLines={small ? 1 : 3} layout={{ marginTop: 6 }}>{shown ? shown.line.text || shown.line.source : ''}</T>
    </View>
  )
}

/** 0:10.0 / 0:35.9 · Line 3 of 8 (or, with a clip picked, its length against the line) · Undo Redo − + */
function TimeRow({ clock, L, picked, canUndo, canRedo, onUndo, onRedo, onZoom, hidden, onHidden, recording }: { clock: MediaClock; L: Layout; picked?: { take: Take; lineLabel: string; lineLen: number; timed: boolean }; canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void; onZoom: (f: number) => void; hidden: number; onHidden: () => void; recording?: { phase: string; elapsed: number; label: string } }) {
  const p = usePalette()
  const [t] = useClock(clock)
  const s = stretchAt(L, t)
  let sub = s ? `Line ${s.index + 1} of ${L.st.length}` : `${L.st.length} lines`
  if (recording) sub = recording.phase === 'rec' ? `Recording line ${recording.label} · ${recording.elapsed.toFixed(1)} s` : recording.phase === 'count' ? `Line ${recording.label} in…` : `Line ${recording.label}: microphone…`
  else if (picked?.take.free) sub = `Free clip · ${(picked.take.trim[1] - picked.take.trim[0]).toFixed(1)} s`
  else if (picked) {
    const len = picked.take.trim[1] - picked.take.trim[0]
    const diff = len - picked.lineLen
    // against the original only where the line has a length of its own (a timed file)
    sub = `Line ${picked.lineLabel} · ${len.toFixed(1)} s${picked.timed ? ` (${diff >= 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} s)` : ''}`
  }
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 12, marginBottom: 4 }}>
      <View layout={{ flex: 1, minWidth: 0 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'baseline' }}>
          <T t="mediaTime" color={p.ink}>{fmtClock(t)}</T>
          <T t="mediaTotal" color={p.quiet}>{` / ${fmtClock(L.dur)}`}</T>
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <T t="mediaSub" color={recording?.phase === 'rec' ? p.red : p.quiet} numberOfLines={2} layout={{ flexShrink: 1 }}>{sub}</T>
          {hidden > 0 && !recording ? (
            <Pressable onPress={onHidden} layout={{ height: 44, justifyContent: 'center', flexShrink: 0 }}>
              <T t="mediaLink" color={p.blue} numberOfLines={1}>{hidden === 1 ? '1 hidden track' : `${hidden} hidden tracks`}</T>
            </Pressable>
          ) : null}
        </View>
      </View>
      <View layout={{ flexDirection: 'row', gap: 6 }}>
        <SoftRound icon="undo-2" onPress={onUndo} isDisabled={!canUndo} />
        <SoftRound icon="redo-2" onPress={onRedo} isDisabled={!canRedo} />
        <SoftRound icon="zoom-out" onPress={() => onZoom(1 / 1.6)} />
        <SoftRound icon="zoom-in" onPress={() => onZoom(1.6)} />
      </View>
    </View>
  )
}

function SoftRound({ icon, onPress, isDisabled }: { icon: IconName; onPress: () => void; isDisabled?: boolean }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} isDisabled={isDisabled} pressedScale={0.92} style={{ background: p.chip, cornerRadius: 22, opacity: isDisabled ? 0.45 : 1 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={22} color={isDisabled ? p.quiet : p.ink} />
    </Pressable>
  )
}

/**
 * Nothing picked: ‹ Previous · Record · Play · Timing · Next › in a floating bar. Record records in place: hold it
 * to talk and let go to keep, or tap it for the count-in and tap again to keep. While recording the same button is
 * the red Stop (it stays the same view, so a hold that started it can end it), with Discard on its left.
 */
function TimelineDock({ clock, L, onJump, onTiming, rec, onRecHold, onRecUp, onDiscard }: { clock: MediaClock; L: Layout; onJump: (d: -1 | 1) => void; mode: TimingMode; onTiming: () => void; rec?: { phase: string; count: number; elapsed: number; held: boolean }; onRecHold: () => void; onRecUp: (wasHold: boolean) => void; onDiscard: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const audio = useAudio()
  const [t, playing] = useClock(clock)
  const lineAt = stretchAt(L, t + 0.01) ?? L.st.find((s) => s.start > t)
  const hold = usePressHold({ onHold: onRecHold, onUp: onRecUp })
  const item = (icon: IconName, label: string, onPress: () => void, color = p.ink, isDisabled = false) => (
    <Pressable onPress={onPress} isDisabled={isDisabled} style={{ opacity: isDisabled ? 0.45 : 1 }} layout={{ flex: 1, alignItems: 'center', gap: 4 }}>
      <Icon name={icon} size={26} color={color} />
      <T t="toolLabel" color={color}>{label}</T>
    </Pressable>
  )
  const canRec = audio.canRecord && !!lineAt
  const recWords = !rec ? 'Record' : rec.phase === 'count' ? 'Cancel' : rec.phase === 'rec' ? (rec.held ? 'Let go to keep' : 'Tap to keep') : rec.phase === 'saving' ? 'Keeping…' : 'Microphone…'
  return (
    <View style={{ background: p.dock, cornerRadius: 30, boxShadow: shadows.float }} layout={{ marginHorizontal: 12, height: 76, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
      {rec ? item('x', 'Discard', onDiscard, p.ink, rec.phase === 'saving') : item('chevron-left', 'Previous', () => onJump(-1))}
      <View gestureRecognizers={canRec || rec ? [hold] : undefined} style={{ opacity: canRec || rec ? 1 : 0.45 }} layout={{ flex: rec ? 1.6 : 1, alignItems: 'center', gap: 4 }}>
        {rec ? (
          <View style={{ background: p.red, cornerRadius: 22 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -6 }}>
            {rec.phase === 'count' ? <T t="mediaTime" color="#FFFFFF">{String(rec.count)}</T> : <View style={{ background: '#FFFFFF', cornerRadius: 3 }} layout={{ width: 15, height: 15 }} />}
          </View>
        ) : (
          <Icon name="mic" size={26} color={p.plum} />
        )}
        <T t="toolLabel" color={rec ? p.red : p.plum} numberOfLines={1}>{recWords}</T>
      </View>
      {rec ? (
        <View layout={{ flex: 2.4, alignItems: 'center' }}>
          <T t="mediaTime" color={rec.phase === 'rec' ? p.red : p.quiet}>{rec.phase === 'rec' ? `● ${rec.elapsed.toFixed(1)} s` : rec.phase === 'count' ? 'Starting…' : ' '}</T>
        </View>
      ) : (
        <>
          <Pressable onPress={() => clock.toggle()} pressedScale={0.94} style={{ background: p.plum, cornerRadius: 34 }} layout={{ width: 68, height: 68, alignItems: 'center', justifyContent: 'center', marginHorizontal: 4 }}>
            <Icon name={playing ? 'pause' : 'play'} size={32} color="#FFFFFF" />
          </Pressable>
          {item('clock', 'Timing', onTiming)}
          {item('chevron-right', 'Next', () => onJump(1))}
        </>
      )}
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
