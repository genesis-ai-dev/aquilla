'use no memo'
// The React Compiler would cache what this reads from the project and audio stores, whose objects never change
// identity; it re-renders on every store change instead (useProject and useAudio subscribe).

// Record the chapter (mock-ups m-readthrough, -start, -rec, -review; Dec 14: the recorder's rough layout, phone
// components, controls at the bottom). A teleprompter of the chapter and one recording: the reader taps Next line as
// each verse begins (q209); after Stop each mark snaps to the nearest pause, can be moved 0.1 s at a time, and every
// verse is saved as its own piece of the one file, unapproved, so a person checks each. The file is on the phone from
// the first second (the native recorder streams to disk) and is uploaded once for all its pieces.
//   - Ready: the chapter from the first verse without a take ("Start here" on any verse, or From verse N), the
//     source language's name in the header shows the source under each verse; Record at the bottom.
//   - Recording: the verse before, the verse to read set large, the two after; the live waveform, Stop and Next line.
//   - Review: the take's waveform with a mark per verse (Whole, Zoom 2×, Zoom 4×; −/+ 0.1 s), then every verse read
//     with play and Redo (leaves it out, to record on its own afterwards); Start over or Save N verses.

import { useBibleType } from '../../components/bibleFont'
import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Dialog, Tabs, type BottomSheetRef } from 'heroui-native'
import { Check, Info, ListOrdered, Mic, MicOff, Minus, Pause, Play, Plus, RotateCcw, Square, Undo2 } from 'lucide-react-native'
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { BackHandler, Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAudioColors } from '../../components/audio/colors'
import { useRecorder, type Recorded } from '../../components/audio/useRecorder'
import { LiveWave, Wave } from '../../components/audio/Wave'
import { CloseButton } from '../../components/CloseButton'
import { Icon } from '../../components/Icon'
import { levelsBetween, moveMark, piecesOf, zoomWindow, type Zoom } from '../../components/readThrough/marks'
import { Group, Row } from '../../components/rows'
import { Sheet } from '../../components/Sheet'
import { notify } from '../../components/toast'
import { clock, resample, verseBounds } from '../../data/audio'
import type { ProjectStore } from '../../data/store'
import type { Chapter, Line } from '../../data/types'
import { player, usePlayback } from '../../platform/audio'
import { useAudio, useSession } from '../../state/app'
import { readScale } from '../record/[lineId]'

const MIC_STEPS = 'Open Settings → Apps → Aquilla → Permissions → Microphone → Allow, then come back and tap Try again.'
const ZOOMS: { key: Zoom; label: string }[] = [
  { key: 'whole', label: 'Whole' },
  { key: 'x2', label: 'Zoom 2×' },
  { key: 'x4', label: 'Zoom 4×' },
]

export default function ReadThroughPage() {
  const session = useSession()
  if (!session.project || !session.audio) return null
  return <ReadThrough />
}

/** The chapter, or undefined when it has gone (deleted elsewhere while this page was open). */
function findChapter(store: ProjectStore, chapterId: string): Chapter | undefined {
  try {
    return store.chapter(chapterId)
  } catch {
    return undefined
  }
}

function ReadThrough() {
  const bible = useBibleType()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const c = useAudioColors()
  const { chapterId } = useLocalSearchParams<{ chapterId: string }>()
  const session = useSession()
  const store = session.project!
  const audio = useAudio()
  const playback = usePlayback()
  const startSheet = useRef<BottomSheetRef>(null)

  const chapter = findChapter(store, chapterId)
  const verses = chapter ? store.chapterLines(chapterId).filter((l) => l.kind === 'verse') : []
  const [from, setFrom] = useState(() => Math.max(0, verses.findIndex((l) => !audio.playing(l.id))))
  const [showSource, setShowSource] = useState(false)
  const [showEarlier, setShowEarlier] = useState(false)
  // While reading: the verse on screen and the moment each later verse began (seconds into the recording)
  const [at, setAt] = useState(0)
  const [taps, setTaps] = useState<number[]>([])
  const [got, setGot] = useState<Recorded | undefined>()
  const [bounds, setBounds] = useState<number[]>([])
  const [selected, setSelected] = useState(1)
  const [zoom, setZoom] = useState<Zoom>('whole')
  const [leftOut, setLeftOut] = useState<Set<number>>(new Set())
  const [confirm, setConfirm] = useState<'over' | 'leave' | undefined>()

  /** Recordings saved or thrown away: the recorder's later, sharper report of them is ignored. */
  const settled = useRef(new Set<string>())
  /** The take the marks were placed on: the sharper report of the same take keeps the marks the person moved. */
  const marked = useRef('')
  const R = useRecorder(
    audio.settings,
    (r) => {
      if (settled.current.has(r.file)) return
      if (marked.current !== r.file) {
        marked.current = r.file
        // Marks snap to the quietest moment near each tap, measured fifty times a second while reading
        setBounds(verseBounds(r.levels, r.durationSec, taps))
        setSelected(1)
      }
      setGot(r)
    },
    (minutes) => notify(`Stopped at ${minutes} minutes, the longest one recording can be. It’s kept on this phone.`),
  )

  const reading = verses.slice(from)
  const phase: 'ready' | 'rec' | 'review' = got ? 'review' : R.phase === 'rec' || R.phase === 'saving' ? 'rec' : 'ready'

  const leave = () => {
    player.stop()
    router.back()
  }
  const close = () => {
    if (R.phase === 'count') R.cancelCount()
    if (got || R.phase === 'rec') setConfirm('leave')
    else leave()
  }
  // Android Back asks first while there's a recording to lose
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close()
      return true
    })
    return () => sub.remove()
  })

  if (!chapter) {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-background px-8">
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="text-center font-sans text-base leading-6 text-foreground">This chapter isn’t here any more.</Text>
        <Button onPress={() => router.back()}>Back</Button>
      </View>
    )
  }

  const sourceName = store.file(chapter.fileId).sourceLanguage.replace(/\s*\(.*\)$/, '')
  const lastVerse = verses[verses.length - 1]?.verse
  const sub = phase === 'review' ? 'Check where each verse starts' : phase === 'rec' ? 'Tap Next line as each verse begins' : 'Read the chapter straight through'

  const start = () => {
    setAt(0)
    setTaps([])
    R.setProblem(undefined)
    void R.start()
  }
  const nextLine = () => {
    if (at >= reading.length - 1) return
    setTaps([...taps, R.elapsed])
    setAt(at + 1)
  }
  const throwAway = () => {
    if (got) {
      settled.current.add(got.file)
      audio.discard(got.file)
    } else if (R.phase === 'rec') R.cancel()
    player.stop()
    setGot(undefined)
    setBounds([])
    setTaps([])
    setLeftOut(new Set())
    setAt(0)
  }

  // ---- Review: the pieces read so far (only the verses actually reached)
  const pieces = got ? piecesOf(reading, bounds) : []
  const pieceKey = (i: number) => `reading|${got?.file}|${i}`
  const playPiece = (i: number) => {
    const piece = pieces[i]
    if (!piece || !got) return
    const key = pieceKey(i)
    if (playback.key === key && playback.isPlaying) player.pause()
    else void player.play({ key, source: got.file, from: piece.a, to: piece.b, label: `Verse ${piece.line.verse}` })
  }
  const save = () => {
    if (!got) return
    const keep = pieces.map((x, i) => ({ ...x, i })).filter((x) => !leftOut.has(x.i))
    const id = `reading-${Date.now().toString(36)}`
    const undos: (() => void)[] = []
    for (const x of keep) {
      const slice = levelsBetween(got.levels, got.durationSec, x.a, x.b)
      const r = audio.keep(x.line.id, got, { trim: [x.a, x.b], track: audio.recordTrack, name: `Chapter reading, verse ${x.line.verse}`, text: x.line.target, pieceOf: id, peaks: resample(slice, 96), unapproved: true })
      undos.push(r.undo.run)
    }
    settled.current.add(got.file)
    player.stop()
    const redo = pieces.find((_, i) => leftOut.has(i))
    notify(`${keep.length} ${keep.length === 1 ? 'verse' : 'verses'} saved, each waiting for approval.`, { label: 'Undo', run: () => undos.forEach((u) => u()) })
    setGot(undefined)
    if (redo) router.replace({ pathname: '/record/[lineId]', params: { lineId: redo.line.id } })
    else router.back()
  }

  // ---- The words
  let words: ReactNode
  if (phase === 'rec') {
    const prev = reading[at - 1]
    const cur = reading[at]
    const after = reading.slice(at + 1, at + 3)
    const curText = cur ? cur.target || cur.source : ''
    const size = Math.round(28 * readScale(curText) * (store.settings.textScale ?? 1))
    words = (
      <View className="flex-1 gap-5 px-6 pt-2">
        {prev ? (
          <Text className="font-serif text-base text-muted" style={[{ lineHeight: bible.line(24) }, bible.font(prev.target || prev.source, 'regular')]} numberOfLines={3}>
            {prev.target || prev.source}
          </Text>
        ) : null}
        {cur ? (
          <View className="flex-row gap-2.5">
            <Text className="font-sans text-sm font-bold leading-5 text-audio">{String(cur.verse ?? '')}</Text>
            <View className="flex-1">
              <Text className="font-serif-text text-foreground" style={[{ fontSize: size, lineHeight: bible.line(Math.round(size * 1.42)) }, bible.font(curText)]}>
                {curText}
              </Text>
              {at > 0 ? <Text className="mt-1 font-sans text-sm font-semibold leading-5 text-accent">{`starts at ${clock(taps[at - 1] ?? 0)}`}</Text> : null}
            </View>
          </View>
        ) : null}
        {after.map((l) => (
          <View key={l.id} className="flex-row gap-2.5">
            <Text className="font-sans text-sm font-semibold leading-5 text-accent">{String(l.verse ?? '')}</Text>
            <Text className="flex-1 font-serif text-base text-muted" style={[{ lineHeight: bible.line(24) }, bible.font(l.target || l.source, 'regular')]}>{l.target || l.source}</Text>
          </View>
        ))}
      </View>
    )
  } else if (phase === 'ready') {
    const hidden = from > 2 && !showEarlier
    const shown = verses.map((line, i) => ({ line, i })).filter((x) => !hidden || x.i >= from - 2)
    words = (
      <LegendList
        data={shown}
        keyExtractor={(x) => x.line.id}
        estimatedItemSize={90}
        extraData={`${from}|${showSource}|${bible.sans}|${audio.getRevision()}`}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16 }}
        ListHeaderComponent={
          hidden ? (
            <Pressable accessibilityRole="button" onPress={() => setShowEarlier(true)} className="h-11 justify-center px-3">
              <Text className="font-sans text-sm font-semibold leading-5 text-accent">{`Show verses ${verses[0]?.verse}–${verses[from - 3]?.verse}`}</Text>
            </Pressable>
          ) : null
        }
        renderItem={({ item: { line: l, i } }) => {
          const on = i === from
          const text = l.target || l.source
          const size = Math.round(24 * readScale(text) * (store.settings.textScale ?? 1))
          return (
            <View className={`mb-1 flex-row gap-2.5 rounded-2xl px-3 py-3.5 ${on ? 'bg-audio/10' : ''} ${i < from ? 'opacity-55' : ''}`}>
              <Text className="font-sans text-sm font-bold leading-6 text-audio">{String(l.verse ?? '')}</Text>
              <View className="flex-1">
                {on ? (
                  <Text className="font-serif-text text-foreground" style={[{ fontSize: size, lineHeight: bible.line(Math.round(size * 1.42)) }, bible.font(text)]}>
                    {text}
                  </Text>
                ) : (
                  <Text className="font-serif text-[17px] text-slate" style={[{ lineHeight: bible.line(28) }, bible.font(text, 'regular')]}>{text}</Text>
                )}
                {showSource && l.target ? <Text className="mt-1.5 font-serif text-sm text-muted" style={[{ lineHeight: bible.line(20) }, bible.font(l.source, 'regular')]}>{l.source}</Text> : null}
                {on ? null : (
                  <Pressable accessibilityRole="button" onPress={() => setFrom(i)} className="h-9 justify-center self-start">
                    <Text className="font-sans text-sm font-semibold leading-5 text-audio">{audio.playing(l.id) ? 'Start here (has a take)' : 'Start here'}</Text>
                  </Pressable>
                )}
              </View>
            </View>
          )
        }}
      />
    )
  } else {
    const dur = got?.durationSec ?? 1
    // Zoom shows a window around the selected mark
    const { start: w0, span } = zoomWindow(dur, zoom, bounds[selected] ?? 0)
    const shape = got?.wave ?? got?.levels ?? []
    const shownLevels = levelsBetween(shape, dur, w0, w0 + span)
    const canMove = selected > 0 && selected < bounds.length - 1
    words = (
      <LegendList
        data={pieces.map((x, i) => ({ ...x, i }))}
        keyExtractor={(x) => x.line.id}
        estimatedItemSize={64}
        extraData={`${selected}|${[...leftOut].join(',')}|${playback.key}|${playback.isPlaying}`}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16 }}
        ListHeaderComponent={
          <View>
            <View className="gap-2.5 rounded-2xl bg-surface p-3">
              <View className="h-20 justify-center overflow-hidden rounded-xl px-1.5" style={{ backgroundColor: c.takeWash }}>
                <Wave levels={shownLevels} height={60} color={c.takeInk} />
                {bounds.slice(1, -1).map((b, k) => {
                  const x = (b - w0) / span
                  if (x < 0 || x > 1) return null
                  const on = k + 1 === selected
                  return (
                    <Pressable
                      key={k}
                      accessibilityRole="button"
                      accessibilityLabel={`Mark for verse ${pieces[k + 1]?.line.verse ?? ''}`}
                      onPress={() => setSelected(k + 1)}
                      className="absolute bottom-0 top-0 w-7 items-center"
                      style={{ left: `${x * 100}%`, marginLeft: -14 }}
                    >
                      <View className="flex-1" style={{ width: on ? 4 : 2, backgroundColor: on ? c.takeInk : c.sub }} />
                      <View className="absolute bottom-0.5 h-4.5 w-4.5 rounded-full" style={{ backgroundColor: on ? c.takeInk : c.sub }} />
                      <Text className="absolute left-4 top-0 font-sans text-xs font-semibold leading-4" style={{ color: on ? c.takeInk : c.sub }}>
                        {String(pieces[k + 1]?.line.verse ?? '')}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
              <View className="flex-row items-center gap-2">
                <Text className="flex-1 font-sans text-sm leading-5 text-muted">{canMove ? `Selected: verse ${pieces[selected]?.line.verse}, starts at ${bounds[selected]!.toFixed(2)} s` : 'Tap a mark to move it'}</Text>
                <Button variant="secondary" isDisabled={!canMove} accessibilityLabel="Earlier by 0.1 s" onPress={() => setBounds(moveMark(bounds, selected, -0.1))}>
                  <Icon icon={Minus} size={18} tone="foreground" />
                  <Button.Label>0.1 s</Button.Label>
                </Button>
                <Button variant="secondary" isDisabled={!canMove} accessibilityLabel="Later by 0.1 s" onPress={() => setBounds(moveMark(bounds, selected, 0.1))}>
                  <Icon icon={Plus} size={18} tone="foreground" />
                  <Button.Label>0.1 s</Button.Label>
                </Button>
              </View>
              <Tabs value={zoom} onValueChange={(v) => setZoom(v as Zoom)}>
                <Tabs.List className="w-full">
                  <Tabs.Indicator />
                  {ZOOMS.map((z) => (
                    <Tabs.Trigger key={z.key} value={z.key} className="flex-1">
                      <Tabs.Label>{z.label}</Tabs.Label>
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
              </Tabs>
            </View>
            <Text className="px-3 pb-2 pt-3.5 font-sans text-sm leading-5 text-muted">Each mark moved to the nearest pause. Tap a verse to pick its mark; Redo leaves it out to record on its own.</Text>
          </View>
        }
        renderItem={({ item: x }) => {
          const out = leftOut.has(x.i)
          const isPlaying = playback.key === pieceKey(x.i) && playback.isPlaying
          return (
            <Pressable onPress={() => setSelected(Math.max(1, x.i))} className={`flex-row items-center gap-3 border-b border-separator px-3 py-2.5 ${selected === x.i ? 'bg-accent/10' : 'bg-surface'} ${out ? 'opacity-50' : ''}`}>
              <Button isIconOnly variant="secondary" accessibilityLabel={isPlaying ? 'Pause' : `Play verse ${x.line.verse}`} onPress={() => playPiece(x.i)}>
                <Icon icon={isPlaying ? Pause : Play} size={18} tone="foreground" />
              </Button>
              <View className="min-w-0 flex-1">
                <View className="flex-row items-baseline gap-1.5">
                  <Text className="font-sans text-base font-semibold leading-6 text-foreground">{`${chapter.number}:${x.line.verse}`}</Text>
                  <Text className="font-mono text-xs leading-4 text-muted">{`${x.a.toFixed(1)}–${x.b.toFixed(1)} s`}</Text>
                </View>
                <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={2}>
                  {out ? 'Left out: you’ll record it on its own' : x.line.target || x.line.source}
                </Text>
              </View>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  const n = new Set(leftOut)
                  if (out) n.delete(x.i)
                  else n.add(x.i)
                  setLeftOut(n)
                }}
              >
                <Icon icon={out ? Undo2 : RotateCcw} size={16} tone="accent" />
                <Button.Label>{out ? 'Keep' : 'Redo'}</Button.Label>
              </Button>
            </Pressable>
          )
        }}
      />
    )
  }

  // ---- A card in place of the controls when something is wrong
  let problem: ReactNode = null
  if (!audio.canRecord && phase === 'ready') {
    problem = (
      <ProblemCard icon={Info} title="You can listen, not record">
        Recording is for people who translate or record in this project, and it is off while a language is archived. Ask a project lead.
      </ProblemCard>
    )
  } else if (R.problem && phase === 'ready') {
    const cards = {
      blocked: { title: 'The microphone is blocked', text: MIC_STEPS },
      denied: { title: 'The microphone wasn’t allowed', text: 'Aquilla needs the microphone to record. Tap Record and choose Allow.' },
      unsupported: { title: 'This phone can’t record here', text: 'The app couldn’t find a microphone it can use.' },
      failed: { title: 'The recording didn’t start', text: 'Another app may be using the microphone. Close it, then try again.' },
      space: { title: 'This phone is nearly full', text: 'Free some space (about 40 MB), then try again. Nothing was recorded.' },
    } as const
    const p = cards[R.problem]
    problem = (
      <ProblemCard icon={MicOff} danger title={p.title}>
        {p.text}
      </ProblemCard>
    )
  }

  // ---- The controls, fixed at the bottom (thumb zone)
  let bottom: ReactNode
  if (phase === 'review') {
    const n = pieces.length - leftOut.size
    bottom = (
      <View className="flex-row gap-3">
        <Button size="lg" variant="secondary" className="flex-1" onPress={() => setConfirm('over')}>
          <Icon icon={RotateCcw} size={18} tone="foreground" />
          <Button.Label>Start over</Button.Label>
        </Button>
        <Button size="lg" className="flex-[1.4]" isDisabled={n === 0} onPress={save}>
          <Icon icon={Check} size={18} tone="accent-foreground" />
          <Button.Label>{`Save ${n} ${n === 1 ? 'verse' : 'verses'}`}</Button.Label>
        </Button>
      </View>
    )
  } else if (phase === 'rec') {
    const last = at >= reading.length - 1
    bottom = (
      <View className="gap-2">
        <View className="overflow-hidden rounded-xl px-2" style={{ backgroundColor: c.takeWash }}>
          <LiveWave levels={R.levels.current} elapsed={R.elapsed} height={56} />
        </View>
        <View className="flex-row items-center justify-between">
          <View className="flex-row items-center gap-2">
            <View className="h-2 w-2 rounded-full bg-danger" />
            <Text className="font-sans text-sm font-semibold leading-5 text-danger">{`Verse ${reading[at]?.verse ?? ''} of ${lastVerse ?? ''}`}</Text>
          </View>
          <Text className={`font-mono text-xs leading-4 ${R.nearLimit ? 'text-warning' : 'text-muted'}`}>{`${clock(R.elapsed)} · saved as you read`}</Text>
        </View>
        {R.nearLimit ? <Text className="font-sans text-sm font-medium leading-5 text-warning">{`Stops by itself at ${Math.floor(R.limit / 60)}:00.`}</Text> : null}
        <View className="flex-row gap-3">
          <Button size="lg" variant="danger" className="flex-1" isDisabled={R.phase === 'saving'} onPress={() => void R.stop()}>
            <Icon icon={Square} size={18} tone="danger-foreground" />
            <Button.Label>Stop</Button.Label>
          </Button>
          <Button size="lg" className="flex-[1.6]" isDisabled={last || R.phase === 'saving'} onPress={nextLine}>
            {last ? 'Last verse: tap Stop' : 'Next line ›'}
          </Button>
        </View>
      </View>
    )
  } else {
    const n = reading.length
    bottom = (
      <View className="gap-2">
        {problem}
        {R.phase === 'count' ? <Text className="text-center font-sans text-3xl font-semibold leading-10 text-foreground">{String(R.count)}</Text> : null}
        <View className="flex-row gap-3">
          <Button size="lg" variant="secondary" isDisabled={R.phase !== 'idle'} onPress={() => void startSheet.current?.present()}>
            <Icon icon={ListOrdered} size={18} tone="foreground" />
            <Button.Label>{`From verse ${verses[from]?.verse ?? 1}`}</Button.Label>
          </Button>
          {R.phase === 'count' ? (
            <Button size="lg" variant="secondary" className="flex-1" onPress={R.cancelCount}>
              Cancel
            </Button>
          ) : audio.canRecord ? (
            <Button size="lg" className="flex-1 bg-audio" isDisabled={n === 0 || R.phase !== 'idle'} onPress={start}>
              <Icon icon={R.problem ? RotateCcw : Mic} size={18} tone="audio-foreground" />
              <Button.Label>{R.problem ? 'Try again' : 'Record'}</Button.Label>
            </Button>
          ) : null}
        </View>
        <Text className="text-center font-sans text-xs leading-4 text-muted">{n === 0 ? 'No verses to read' : `Verses ${verses[from]?.verse}–${lastVerse}: ${n} ${n === 1 ? 'verse' : 'verses'} to read`}</Text>
      </View>
    )
  }

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
      <View className="min-h-14 flex-row items-center gap-2 px-4 py-1">
        <View className="min-w-0 flex-1">
          <Text className="font-sans text-[20px] font-semibold leading-7 text-foreground" numberOfLines={1}>
            {`Record ${chapter.title}`}
          </Text>
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {sub}
          </Text>
        </View>
        {phase === 'ready' && sourceName ? (
          <Button size="sm" variant={showSource ? 'secondary' : 'ghost'} accessibilityLabel={showSource ? `Hide the ${sourceName} source` : `Show the ${sourceName} source`} onPress={() => setShowSource(!showSource)}>
            {sourceName}
          </Button>
        ) : null}
        <CloseButton onPress={close} />
      </View>
      <View className="h-px bg-separator" />

      <View className="min-h-0 flex-1 pt-2">{words}</View>

      <View className="border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        {bottom}
      </View>

      <Dialog isOpen={confirm !== undefined} onOpenChange={(open) => !open && setConfirm(undefined)}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content>
            <Dialog.Title>{confirm === 'over' ? 'Start over?' : 'Leave without saving?'}</Dialog.Title>
            <Dialog.Description>{confirm === 'over' ? 'The recording and its marks are thrown away.' : 'The chapter reading isn’t saved yet; leaving throws it away.'}</Dialog.Description>
            <View className="mt-4 flex-row gap-3">
              <Button variant="secondary" className="flex-1" onPress={() => setConfirm(undefined)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                className="flex-1"
                onPress={() => {
                  const was = confirm
                  setConfirm(undefined)
                  throwAway()
                  if (was === 'leave') leave()
                }}
              >
                {confirm === 'over' ? 'Start over' : 'Throw it away'}
              </Button>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>

      <StartFrom sheetRef={startSheet} verses={verses} from={from} onPick={(i) => setFrom(i)} />
    </View>
  )
}

/** m-readthrough-start — "Start from": every verse, whether it has a take, the chosen one ticked. */
function StartFrom({ sheetRef, verses, from, onPick }: { sheetRef: RefObject<BottomSheetRef | null>; verses: Line[]; from: number; onPick: (i: number) => void }) {
  const audio = useAudio()
  return (
    <Sheet sheetRef={sheetRef} title="Start from" sub="The first verse you’ll read" detents={[0.7, 1]}>
      <Group>
        {verses.map((l, i) => (
          <Row
            key={l.id}
            title={`Verse ${l.verse}`}
            sub={audio.playing(l.id) ? 'Has a take already' : 'Not recorded'}
            trailing={i === from ? <Icon icon={Check} size={20} tone="accent" /> : undefined}
            onPress={() => {
              onPick(i)
              void sheetRef.current?.dismiss()
            }}
          />
        ))}
      </Group>
    </Sheet>
  )
}

function ProblemCard({ icon, title, danger, children }: { icon: typeof Info; title: string; danger?: boolean; children: ReactNode }) {
  return (
    <View className="gap-1.5 rounded-2xl border border-border bg-surface p-4">
      <View className="flex-row items-center gap-2">
        <Icon icon={icon} size={20} tone={danger ? 'danger' : 'muted'} />
        <Text className="flex-1 font-sans text-base font-semibold leading-6 text-foreground">{title}</Text>
      </View>
      <Text className="font-sans text-sm leading-5 text-muted">{children}</Text>
    </View>
  )
}
