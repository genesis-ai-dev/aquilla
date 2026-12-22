'use no memo'
// Media mode (the NitroUI app's screens/audio/MediaScreen.tsx, Dec 12 "in between" mock-up): the current line's card
// on top (or the film with the line's words under it), the big time readout with "Line 2 of 45", then the timeline:
// the laptop's ruler and lanes (Lines, the voice's takes; the source lane is off until turned on in ⋯). The playhead
// stays still in the middle and the tracks slide; pinch zooms; a picked clip gets big grips. At the bottom, in the
// thumb zone: ‹ Previous · Record · Play · More · Next ›, or with a clip picked, its tools in words.
//
// Weak phones: the tracks are one native canvas (modules/aquilla-audio TimelineView) that draws only what is on
// screen and moves itself between the clock's ticks; React re-renders only the small time readout on a tick.

import { useBibleType } from '../bibleFont'
import { useRouter } from 'expo-router'
import { useThemeColor } from 'heroui-native'
import { Check, ChevronLeft, ChevronRight, Crop, Ellipsis, Layers, Link, Mic, MoveHorizontal, Pause, Play, Redo2, Scissors, Trash2, Undo2, Unlink, X } from 'lucide-react-native'
import { CloseButton } from '../CloseButton'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { TimelineView, type Clock } from '../../../modules/aquilla-audio'
import { playEdits, type AudioUndo, type Take } from '../../data/audio'
import { buildModel, fmtClock, layout, MediaClock, stretchAt, type Layout, type TimingMode, type TLine } from '../../data/timeline'
import { player } from '../../platform/audio'
import { useAudio, useFileMedia, useProject } from '../../state/app'
import { Icon } from '../Icon'
import { notify } from '../toast'
import { type AudioColors, useAudioColors } from './colors'
import { FilmPanel } from './FilmPanel'
import { MediaSheets, mediaModes, trackNames, useMediaMode, type MediaSheetsHandle, type TrackId } from './MediaSheets'
import { TakeSheets, type TakeSheetsHandle } from './TakeSheets'
import { plural } from '../../data/words'

const RULER_H = 24
const NAME_H = 22

type Change = { label: string; undo: () => void; redo: () => void }

class History {
  done: Change[] = []
  undone: Change[] = []
  push(c: Change) {
    this.done.push(c)
    this.undone = []
  }
}

/** The media clock's time, re-rendering on every tick: only the small pieces that show the time use it. */
function useClock(clock: MediaClock): [number, boolean] {
  const [s, set] = useState<[number, boolean]>([clock.t, clock.playing])
  useEffect(() => clock.subscribe((t, playing) => set([t, playing])), [clock])
  return s
}

export type MediaViewHandle = { openHistory(): void }

export function MediaView({ chapterId, historyOpen, onCloseHistory }: { chapterId: string; historyOpen: boolean; onCloseHistory: () => void }) {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const c = useAudioColors()
  const store = useProject()
  const audio = useAudio()
  const chapter = store.chapter(chapterId)
  const file = store.file(chapter.fileId)
  const film = audio.film(chapterId)
  const mode = useMediaMode(chapterId)
  const [, bump] = useState(0)
  const [selected, setSelected] = useState('')
  const history = useMemo(() => new History(), [])
  const [pps, setPps] = useState(90)
  const sheets = useRef<MediaSheetsHandle>(null)
  const takeSheets = useRef<TakeSheetsHandle>(null)
  const theme = useThemeColor(['accent', 'surface', 'foreground', 'muted', 'border', 'warning', 'background', 'danger'])

  const lines: TLine[] = useMemo(
    () => store.chapterLines(chapter.id).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, label: String(l.verse ?? ''), text: l.target, source: l.source, speaker: l.speaker })),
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
    [chapterId],
  )
  clock.relayout(L)
  const names = trackNames(file, useFileMedia(file.id)?.peek(file.id)?.tracks)
  const mixes = { lines: audio.mix('lines'), dub: audio.mix('dub'), src: audio.mix('src'), film: audio.mix('film') }
  const hasSrc = L.st.some((s) => !!s.src)
  const sourceLane = audio.settings.sourceLane
  clock.setMix({ dub: mixes.dub, src: sourceLane ? mixes.src : { ...mixes.src, hidden: true } })
  const hiddenTracks = (Object.keys(mixes) as TrackId[]).filter((k) => mixes[k].hidden && (k !== 'src' || (hasSrc && sourceLane)) && (k !== 'film' || !!film))
  const modelHidden: string[] = sourceLane ? hiddenTracks : [...hiddenTracks, 'src']

  // The clock moves the native timeline: handed over on play, pause and jumps, and a few times a second while playing
  // (the view animates between), so React isn't asked to re-render the canvas every frame
  const [tlClock, setTlClock] = useState<Clock>({ position: clock.t, playing: false, rate: 1 })
  useEffect(() => {
    player.stop()
    let last = 0
    let lastPlaying = false
    const off = clock.subscribe((t, playing) => {
      const now = Date.now()
      if (playing !== lastPlaying || !playing || now - last > 500) {
        last = now
        lastPlaying = playing
        setTlClock({ position: t, playing, rate: clock.rate })
      }
    })
    // open on the first line, not on silence (after subscribing, so the timeline hears it)
    clock.seek((L.st[0]?.start ?? 0) + 0.001)
    return () => {
      off()
      clock.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock])

  const model = useMemo(
    () =>
      JSON.stringify(
        buildModel(L, {
          targetName: names.dub,
          approved: (t) => audio.isApproved(t),
          peaksFor: (t) => {
            const pk = audio.waveform(t)
            return { peaks: pk, perSec: pk.length / Math.max(0.1, t.durationSec) }
          },
          sourceName: names.src,
          film: film ? { thumbs: film.thumbs, thumbEvery: film.thumbEvery, thumbCount: film.thumbCount } : undefined,
          hidden: modelHidden,
          muted: (['dub', 'src'] as const).filter((k) => mixes[k].mute || mixes[k].volume === 0 || ((mixes.dub.solo || mixes.src.solo) && !mixes[k].solo)),
          snap: audio.settings.snap ?? true,
          colors: modelColors(c, theme),
          fonts: { plain: '', bold: '', serif: '' },
        }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [L, c, theme.join(), film, audio.getRevision(), sourceLane, names.dub],
  )

  const pickedTake = selected ? audio.take(selected) : undefined
  const pickedStretch = pickedTake && !pickedTake.free ? L.st.find((s) => s.line.id === pickedTake.lineId) : undefined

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
    notify(message ?? label, {
      label: 'Undo',
      run: () => {
        if (history.done[history.done.length - 1] === change) undoLast()
      },
    })
  }
  const undoLast = () => {
    const ch = history.done.pop()
    if (!ch) return
    ch.undo()
    history.undone.push(ch)
    bump((n) => n + 1)
  }
  const redoLast = () => {
    const ch = history.undone.pop()
    if (!ch) return
    ch.redo()
    history.done.push(ch)
    bump((n) => n + 1)
  }

  const openRecorder = (lineId?: string) => {
    const s = (lineId ? L.st.find((x) => x.line.id === lineId) : undefined) ?? stretchAt(L, clock.t + 0.01) ?? L.st.find((x) => x.start > clock.t)
    if (!s) return notify('Move to a line first.')
    clock.pause()
    setSelected('')
    router.push({ pathname: '/record/[lineId]', params: { lineId: s.line.id } })
  }

  const onEdit = ({ id, kind, value, done }: { id: string; kind: string; value: number; done: boolean }) => {
    const take = audio.take(id)
    const s = take ? L.st.find((x) => x.line.id === take.lineId) : undefined
    if (!take || !done) return
    if (take.free) {
      const at = take.free.at
      if (kind === 'move') record('Move take', audio.setFreePlace(id, value), () => audio.setFreePlace(id, value), `Free clip moved to ${fmtClock(value)}.`)
      else {
        const trim: [number, number] = kind === 'start' ? [value, take.trim[1]] : [take.trim[0], value]
        const to = kind === 'start' ? at + (value - take.trim[0]) : at
        record('Trim take', audio.trimInPlace(id, trim, to), () => audio.trimInPlace(id, trim, to), 'Free clip trimmed.')
      }
      return
    }
    if (!s) return
    if (kind === 'move') {
      const off = Math.round((value - s.start) * 100) / 100
      record('Move take', audio.setPlacement(id, off), () => audio.setPlacement(id, off), `${take.name} moved to ${off >= 0 ? '+' : ''}${off.toFixed(1)} s in its line.`)
    } else {
      const trim: [number, number] = kind === 'start' ? [value, take.trim[1]] : [take.trim[0], value]
      const offset = kind === 'start' ? (take.offset ?? 0) + (value - take.trim[0]) : (take.offset ?? 0)
      record('Trim take', audio.trimInPlace(id, trim, offset), () => audio.trimInPlace(id, trim, offset), 'Trimmed. A trimmed recording needs approving again.')
    }
  }

  const onTap = ({ kind, id }: { kind: string; id: string }) => {
    if (kind === 'clip') return setSelected((cur) => (cur === id ? '' : id))
    if (kind === 'name') return sheets.current?.track(id as TrackId)
    if (kind === 'empty' || kind === 'line') {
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
  const lanes = [modelHidden.includes('lines') ? 0 : 42, modelHidden.includes('dub') ? 0 : 64, hasSrc && !modelHidden.includes('src') ? 44 : 0, film && !modelHidden.includes('film') ? 32 : 0].filter((h) => h > 0)
  const panelH = RULER_H + lanes.reduce((a, h) => a + h + NAME_H + 4, 0) + 6

  return (
    <View className="flex-1">
      {historyOpen ? <HistoryCard history={history} onUndo={undoLast} onRedo={redoLast} onClose={onCloseHistory} /> : null}
      <TopPanel clock={clock} L={L} chapterTitle={chapter.title} film={film} mode={mode} small={!!pickedTake} />
      <TimeRow
        clock={clock}
        L={L}
        picked={pickedTake && pickedStretch ? { take: pickedTake, lineLabel: pickedStretch.line.label, lineLen: pickedStretch.origLen, timed: !!audio.window(pickedStretch.line.id) } : pickedTake?.free ? { take: pickedTake, lineLabel: '', lineLen: 0, timed: false } : undefined}
        hidden={hiddenTracks.length}
        onHidden={() => sheets.current?.hidden()}
      />
      <TimelineView
        model={model}
        clock={tlClock}
        zoom={pps}
        selectedId={selected}
        onTouch={() => clock.pause()}
        onScrub={({ position }) => clock.seek(position)}
        onTap={onTap}
        onEdit={onEdit}
        onZoom={({ pointsPerSecond }) => setPps(pointsPerSecond)}
        style={{ height: panelH, marginHorizontal: 10, borderRadius: 12, overflow: 'hidden' }}
      />
      <View className="flex-1">{!pickedTake ? <Text className="mx-3.5 mt-2 font-sans text-xs leading-4 text-muted">Pinch to zoom · drag to move through the chapter</Text> : null}</View>
      {pickedTake ? (
        <ClipTools
          take={pickedTake}
          clock={clock}
          L={L}
          onDone={() => setSelected('')}
          record={record}
          onDeleted={() => setSelected('')}
          onTrim={() => router.push({ pathname: '/station/[takeId]', params: { takeId: pickedTake.id } })}
          onMove={() => sheets.current?.move(pickedTake.id)}
          onTakes={() => takeSheets.current?.takes(pickedTake.lineId)}
          onRerecord={() => openRecorder(pickedTake.lineId)}
        />
      ) : (
        <TimelineDock clock={clock} L={L} onJump={jump} onTiming={() => sheets.current?.menu()} onRecord={() => openRecorder()} />
      )}
      <View style={{ height: insets.bottom + 8 }} />
      <MediaSheets ref={sheets} chapterId={chapterId} />
      <TakeSheets ref={takeSheets} onNewTake={() => pickedTake && openRecorder(pickedTake.lineId)} onUpload={() => pickedTake && openRecorder(pickedTake.lineId)} />
    </View>
  )
}

/** The canvas's colours: the laptop's timeline colours in the scheme in use, plus the app's theme. */
function modelColors(c: AudioColors, theme: string[]): Record<string, string> {
  const [accent, surface, foreground, muted, border, warning, background, danger] = theme
  const k = { kPanel: c.panel, kRule: c.line, kSub: c.sub, kText: c.text, kChipEdge: c.chipEdge, kChipSub: c.chipSub, kSelected: accent!, kTake: c.take, kTakeBody: c.takeBody, kTakeEdge: c.takeEdgeTl, kTakeStrip: c.takeStrip, kTakeWave: c.takeInk, kAiBody: c.aiBody, kAiEdge: c.aiEdgeTl, kAiStrip: c.aiStrip, kAiWave: c.aiWave, kSrcBody: c.srcBody, kSrcEdge: c.srcEdge, kSrcWave: c.srcWave, kLinesDot: c.linesDot, kFilmDot: c.filmDot, kEmpty: c.empty, kHead: c.head }
  return { ...k, plum: accent!, paper: surface!, ink: foreground!, quiet: muted!, slate: muted!, blue: accent!, blueWash: background!, line: border!, amber: warning!, violet: c.ai, mist: background!, red: danger! }
}

/** The film (with the line's words under it) or, with no film, the verse under the playhead. */
function TopPanel({ clock, L, chapterTitle, film, mode, small }: { clock: MediaClock; L: Layout; chapterTitle: string; film: ReturnType<ReturnType<typeof useAudio>['film']>; mode: TimingMode; small: boolean }) {
  const [t] = useClock(clock)
  const bible = useBibleType()
  const s = stretchAt(L, t)
  const shown = s ?? L.st.find((x) => x.start > t) ?? L.st[L.st.length - 1]
  if (film) {
    return (
      <View className="mx-3 mb-2">
        <FilmPanel clock={clock} L={L} film={film} mode={mode} height={small ? 120 : undefined} />
        {!small ? (
          <Text className="mt-2 min-h-14 px-2 text-center font-sans text-lg leading-7 text-foreground" numberOfLines={2}>
            {s ? s.line.text : ' '}
          </Text>
        ) : null}
      </View>
    )
  }
  const ref = shown ? `${chapterTitle}:${shown.line.label}${shown.line.speaker ? ` · ${shown.line.speaker}` : ''}` : chapterTitle
  return (
    <View className="mx-2.5 mb-1 rounded-3xl bg-surface px-4 py-2.5 shadow-surface">
      <Text className="font-sans text-xs leading-4 text-muted" numberOfLines={1}>
        {ref}
      </Text>
      <Text className="mt-0.5 font-serif-text text-[17px] text-foreground" style={[{ lineHeight: bible.line(28) }, bible.font(shown ? shown.line.text || shown.line.source : '')]} numberOfLines={small ? 1 : 2}>
        {shown ? shown.line.text || shown.line.source : ''}
      </Text>
    </View>
  )
}

function TimeRow({ clock, L, picked, hidden, onHidden }: { clock: MediaClock; L: Layout; picked?: { take: Take; lineLabel: string; lineLen: number; timed: boolean }; hidden: number; onHidden: () => void }) {
  const [t] = useClock(clock)
  const s = stretchAt(L, t)
  let sub = s ? `Line ${s.index + 1} of ${L.st.length}` : plural(L.st.length, 'line')
  if (picked?.take.free) sub = `Free clip · ${(picked.take.trim[1] - picked.take.trim[0]).toFixed(1)} s`
  else if (picked) {
    const len = picked.take.trim[1] - picked.take.trim[0]
    const diff = len - picked.lineLen
    sub = `Line ${picked.lineLabel} · ${len.toFixed(1)} s${picked.timed ? ` (${diff >= 0 ? '+' : '−'}${Math.abs(diff).toFixed(1)} s)` : ''}`
  }
  return (
    <View className="min-h-10 flex-row items-center gap-1.5 px-3.5 py-1.5">
      <Text className="font-mono text-lg font-bold leading-7 text-foreground">{fmtClock(t)}</Text>
      <Text className="font-mono text-sm leading-5 text-muted">{`/ ${fmtClock(L.dur).replace(/\.\d$/, '')}`}</Text>
      <View className="flex-1" />
      {hidden > 0 ? (
        <Pressable accessibilityRole="button" onPress={onHidden} className="h-9 justify-center px-1">
          <Text className="font-sans text-xs leading-4 text-accent">{hidden === 1 ? '1 hidden' : `${hidden} hidden`}</Text>
        </Pressable>
      ) : null}
      <Text className="shrink font-sans text-xs leading-4 text-muted" numberOfLines={1}>
        {sub}
      </Text>
    </View>
  )
}

/** Nothing picked: ‹ Previous · Record · Play · More · Next › in a bar at the bottom (q314: “More”, the ⋯ Text mode uses too). */
function TimelineDock({ clock, L, onJump, onTiming, onRecord }: { clock: MediaClock; L: Layout; onJump: (d: -1 | 1) => void; onTiming: () => void; onRecord: () => void }) {
  const c = useAudioColors()
  const audio = useAudio()
  const [t, playing] = useClock(clock)
  const lineAt = stretchAt(L, t + 0.01) ?? L.st.find((s) => s.start > t)
  const item = (icon: typeof Mic, label: string, onPress: () => void, isDisabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={isDisabled} className={`h-14 flex-1 items-center justify-center gap-0.5 ${isDisabled ? 'opacity-40' : ''}`}>
      <Icon icon={icon} size={22} tone="foreground" />
      <Text className="font-sans text-[11px] leading-4 text-foreground">{label}</Text>
    </Pressable>
  )
  return (
    <View className="mx-3 h-16 flex-row items-center rounded-3xl border border-border bg-surface px-1 shadow-md">
      {item(ChevronLeft, 'Previous', () => onJump(-1))}
      {item(Mic, 'Record', onRecord, !audio.canRecord || !lineAt)}
      <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Pause' : 'Play'} onPress={() => clock.toggle()} className="mx-1 h-12 w-12 items-center justify-center rounded-full" style={{ backgroundColor: c.head }}>
        {playing ? <Pause size={22} color={c.onHead} /> : <Play size={22} color={c.onHead} />}
      </Pressable>
      {item(Ellipsis, 'More', onTiming)}
      {item(ChevronRight, 'Next', () => onJump(1))}
    </View>
  )
}

/** A clip picked: two rows of tools in words. */
function ClipTools(props: {
  take: Take
  clock: MediaClock
  L: Layout
  onDone: () => void
  record: (label: string, undo: AudioUndo | undefined, redo: () => AudioUndo | undefined, message?: string) => void
  onDeleted: () => void
  onTrim: () => void
  onMove: () => void
  onTakes: () => void
  onRerecord: () => void
}) {
  const { take, clock, L, record } = props
  const audio = useAudio()
  const [t, playing] = useClock(clock)
  const placed = [...L.st.flatMap((s) => s.clips), ...L.free].find((x) => x.take.id === take.id)
  const inside = !!placed && t > placed.at + 0.2 && t < placed.at + placed.len - 0.2
  const mine = audio.approvedByMe(take)
  const tool = (icon: typeof Mic, label: string, onPress: () => void, opts: { tone?: 'danger' | 'accent'; isDisabled?: boolean; on?: boolean } = {}) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={opts.isDisabled} className={`h-14 flex-1 items-center justify-center gap-1 rounded-2xl ${opts.on ? 'bg-audio' : ''} ${opts.isDisabled ? 'opacity-40' : ''}`}>
      <Icon icon={icon} size={22} tone={opts.on ? 'audio-foreground' : opts.tone === 'danger' ? 'danger' : opts.tone === 'accent' ? 'accent' : 'foreground'} />
      <Text className={`font-sans text-[11px] leading-4 ${opts.on ? 'text-audio-foreground' : opts.tone === 'danger' ? 'text-danger' : opts.tone === 'accent' ? 'text-accent' : 'text-foreground'}`} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  )
  return (
    <View className="mx-3 gap-1 rounded-3xl border border-border bg-surface p-1.5 shadow-md">
      <View className="flex-row gap-0.5">
        {tool(playing ? Pause : Play, playing ? 'Pause' : 'Play', () => {
          if (playing) clock.pause()
          else {
            if (placed && !(t >= placed.at && t < placed.at + placed.len - 0.05)) clock.seek(placed.at + 0.001)
            clock.play()
          }
        })}
        {tool(
          Scissors,
          'Split',
          () => {
            if (!placed) return
            const at = take.trim[0] + (t - placed.at)
            const r = audio.split(take.id, at)
            if (r) record('Cut take', r.undo, () => audio.split(take.id, at)?.undo, 'Split in two at the playhead. Both parts need approving.')
          },
          { isDisabled: !inside || !audio.canRecord },
        )}
        {take.free
          ? tool(Check, 'Free clip', () => {}, { isDisabled: true })
          : audio.canApprove
            ? tool(
                mine ? X : Check,
                mine ? 'Unapprove' : 'Approve',
                () => {
                  const why = mine ? undefined : audio.whyNotApprove(take)
                  if (why) return notify(why)
                  audio.setApproved(take.id, !mine)
                  notify(mine ? 'Your approval was taken back.' : `${take.name} approved by you.`, { label: 'Undo', run: () => audio.setApproved(take.id, mine) })
                },
                { on: !mine },
              )
            : tool(Check, 'Approve', () => notify('Approving is for Reviewers and up.'), { isDisabled: true })}
        {tool(Crop, 'Station', props.onTrim, { isDisabled: !audio.canRecord })}
        {tool(MoveHorizontal, 'Move…', props.onMove, { isDisabled: !audio.canRecord })}
      </View>
      <View className="flex-row gap-0.5">
        {tool(Layers, 'Takes', props.onTakes)}
        {tool(Mic, 'Re-record', props.onRerecord, { isDisabled: !audio.canRecord })}
        {take.free
          ? tool(
              Link,
              'Link',
              () => {
                const at = placed?.at ?? take.free!.at
                const s = stretchAt(L, at + 0.01) ?? stretchAt(L, at + (placed?.len ?? 0) / 2)
                if (!s) return notify('Move it over a line first: Link ties a free clip to the line under it.')
                const off = Math.round((at - s.start) * 100) / 100
                record('Linked', audio.link(take.id, s.line.id, off), () => audio.link(take.id, s.line.id, off), `Linked to line ${s.line.label}. It plays there now and needs approving.`)
              },
              { isDisabled: !audio.canRecord },
            )
          : tool(
              Unlink,
              'Unlink',
              () => {
                if (!placed) return
                const at = placed.at
                record('Unlinked', audio.unlink(take.id, at), () => audio.unlink(take.id, at), 'Unlinked: a free clip that stays where it is and counts for no line.')
              },
              { isDisabled: !audio.canRecord },
            )}
        {tool(
          Trash2,
          'Delete',
          () => {
            const undo = audio.remove(take.id)
            props.onDeleted()
            if (undo) record('Deleted', undo, () => audio.remove(take.id), `${take.name} deleted.`)
          },
          { tone: 'danger', isDisabled: !audio.canRecord },
        )}
        {tool(X, 'Done', props.onDone, { tone: 'accent' })}
      </View>
    </View>
  )
}

/** The History button's list: this visit's timeline changes, newest first, with Undo and Redo. */
function HistoryCard({ history, onUndo, onRedo, onClose }: { history: History; onUndo: () => void; onRedo: () => void; onClose: () => void }) {
  const recent = history.done.slice(-6).reverse()
  const btn = (icon: typeof Undo2, label: string, on: boolean, run: () => void) => (
    <Pressable accessibilityRole="button" disabled={!on} onPress={run} className={`h-9 flex-row items-center gap-1.5 px-2.5 ${on ? '' : 'opacity-40'}`}>
      <Icon icon={icon} size={16} tone="foreground" />
      <Text className="font-sans text-sm font-medium leading-5 text-foreground">{label}</Text>
    </Pressable>
  )
  return (
    <View className="mx-3 mb-2 rounded-2xl border border-border bg-surface px-1.5 pb-2 pt-1.5">
      <View className="flex-row items-center">
        {btn(Undo2, 'Undo', history.done.length > 0, onUndo)}
        {btn(Redo2, 'Redo', history.undone.length > 0, onRedo)}
        <View className="flex-1" />
        <CloseButton onPress={onClose} />
      </View>
      {recent.length === 0 ? (
        <Text className="ml-2.5 mt-0.5 font-sans text-xs leading-4 text-muted">Nothing to undo yet.</Text>
      ) : (
        recent.map((ch, i) => (
          <Text key={i} className={`ml-2.5 mt-1 font-sans text-xs leading-4 ${i === 0 ? 'text-foreground' : 'text-muted'}`} numberOfLines={1}>
            {ch.label}
          </Text>
        ))
      )}
    </View>
  )
}

export { mediaModes }
