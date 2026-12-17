'use no memo'
// The recorder (Sam, Dec 12: "the computer's modal is pretty much phone form factor already"; Dec 14: same rough
// layout as desktop, phone components, controls at the bottom). A full-screen page over the chapter, top to bottom:
//   - the line's reference and ×, then ‹ 3 / 45 · window 4.80s ›;
//   - the film when the line has one (playback only, "Hide film");
//   - SOURCE; READ ALOUD with the pencil and the speaker, the line set large;
//   - the take: the live waveform while recording, then the take's full waveform with two trim handles; the timing
//     bar against the line's window in the film;
//   - "Takes N" and the takes (play, the waveform, name, approve, use this take, delete);
//   - and, fixed at the bottom in the thumb zone: Record (Stop while recording, Cancel during the count-in; Retake and
//     Save after a take), with Generate voice and Upload above it while idle.
// Every take is a file on the phone first and uploads later, so recording works offline.

import { readable } from '../../data/footnotes'
import { bibleFont } from '../../components/bibleFont'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Dialog } from 'heroui-native'
import { Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Cloud, Info, Layers, Lock, Maximize2, Mic, MicOff, Pause, Pencil, Play, RefreshCw, RotateCcw, SlidersHorizontal, Sparkles, Square, Trash2, Upload } from 'lucide-react-native'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BackHandler, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { RecorderFilm } from '../../components/audio/FilmPanel'
import { TakeSheets, usePlayTake, type TakeSheetsHandle } from '../../components/audio/TakeSheets'
import { useAudioColors } from '../../components/audio/colors'
import { useRecorder, type Recorded } from '../../components/audio/useRecorder'
import { LiveWave, TrimWave, Wave, tenths } from '../../components/audio/Wave'
import { CloseButton } from '../../components/CloseButton'
import { Icon } from '../../components/Icon'
import { notify } from '../../components/toast'
import { playedLength, type Take } from '../../data/audio'
import { lineRef } from '../../data/types'
import { audio as nativeAudio, freeSpace, player, usePlayback } from '../../platform/audio'
import { useAudio, useSession } from '../../state/app'

/** The laptop fits the line into a five-line budget: long lines get smaller, never cut. */
export function readScale(text: string) {
  const n = text.length
  return (n > 220 ? 21 : n > 150 ? 24 : n > 90 ? 27 : 31) / 31
}

const MIC_STEPS = 'Open Settings → Apps → Aquilla → Permissions → Microphone → Allow, then come back and tap Try again.'

export default function RecordPage() {
  const session = useSession()
  if (!session.project || !session.audio) return null
  return <Recorder />
}

function Recorder() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const c = useAudioColors()
  const { lineId, takes: openTakes } = useLocalSearchParams<{ lineId: string; takes?: string }>()
  const session = useSession()
  const store = session.project!
  const audioStore = useAudio()
  const sheets = useRef<TakeSheetsHandle>(null)
  // Opened from a line's ⋯ → Takes: the recorder with its Takes sheet already up
  useEffect(() => {
    if (openTakes !== '1') return
    const t = setTimeout(() => sheets.current?.takes(lineId), 250)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const lines = chapter ? store.chapterLines(chapter.id) : []
  const at = lines.findIndex((l) => l.id === lineId)
  const settings = audioStore.settings
  const playback = usePlayback()

  const [got, setGot] = useState<Recorded | undefined>()
  const [trim, setTrim] = useState<[number, number]>([0, 0])
  const [sourceWithFilm, setSourceWithFilm] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | undefined>()
  const [keepProblem, setKeepProblem] = useState<'space' | undefined>()

  /** Takes already saved or thrown away: the recorder's later, sharper report of them is ignored. */
  const settled = useRef(new Set<string>())
  const R = useRecorder(
    settings,
    (r) => {
      if (settled.current.has(r.file)) return
      setGot((old) => {
        // the sharper waveform read from the file arrives second: keep the trim the person may have set already
        if (!old || old.file !== r.file) setTrim([0, r.durationSec])
        return r
      })
      setKeepProblem(undefined)
    },
    (minutes) => notify(`Stopped at ${minutes} minutes, the longest one take can be. It’s kept on this phone.`),
    () => lineId,
  )
  const busy = R.phase === 'rec' || R.phase === 'count' || R.phase === 'saving'

  // Leaving or changing line with a take not saved yet asks first (the laptop's "unsaved take" dialog)
  const guard = (go: () => void) => {
    if (got) setLeaving(() => go)
    else go()
  }
  const goLine = (delta: number) => {
    const next = lines[at + delta]
    if (!next || busy) return
    guard(() => {
      player.stop()
      router.setParams({ lineId: next.id })
    })
  }
  const close = () => {
    if (R.phase === 'rec' || R.phase === 'count') return
    guard(() => {
      player.stop()
      router.back()
    })
  }
  // Android Back: never mid-recording; a take not saved asks first
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close()
      return true
    })
    return () => sub.remove()
  })

  const recSince = useRef<number | undefined>(undefined)
  if (R.phase === 'rec' && recSince.current === undefined) recSince.current = Date.now()
  if (R.phase !== 'rec') recSince.current = undefined
  useEffect(() => setSourceWithFilm(false), [lineId])

  if (!line || !chapter) {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-background px-8">
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="text-center font-sans text-base leading-6 text-foreground">This line isn’t here any more.</Text>
        <Button onPress={() => router.back()}>Back</Button>
      </View>
    )
  }

  const takes = audioStore.takes(line.id)
  const canRecord = audioStore.canRecord
  const ref = line.kind === 'heading' ? `${chapter.title}, heading` : lineRef(chapter, line)
  const hasTarget = line.target.trim() !== ''
  const track = audioStore.recordTrack
  const reviewKey = got ? `review|${got.file}` : ''
  const film = audioStore.film(line.chapterId)
  const win = audioStore.window(line.id)
  const winLen = win ? win[1] - win[0] : 0
  const filmShown = !!film && !!win && settings.showFilm
  const showSource = !filmShown || sourceWithFilm || !hasTarget
  const reviewing = playback.key === reviewKey && playback.isPlaying
  const playingTake = audioStore.playing(line.id)
  const waveH = filmShown ? 48 : 72

  const keep = () => {
    if (!got) return
    if (got.sizeBytes * 2 > freeSpace()) {
      setKeepProblem('space')
      return
    }
    player.stop()
    settled.current.add(got.file)
    const { take, approvedByMe, undo } = audioStore.keep(line.id, got, { trim, track, text: line.target })
    notify(`${take.name} saved for ${ref}${approvedByMe ? ', approved by you' : ''}.`, { label: 'Undo', run: () => undo.run() })
    setGot(undefined)
    const next = lines[at + 1]
    if (settings.nextAfterKeep && next) setTimeout(() => router.setParams({ lineId: next.id }), 350)
  }
  const retake = () => {
    if (got) {
      settled.current.add(got.file)
      audioStore.discard(got.file)
    }
    player.stop()
    setGot(undefined)
    setKeepProblem(undefined)
  }
  const upload = async () => {
    const a = nativeAudio()
    if (!a) return notify('This phone can’t open audio files in the app yet.')
    try {
      const path = await a.pickAudioFile()
      if (!path) return
      const duration = await a.duration(path)
      const peaks = (await a.peaks(path, 320).catch(() => undefined)) ?? new Array<number>(120).fill(0.3)
      setGot({ file: path, format: path.endsWith('.wav') ? 'wav' : 'm4a', durationSec: duration, sizeBytes: a.fileSize(path), peaks, levels: peaks, wave: peaks })
      setTrim([0, duration])
      notify('The file is ready. Listen, trim, then Save.')
    } catch {
      notify('That file couldn’t be read as audio.')
    }
  }
  const generate = () => notify('Making an AI voice take is part of the Voices and Library work; it opens here when that is built.')
  const listenBack = () => {
    if (!got) return
    if (reviewing) player.pause()
    else if (playback.key === reviewKey && playback.position < trim[1] - 0.05) player.resume()
    else void player.play({ key: reviewKey, source: got.file, from: trim[0], to: trim[1], label: 'Your new take' })
  }
  const editLine = () => !busy && guard(() => router.push({ pathname: '/editor/[lineId]', params: { lineId: line.id } }))

  // ---- The take: only this part changes from phase to phase (the laptop's order)
  let meter: ReactNode = null
  if (got) {
    const keptLen = trim[1] - trim[0]
    const trimmed = trim[0] > 0.01 || trim[1] < got.durationSec - 0.01
    meter = (
      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <Icon icon={Check} size={16} tone="success" />
          <Text className="flex-1 font-sans text-sm leading-5 text-muted">Captured. Listen, drag the handles to trim, then save.</Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Button isIconOnly variant="secondary" accessibilityLabel={reviewing ? 'Pause' : 'Listen back'} onPress={listenBack}>
            <Icon icon={reviewing ? Pause : Play} size={18} tone="foreground" />
          </Button>
          {/* mr-4: the right handle stays clear of Android’s edge back gesture */}
          <View className="mr-4 flex-1 overflow-hidden rounded-xl" style={{ backgroundColor: c.takeWash }}>
            <TrimWave
              levels={got.wave ?? got.peaks}
              duration={got.durationSec}
              trim={trim}
              onTrim={setTrim}
              height={waveH}
              progress={playback.key === reviewKey ? playback.position / Math.max(0.01, got.durationSec) : -1}
            />
          </View>
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="font-mono text-xs leading-4 text-muted">{`${tenths(trim[0])} – ${tenths(trim[1])} · ${tenths(keptLen)}`}</Text>
          {trimmed ? (
            <Button size="sm" variant="ghost" onPress={() => setTrim([0, got.durationSec])}>
              Reset trim
            </Button>
          ) : null}
        </View>
        {win ? <DurationBar used={keptLen} target={winLen} /> : null}
      </View>
    )
  } else if (R.phase === 'count') {
    meter = (
      <View className="gap-2">
        <Text className="text-center font-sans text-3xl font-semibold leading-10 text-foreground">{String(R.count)}</Text>
        <View className="rounded-xl" style={{ height: waveH, backgroundColor: c.takeWash }} />
      </View>
    )
  } else if (R.phase === 'rec') {
    meter = (
      <View className="gap-2">
        <View className="flex-row items-center gap-2">
          <View className="h-2.5 w-2.5 rounded-full bg-danger" />
          <Text className="font-sans text-sm font-semibold leading-5 text-danger">REC</Text>
          <Text className="font-mono text-lg leading-7 text-foreground">{tenths(R.elapsed)}</Text>
          <View className="flex-1" />
          <Text className={`font-mono text-xs leading-4 ${R.nearLimit ? 'text-warning' : 'text-muted'}`}>{`max ${Math.floor(R.limit / 60)}m`}</Text>
        </View>
        <View className="overflow-hidden rounded-xl px-2" style={{ backgroundColor: c.takeWash }}>
          <LiveWave levels={R.levels.current} elapsed={R.elapsed} spanSec={winLen || undefined} height={waveH} />
        </View>
        {win ? <DurationBar used={R.elapsed} target={winLen} /> : null}
        {R.nearLimit ? <Text className="font-sans text-sm font-medium leading-5 text-warning">{`Stops by itself at ${Math.floor(R.limit / 60)}:00.`}</Text> : null}
      </View>
    )
  } else if (R.phase === 'saving') {
    meter = <Text className="font-sans text-sm leading-5 text-muted">Saving on this phone…</Text>
  } else if (playingTake) {
    const len = playedLength(playingTake)
    meter = (
      <View className="gap-1.5">
        <Text className="font-sans text-sm leading-5 text-muted">{`${playingTake.name} · ${len.toFixed(1)}s · plays for this line`}</Text>
        <TakeChip take={playingTake} height={filmShown ? 40 : 52} />
        {win ? <DurationBar used={len} target={winLen} /> : null}
      </View>
    )
  }

  // ---- A card in the take's place when something is wrong
  let problem: ReactNode = null
  if (!canRecord) {
    problem = (
      <ProblemCard icon={Info} title="You can listen, not record">
        Recording is for people who translate or record in this project, and it is off while a language is archived. Ask a project lead.
      </ProblemCard>
    )
  } else if (got && keepProblem === 'space') {
    problem = (
      <ProblemCard icon={CircleAlert} danger title="Not saved: this phone is out of space">
        The take is still here, not lost. Free some space on the phone, then tap Save again.
      </ProblemCard>
    )
  } else if (!got && R.problem) {
    const cards = {
      blocked: { title: 'The microphone is blocked', text: MIC_STEPS },
      denied: { title: 'The microphone wasn’t allowed', text: 'Aquilla needs the microphone to record. Tap Record and choose Allow.' },
      unsupported: { title: 'This phone can’t record here', text: 'The app couldn’t find a microphone it can use. Upload a recording instead.' },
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
  let controls: ReactNode = null
  if (canRecord) {
    if (got) {
      controls = (
        <View className="flex-row gap-3">
          <Button size="lg" variant="secondary" className="flex-1" onPress={retake}>
            <Icon icon={RefreshCw} size={18} tone="foreground" />
            <Button.Label>Retake</Button.Label>
          </Button>
          <Button size="lg" className="flex-1 bg-audio" onPress={keep}>
            <Icon icon={Check} size={18} tone="audio-foreground" />
            <Button.Label>Save</Button.Label>
          </Button>
        </View>
      )
    } else {
      controls = (
        <View className="gap-2">
          {R.phase === 'idle' ? (
            <View className="flex-row gap-2">
              {hasTarget ? (
                <Button size="sm" variant="outline" className="flex-1" onPress={generate}>
                  <Icon icon={Sparkles} size={16} tone="muted" />
                  <Button.Label>Generate voice</Button.Label>
                </Button>
              ) : null}
              <Button size="sm" variant="outline" className="flex-1" onPress={() => void upload()}>
                <Icon icon={Upload} size={16} tone="muted" />
                <Button.Label>Upload</Button.Label>
              </Button>
            </View>
          ) : null}
          {R.phase === 'rec' ? (
            <Button size="lg" variant="danger" onPress={() => void R.stop()}>
              <Icon icon={Square} size={18} tone="danger-foreground" />
              <Button.Label>Stop</Button.Label>
            </Button>
          ) : R.phase === 'count' ? (
            <Button size="lg" variant="secondary" onPress={R.cancelCount}>
              Cancel
            </Button>
          ) : (
            <Button
              size="lg"
              className="bg-audio"
              isDisabled={R.phase === 'saving'}
              onPress={() => {
                R.setProblem(undefined)
                void R.start()
              }}
            >
              <Icon icon={R.problem ? RotateCcw : Mic} size={18} tone="audio-foreground" />
              <Button.Label>{R.problem ? 'Try again' : 'Record'}</Button.Label>
            </Button>
          )}
        </View>
      )
    }
  }

  const counter = `${at + 1} / ${lines.length}${win ? ` · window ${winLen.toFixed(2)}s` : ''}`
  const readSize = Math.round((filmShown ? 19 : 24) * Math.max(0.78, readScale(line.target)) * (store.settings.textScale ?? 1))

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: filmShown ? 0 : insets.top }}>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
      {filmShown ? (
        <View style={{ backgroundColor: '#000000', paddingTop: insets.top }}>
          <RecorderFilm lineId={line.id} recordingSince={recSince.current} reviewTake={got ? { key: reviewKey, trimStart: trim[0] } : undefined} onHide={() => audioStore.setSettings({ showFilm: false })} />
        </View>
      ) : null}

      {/* the line's reference and ×; ‹ 3 / 45 · window 4.80s › */}
      <View className="px-4 pb-2 pt-2">
        <View className="min-h-10 flex-row items-center gap-2">
          <Text className="flex-1 font-sans text-lg font-semibold leading-7 text-foreground" numberOfLines={1}>
            {ref}
          </Text>
          {film && win && !settings.showFilm ? (
            <Button size="sm" variant="ghost" onPress={() => audioStore.setSettings({ showFilm: true })}>
              <Icon icon={Maximize2} size={16} />
              <Button.Label>Show film</Button.Label>
            </Button>
          ) : null}
          <CloseButton onPress={close} isDisabled={R.phase === 'rec' || R.phase === 'count'} />
        </View>
        <View className="-ml-2 flex-row items-center">
          <Pressable accessibilityRole="button" accessibilityLabel="Previous line" disabled={at <= 0 || busy} onPress={() => goLine(-1)} className={`h-9 w-10 items-center justify-center ${at > 0 ? '' : 'opacity-30'}`}>
            <Icon icon={ChevronLeft} size={18} />
          </Pressable>
          <Text className={`font-mono text-xs leading-4 ${win && winLen < 1.5 ? 'text-warning' : 'text-muted'}`}>{counter}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Next line" disabled={at >= lines.length - 1 || busy} onPress={() => goLine(1)} className={`h-9 w-10 items-center justify-center ${at < lines.length - 1 ? '' : 'opacity-30'}`}>
            <Icon icon={ChevronRight} size={18} />
          </Pressable>
        </View>
      </View>
      <View className="h-px bg-separator" />

      <ScrollView className="flex-1" contentContainerClassName="pb-4">
        {showSource ? (
          <View className="px-4 pb-2 pt-3">
            <Text className="font-sans text-xs font-medium uppercase leading-4 text-muted">Source</Text>
            <Text className="mt-0.5 font-serif text-[15px] leading-6 text-slate" numberOfLines={5}>
              {line.source || '—'}
            </Text>
          </View>
        ) : null}

        <View className="px-4" style={{ paddingTop: showSource ? 4 : 12 }}>
          <View className="min-h-8 flex-row items-center gap-1">
            <Pressable disabled={!filmShown} onPress={() => setSourceWithFilm(!sourceWithFilm)} className="h-8 justify-center">
              <Text className="font-sans text-xs font-medium uppercase leading-4 text-muted">Read aloud</Text>
            </Pressable>
            {store.can('editTranslation') && hasTarget ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Edit the translation" onPress={editLine} className="h-8 w-8 items-center justify-center">
                <Icon icon={Pencil} size={15} />
              </Pressable>
            ) : null}
            <View className="flex-1" />
            {line.speaker ? (
              <Text className="shrink font-sans text-sm font-medium leading-5 text-foreground" numberOfLines={1}>
                {line.speaker}
              </Text>
            ) : null}
          </View>
          {hasTarget ? (
            <Text className="mb-3 mt-1 font-serif-text text-foreground" style={[{ fontSize: readSize, lineHeight: Math.round(readSize * 1.4) }, bibleFont(line.target)]}>
              {readable(line.target, false)}
            </Text>
          ) : (
            <View className="mb-3 mt-1 items-start gap-1">
              <Text className="font-sans text-base leading-6 text-muted">Not translated</Text>
              {store.can('editTranslation') ? (
                <Button size="sm" variant="ghost" className="-ml-3" onPress={editLine}>
                  Write the translation
                </Button>
              ) : null}
            </View>
          )}
        </View>

        <View className="gap-3 px-4 pb-4">
          {problem}
          {meter}
        </View>

        {/* Takes N · every take · track · format · settings, then the takes */}
        <View className="h-px bg-separator" />
        <View className="h-12 flex-row items-center gap-1 bg-surface-secondary pl-4 pr-2">
          <Text className="font-sans text-sm font-semibold leading-5 text-foreground">Takes</Text>
          <Text className="font-mono text-sm leading-5 text-muted">{` ${takes.length}`}</Text>
          <View className="flex-1" />
          <Pressable accessibilityRole="button" accessibilityLabel="Every take of this line" onPress={() => !busy && sheets.current?.takes(line.id)} className="h-10 w-10 items-center justify-center">
            <Icon icon={Layers} size={18} />
          </Pressable>
          {audioStore.tracks.length > 1 && canRecord ? (
            <Pressable accessibilityRole="button" onPress={() => sheets.current?.track(line.id)} className="h-10 flex-row items-center gap-1 px-1.5">
              <Text className="font-sans text-xs leading-4 text-muted" numberOfLines={1}>
                {track === 'main' ? 'Main track' : (audioStore.tracks.find((t) => t.id === track)?.name ?? track)}
              </Text>
              <Icon icon={ChevronDown} size={14} />
            </Pressable>
          ) : null}
          <View className="h-10 flex-row items-center gap-1 px-1.5">
            {got ? <Icon icon={Lock} size={12} /> : null}
            <Text className="font-mono text-[10px] leading-4 text-muted">{settings.wav ? 'WAV' : 'COMPRESSED'}</Text>
          </View>
          {canRecord ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Recording settings" onPress={() => sheets.current?.settings(!!got)} className="h-10 w-10 items-center justify-center">
              <Icon icon={SlidersHorizontal} size={18} />
            </Pressable>
          ) : null}
        </View>
        <View className="min-h-20 gap-2 bg-surface-secondary px-3 pb-3">
          {takes.length === 0 ? (
            <Text className="px-1 pt-1 font-sans text-sm leading-5 text-muted">No takes yet. Record one and it lands here.</Text>
          ) : (
            takes.map((t) => <TakeRow key={t.id} take={t} plays={playingTake?.id === t.id} onMenu={() => sheets.current?.take(t.id)} />)
          )}
        </View>
      </ScrollView>

      {controls ? (
        <View className="border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
          {controls}
        </View>
      ) : null}

      <Dialog isOpen={leaving !== undefined} onOpenChange={(open) => !open && setLeaving(undefined)}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content>
            <Dialog.Title>Unsaved take</Dialog.Title>
            <Dialog.Description>{`${ref}, ${(trim[1] - trim[0]).toFixed(1)} s, not saved yet. Discarding it can’t be undone.`}</Dialog.Description>
            <View className="mt-4 flex-row gap-3">
              <Button
                variant="secondary"
                className="flex-1"
                onPress={() => {
                  const go = leaving
                  setLeaving(undefined)
                  retake()
                  go?.()
                }}
              >
                Discard
              </Button>
              <Button
                className="flex-1"
                onPress={() => {
                  const go = leaving
                  setLeaving(undefined)
                  keep()
                  setTimeout(() => go?.(), 60)
                }}
              >
                Save take
              </Button>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
      <TakeSheets ref={sheets} onNewTake={() => void R.start()} onUpload={() => void upload()} />
    </View>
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

/** The laptop's DurationBar: what is kept against the line's window in the film; red once it runs over. */
export function DurationBar({ used, target }: { used: number; target: number }) {
  const c = useAudioColors()
  const over = used - target
  const r = target > 0 ? used / Math.max(used, target) : 0
  const mark = target > 0 ? target / Math.max(used, target) : 1
  const isOver = over > 0.05
  return (
    <View>
      <View className="h-2 overflow-hidden rounded bg-surface-tertiary">
        <View className="h-2 rounded" style={{ width: `${Math.min(100, Math.max(0, r * 100))}%`, backgroundColor: isOver ? c.red : c.take }} />
        <View className="absolute bottom-0 top-0 w-px bg-foreground/40" style={{ left: `${Math.min(99.7, mark * 100)}%` }} />
      </View>
      <View className="mt-1 flex-row items-center gap-2">
        <Text className={`font-sans text-xs leading-4 ${isOver ? 'text-danger' : 'text-muted'}`}>{tenths(used)}</Text>
        <View className="flex-1" />
        {isOver ? <Text className="font-sans text-xs leading-4 text-danger">{`+${over.toFixed(1)}s`}</Text> : null}
        <Text className="font-sans text-xs leading-4 text-muted">{`target ${tenths(target)}`}</Text>
      </View>
    </View>
  )
}

/** A take drawn as its timeline chip: the track's green wash, the full waveform, ✓✓ when approved (violet for AI). */
function TakeChip({ take, height }: { take: Take; height: number }) {
  const c = useAudioColors()
  const audio = useAudio()
  const ai = take.by === 'ai'
  return (
    <View className="flex-row items-center gap-1 rounded-lg border px-1.5" style={{ height, backgroundColor: ai ? c.aiWash : c.takeWash, borderColor: ai ? c.aiEdge : c.takeEdge }}>
      <View className="flex-1">
        <Wave levels={audio.waveform(take)} height={height - 10} color={ai ? c.ai : c.takeInk} />
      </View>
      {audio.isApproved(take) ? <Icon icon={CheckCheck} size={16} tone="success" /> : null}
    </View>
  )
}

/**
 * A take row (TakesStrip): play, a small full waveform, the name and length (tap for the take's menu), the approve
 * ticks, use this take, and delete. The take that plays for the line has a green ring.
 */
function TakeRow({ take, plays, onMenu }: { take: Take; plays: boolean; onMenu: () => void }) {
  const c = useAudioColors()
  const audio = useAudio()
  const play = usePlayTake(take)
  const ai = take.by === 'ai'
  const approved = audio.isApproved(take)
  const mine = audio.approvedByMe(take)
  const send = audio.sendState(take.id)
  const approve = () => {
    if (!audio.canApprove) return notify('Approving is for Reviewers and up.')
    const why = mine ? undefined : audio.whyNotApprove(take)
    if (why) return notify(why)
    audio.setApproved(take.id, !mine)
    notify(mine ? 'Your approval is taken back.' : `${take.name} approved.`)
  }
  return (
    <View className="h-14 flex-row items-center gap-1 rounded-xl border bg-surface pr-1" style={{ borderColor: plays ? (ai ? c.ai : c.take) : 'transparent', borderWidth: plays ? 2 : 1 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={play.isPlaying ? 'Pause' : `Play ${take.name}`} onPress={play.toggle} className="h-12 w-11 items-center justify-center">
        <Icon icon={play.isPlaying ? Pause : Play} size={18} tone="foreground" />
      </Pressable>
      <View className="h-8 w-16 justify-center overflow-hidden rounded-md px-1" style={{ backgroundColor: ai ? c.aiWash : c.takeWash }}>
        <Wave levels={audio.waveform(take)} height={26} progress={play.progress} color={ai ? c.ai : c.takeInk} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${take.name} menu`} onPress={onMenu} className="h-12 min-w-0 flex-1 flex-row items-center gap-1.5 pl-2">
        <Text className="shrink font-sans text-sm font-medium leading-5 text-foreground" numberOfLines={1}>
          {take.name}
        </Text>
        <Text className="font-sans text-xs leading-4 text-muted">{`${playedLength(take).toFixed(1)}s`}</Text>
        {send === 'refused' ? <Icon icon={CircleAlert} size={14} tone="danger" /> : send !== 'sent' ? <Icon icon={Cloud} size={14} /> : null}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={mine ? 'Take back my approval' : 'Approve'} onPress={approve} className="h-12 w-10 items-center justify-center">
        <Icon icon={CheckCheck} size={18} tone={approved ? 'success' : 'muted'} />
      </Pressable>
      {!plays && audio.canRecord ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Use this take"
          onPress={() => {
            const u = audio.choose(take.id)
            if (u) notify(`${take.name} plays for the line now.`, { label: 'Undo', run: () => u.run() })
          }}
          className="h-12 w-10 items-center justify-center"
        >
          <Icon icon={Check} size={18} />
        </Pressable>
      ) : null}
      {audio.canRecord ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Delete take"
          onPress={() => {
            const u = audio.remove(take.id)
            if (u) notify(`${take.name} deleted.`, { label: 'Undo', run: () => u.run() })
          }}
          className="h-12 w-10 items-center justify-center"
        >
          <Icon icon={Trash2} size={17} />
        </Pressable>
      ) : null}
    </View>
  )
}
