'use no memo'
// Listen (the NitroUI app's screens/audio/ListenScreen.tsx), built like a podcast player (q204): the line that plays
// set large on top, a solid player at the bottom in thumb reach, and one wide button that approves and plays the next
// line (q205). Below the line card, the chapter's meter (tap a segment to jump) and every line with its recording
// state. Playing lives in the ListenQueue (data/listen.ts), so it carries on in the slim player when this is left.

import { readable } from '../data/footnotes'
import { bibleFont } from '../components/bibleFont'
import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import type { BottomSheetRef } from 'heroui-native'
import { Button, Dialog, Tabs } from 'heroui-native'
import { CheckCheck, ChevronLeft, ChevronRight, Circle, Ellipsis, Gauge, Info, ListChecks, ListOrdered, MapPin, Mic, Pause, Play, Repeat, SkipBack, SkipForward, Sparkles, Undo2 } from 'lucide-react-native'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAudioColors } from '../components/audio/colors'
import { TakeSheets, type TakeSheetsHandle } from '../components/audio/TakeSheets'
import { Wave } from '../components/audio/Wave'
import { Icon } from '../components/Icon'
import { Group, Row, SwitchRow } from '../components/rows'
import { Sheet } from '../components/Sheet'
import { notify } from '../components/toast'
import { clock, playedLength } from '../data/audio'
import { approveButton, listenKey, recordingWords, type ListenMode } from '../data/listen'
import { lineRef, type Line } from '../data/types'
import { player, usePlayback } from '../platform/audio'
import { useAudio, useListen, useProject, useSession } from '../state/app'
import { plural } from '../data/words'

function joinNames(names: string[]) {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function useIsPlaying(lineId: string) {
  return useSyncExternalStore(player.subscribe, () => {
    const s = player.get()
    return s.key === listenKey(lineId) && s.isPlaying
  })
}

export default function ListenPage() {
  const session = useSession()
  if (!session.project || !session.audio) return null
  return <Listen />
}

function Listen() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { lineId: openedOn } = useLocalSearchParams<{ lineId: string }>()
  const store = useProject()
  const audio = useAudio()
  const listen = useListen()!
  const ls = listen.get()
  const takeSheets = useRef<TakeSheetsHandle>(null)
  const options = useRef<BottomSheetRef>(null)
  const [optionsStep, setOptionsStep] = useState<'options' | 'speed'>('options')
  const [askUnheard, setAskUnheard] = useState(false)

  useEffect(() => {
    listen.open(openedOn)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedOn])

  const lineId = ls.lineId ?? openedOn
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const file = chapter ? store.file(chapter.fileId) : undefined
  const lines = chapter ? store.chapterLines(chapter.id) : []

  if (!line || !chapter || !file) {
    return (
      <View className="flex-1 items-center justify-center bg-background p-8">
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="font-sans text-base leading-6 text-muted">This line isn’t here any more.</Text>
      </View>
    )
  }

  const synced = store.status.kind === 'synced' && audio.status.waiting === 0
  const statusWords = synced ? 'synced' : !store.isOnline ? `offline, ${store.waitingCount + audio.status.waiting} waiting` : 'saving…'
  const modes: { key: ListenMode; label: string }[] = [
    { key: 'takes', label: `${file.targetLanguage} takes` },
    { key: 'source', label: file.sourceLanguage.replace(/\s*\(.*\)$/, '') },
    { key: 'both', label: 'Both' },
  ]
  const setMode = (m: ListenMode) => {
    listen.setMode(m)
    if (m !== 'takes') notify(`This file has no ${modes[1]!.label} recording yet, so Listen plays the ${file.targetLanguage} takes.`)
  }
  const approveNow = (id: string) => {
    const take = audio.playing(id)
    const r = listen.approve(id)
    const l = store.line(id)
    if (r && take) notify(`${take.name} approved for ${l ? lineRef(chapter, l) : ''}${r.movedOn ? '. Playing the next line.' : '.'}`, { label: 'Undo', run: r.undo })
  }

  type Item = { kind: 'card' | 'meter' | 'row'; key: string; line?: Line; first?: boolean; last?: boolean }
  const items: Item[] = [{ kind: 'card', key: `card:${lineId}` }, { kind: 'meter', key: 'meter' }, ...lines.map((l, i) => ({ kind: 'row' as const, key: l.id, line: l, first: i === 0, last: i === lines.length - 1 }))]

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Stack.Screen options={{ headerShown: false }} />
      <View className="h-16 flex-row items-center gap-2 px-2">
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} className="h-12 w-12 items-center justify-center">
          <Icon icon={ChevronLeft} size={26} tone="foreground" />
        </Pressable>
        <View className="min-w-0 flex-1">
          <Text className="font-serif-strong text-[21px] leading-[30px] text-foreground">Listen</Text>
          <View className="flex-row items-center gap-1.5">
            <View className={`h-2 w-2 rounded-full ${synced ? 'bg-success' : store.isOnline ? 'bg-muted' : 'bg-warning'}`} />
            <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>{`${chapter.title} · ${statusWords}`}</Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Listening options"
          onPress={() => {
            setOptionsStep('options')
            void options.current?.present()
          }}
          className="h-12 w-12 items-center justify-center"
        >
          <Icon icon={Ellipsis} size={22} tone="foreground" />
        </Pressable>
      </View>

      <View className="px-3 pb-2">
        <Tabs value={ls.mode} onValueChange={(v) => setMode(v as ListenMode)}>
          <Tabs.List className="w-full">
            <Tabs.Indicator />
            {modes.map((m) => (
              <Tabs.Trigger key={m.key} value={m.key} className="flex-1">
                <Tabs.Label numberOfLines={1}>{m.label}</Tabs.Label>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs>
      </View>

      <LegendList
        data={items}
        keyExtractor={(x) => x.key}
        getItemType={(x) => x.kind}
        estimatedItemSize={64}
        extraData={`${store.getRevision()}|${audio.getRevision()}|${ls.lineId}`}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
        renderItem={({ item }) => (item.kind === 'card' ? <LineCardBig lineId={lineId} /> : item.kind === 'meter' ? <ChapterMeter chapterId={chapter.id} /> : <LineRow line={item.line!} first={!!item.first} last={!!item.last} current={ls.lineId === item.line!.id} />)}
      />

      <PlayerPanel line={line} lines={lines} onAskUnheard={() => setAskUnheard(true)} onTakes={() => takeSheets.current?.takes(line.id)} onSpeed={() => { setOptionsStep('speed'); void options.current?.present() }} />

      <Dialog isOpen={askUnheard} onOpenChange={setAskUnheard}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content>
            <Dialog.Title>Approve without listening?</Dialog.Title>
            <Dialog.Description>{`You haven’t played ${audio.playing(line.id)?.name ?? 'this take'} yet. An approval says the recording says the line well; listening first takes a few seconds.`}</Dialog.Description>
            <View className="mt-4 flex-row gap-3">
              <Button variant="secondary" className="flex-1" onPress={() => { setAskUnheard(false); approveNow(line.id) }}>
                Approve anyway
              </Button>
              <Button className="flex-1" onPress={() => { setAskUnheard(false); void listen.play(line.id, { playOn: false }) }}>
                Listen first
              </Button>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
      <ListenOptions sheetRef={options} step={optionsStep} onStep={setOptionsStep} chapterId={chapter.id} />
      <TakeSheets ref={takeSheets} onNewTake={() => router.push({ pathname: '/record/[lineId]', params: { lineId: line.id } })} onUpload={() => router.push({ pathname: '/record/[lineId]', params: { lineId: line.id } })} />
    </View>
  )
}

/** The line card: reference and "line 5 of 10", the source, the text state with its own button, the translation large. */
function LineCardBig({ lineId }: { lineId: string }) {
  const store = useProject()
  const listen = useListen()!
  const [showAll, setShowAll] = useState(false)
  const isPlaying = useIsPlaying(lineId)
  const line = store.line(lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const lines = store.chapterLines(chapter.id)
  const at = lines.findIndex((l) => l.id === lineId)
  const ref = line.kind === 'heading' ? 'Heading' : `${chapter.number}:${line.verse}`
  const names = line.validations.map((v) => (v.by === store.me.id ? 'you' : (store.person(v.by)?.name ?? v.by)))
  const mine = line.validations.some((v) => v.by === store.me.id)
  const hasText = line.target.trim() !== ''
  const canValidate = store.can('validate')
  const validated = line.validations.length > 0
  const toggle = () => {
    if (!canValidate) return notify(store.whyNot('validate'))
    const r = store.toggleValidation(lineId)
    if (r.ok) notify(r.validated ? `Validated ${lineRef(chapter, line)}` : `Removed my validation of ${lineRef(chapter, line)}`, { label: 'Undo', run: () => store.undo() })
    else notify(r.reason)
  }
  const longSource = line.source.length > 90
  return (
    <View className={`mb-3.5 overflow-hidden rounded-3xl border-2 bg-surface ${isPlaying ? 'border-audio' : 'border-transparent'}`}>
      <View className="bg-line-source px-4 pb-3 pt-3.5">
        <View className="mb-1.5 flex-row items-center gap-4">
          <Text className="font-sans text-base font-semibold leading-6 text-audio">{ref}</Text>
          <Text className="font-sans text-sm leading-5 text-muted">{`line ${at + 1} of ${lines.length}`}</Text>
          <View className="flex-1" />
          <Pressable accessibilityLabel="Previous line" onPress={() => listen.prev()} className="h-9 w-9 items-center justify-center">
            <Icon icon={ChevronLeft} size={20} />
          </Pressable>
          <Pressable accessibilityLabel="Next line" onPress={() => listen.next()} className="h-9 w-9 items-center justify-center">
            <Icon icon={ChevronRight} size={20} />
          </Pressable>
        </View>
        <Text className="font-serif text-base leading-6 text-slate" numberOfLines={showAll || !longSource ? undefined : 2}>
          {line.source}
        </Text>
        {longSource ? (
          <Button size="sm" variant="ghost" className="-ml-3 self-start" onPress={() => setShowAll(!showAll)}>
            <Button.Label className="font-semibold text-accent">{showAll ? 'Show less' : 'Show all'}</Button.Label>
          </Button>
        ) : null}
      </View>
      {hasText ? (
        <View className="flex-row items-center gap-2 px-4 py-1.5">
          <Pressable onPress={() => notify(validated ? `Validated by ${joinNames(names)}.` : 'Nobody has validated this text yet.')} className="min-h-11 flex-1 flex-row items-center gap-1.5">
            <Icon icon={validated ? CheckCheck : Circle} size={18} tone={validated ? 'success' : 'warning'} />
            <Text className={`shrink font-sans text-sm font-medium leading-5 ${validated ? 'text-success' : 'text-warning'}`}>{validated ? `Validated by ${joinNames(names)}` : 'Text not validated yet'}</Text>
          </Pressable>
          <Button size="sm" variant="outline" isDisabled={!canValidate} onPress={toggle}>
            {!canValidate ? 'Reviewers validate' : mine ? 'Remove mine' : validated ? 'Add mine' : 'Validate text'}
          </Button>
        </View>
      ) : (
        <View className="min-h-12 flex-row items-center gap-1.5 px-4">
          <Icon icon={Circle} size={18} />
          <Text className="font-sans text-sm font-medium leading-5 text-muted">No translation yet: the source is read</Text>
        </View>
      )}
      <View className="h-px bg-separator" />
      <Text className="px-4 pb-5 pt-3 font-serif-text text-[23px] leading-9 text-foreground" style={bibleFont(hasText ? line.target : line.source)}>{hasText ? readable(line.target, false) : line.source}</Text>
    </View>
  )
}

/** The chapter's meter (one segment per line, tap to jump), its legend and the count. */
function ChapterMeter({ chapterId }: { chapterId: string }) {
  const store = useProject()
  const audio = useAudio()
  const listen = useListen()!
  const lines = store.chapterLines(chapterId)
  const shown = lines.length > 40 ? lines.filter((_, i) => i % Math.ceil(lines.length / 40) === 0) : lines
  const colour = (l: Line) => {
    const t = audio.playing(l.id)
    return !t ? 'bg-surface-tertiary' : audio.isApproved(t) ? 'bg-progress-audio-validated' : 'bg-progress-audio-recorded'
  }
  const approved = lines.filter((l) => {
    const t = audio.playing(l.id)
    return t && audio.isApproved(t)
  }).length
  const jump = (id: string) => (listen.isPlaying() ? void listen.play(id) : listen.open(id))
  return (
    <View className="px-1 pb-3">
      <View className="h-7 flex-row items-center gap-[3px]">
        {shown.map((l) => (
          <Pressable key={l.id} accessibilityLabel={`Go to line ${l.verse ?? ''}`} onPress={() => jump(l.id)} className="h-7 flex-1 justify-center">
            <View className={`h-2 rounded ${colour(l)}`} />
          </Pressable>
        ))}
      </View>
      <Text className="mt-0.5 font-sans text-sm font-semibold leading-5 text-progress-audio-validated">{`${approved} of ${plural(lines.length, 'recording')} approved`}</Text>
      <View className="mt-1.5 flex-row flex-wrap items-center gap-3.5">
        <Legend className="bg-progress-audio-validated" label="approved" />
        <Legend className="bg-progress-audio-recorded" label="to check" />
        <Legend className="bg-surface-tertiary" label="not recorded" />
      </View>
    </View>
  )
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <View className="flex-row items-center gap-1.5">
      <View className={`h-3 w-3 rounded-sm ${className}`} />
      <Text className="font-sans text-sm leading-5 text-muted">{label}</Text>
    </View>
  )
}

/** One line: its number, its words on one line, and its recording state with the take's length. */
function LineRow({ line, first, last, current }: { line: Line; first: boolean; last: boolean; current: boolean }) {
  const store = useProject()
  const audio = useAudio()
  const listen = useListen()!
  const take = audio.playing(line.id)
  const words = recordingWords(audio, take, (id) => store.person(id)?.name ?? id)
  const tone = words.tone === 'approved' ? 'text-progress-audio-validated' : words.tone === 'check' ? 'text-warning' : 'text-muted'
  const short = words.tone === 'approved' ? 'Approved' : words.tone === 'check' ? (take && take.approvals.length > 0 ? words.words : 'Not approved yet') : 'Not recorded yet'
  return (
    <Pressable
      onPress={() => (listen.isPlaying() ? void listen.play(line.id) : listen.open(line.id))}
      className={`min-h-16 flex-row items-center gap-3.5 px-4 py-2 ${current ? 'bg-audio/10' : 'bg-surface'} ${first ? 'rounded-t-3xl' : ''} ${last ? 'rounded-b-3xl' : ''} ${first ? '' : 'border-t border-separator'}`}
    >
      <Text className="w-8 font-sans text-base font-semibold leading-6 text-audio">{line.kind === 'heading' ? 'H' : String(line.verse ?? '')}</Text>
      <View className="min-w-0 flex-1">
        <Text className="font-serif-text text-[17px] leading-7 text-foreground" style={bibleFont(line.target.trim() ? line.target : line.source)} numberOfLines={1}>
          {line.target.trim() ? readable(line.target, false) : line.source}
        </Text>
        <View className="mt-0.5 flex-row items-center gap-1">
          {words.tone === 'approved' ? <Icon icon={CheckCheck} size={15} tone="audio" /> : null}
          <Text className={`font-sans text-sm font-medium leading-5 ${tone}`} numberOfLines={1}>
            {take ? `${short} · ${playedLength(take).toFixed(1)} s` : short}
          </Text>
        </View>
      </View>
    </Pressable>
  )
}

/** The solid player: the recording's state and the take, the scrubber with times, the controls, the wide button. */
function PlayerPanel({ line, lines, onAskUnheard, onTakes, onSpeed }: { line: Line; lines: Line[]; onAskUnheard: () => void; onTakes: () => void; onSpeed: () => void }) {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const c = useAudioColors()
  const store = useProject()
  const audio = useAudio()
  const listen = useListen()!
  const ls = listen.get()
  const playback = usePlayback()
  const [width, setWidth] = useState(200)
  const take = audio.playing(line.id)
  const takes = audio.takes(line.id)
  const key = listenKey(line.id)
  const mine = playback.key === key
  const isPlaying = mine && playback.isPlaying
  const length = take ? playedLength(take) : 0
  const elapsed = take && mine ? Math.max(0, Math.min(length, playback.position - take.trim[0])) : 0
  const words = recordingWords(audio, take, (id) => store.person(id)?.name ?? id)
  const at = lines.findIndex((l) => l.id === line.id)
  const next = listen.neighbour(line.id, 1)
  const button = approveButton(audio, take, !!listen.neighbour(line.id, 1, audio.settings.skipEmpty))
  const who = take ? (take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)) : ''
  const textChanged = take?.textWhenRecorded !== undefined && take.textWhenRecorded !== line.target
  const stateTone = words.tone === 'approved' ? 'audio' : words.tone === 'check' ? 'warning' : 'muted'

  const onWide = () => {
    if (button.kind === 'record') router.push({ pathname: '/record/[lineId]', params: { lineId: line.id } })
    else if (button.kind === 'blocked') notify(button.why ?? button.label)
    else if (button.kind === 'remove') {
      const undo = listen.removeApproval(line.id)
      if (undo) notify('Your approval is taken back.', { label: 'Undo', run: undo })
    } else if (take && !listen.hasHeard(take.id)) onAskUnheard()
    else {
      const r = listen.approve(line.id)
      if (r && take) notify(`${take.name} approved${r.movedOn ? '. Playing the next line.' : '.'}`, { label: 'Undo', run: r.undo })
    }
  }

  return (
    <View className="rounded-t-3xl border-t border-border bg-surface px-4 pt-4 shadow-lg" style={{ paddingBottom: insets.bottom + 14 }}>
      <View className="min-h-12 flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-1.5">
            <Icon icon={words.tone === 'approved' ? CheckCheck : words.tone === 'check' ? Circle : Mic} size={19} tone={stateTone} />
            <Text className={`shrink font-sans text-base font-semibold leading-6 ${words.tone === 'approved' ? 'text-audio' : words.tone === 'check' ? 'text-warning' : 'text-muted'}`} numberOfLines={1}>
              {take ? words.words : 'No recording on this line'}
            </Text>
          </View>
          <Text className={`mt-0.5 font-sans text-sm leading-5 ${textChanged ? 'text-warning' : 'text-muted'}`} numberOfLines={1}>
            {take ? `${take.name} · ${who} · ${length.toFixed(1)} s · ${textChanged ? 'text changed since' : 'not checked yet'}` : 'Record it with the button below, or skip to the next'}
          </Text>
        </View>
        {take ? (
          <Button size="sm" variant="ghost" onPress={onTakes}>
            <Button.Label className="font-semibold text-accent">{`Takes (${takes.length})`}</Button.Label>
            <Icon icon={ChevronRight} size={16} tone="accent" />
          </Button>
        ) : null}
      </View>

      <View className="mt-1 h-14 flex-row items-center gap-2">
        <Text className="w-12 font-sans text-sm leading-5 text-muted">{clock(elapsed)}</Text>
        {take ? (
          <Pressable
            accessibilityLabel="Jump in the recording"
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            onPress={(e) => listen.seekTo(Math.max(0, Math.min(1, e.nativeEvent.locationX / Math.max(1, width))))}
            className="h-11 flex-1 justify-center"
          >
            <Wave levels={audio.waveform(take)} height={36} progress={mine ? elapsed / Math.max(0.01, length) : 0} color={take.by === 'ai' ? c.ai : c.takeInk} />
          </Pressable>
        ) : (
          <View className="h-10 flex-1 items-center justify-center rounded-xl border border-dashed border-border">
            <Text className="font-sans text-sm leading-5 text-muted">Nothing to play on this line</Text>
          </View>
        )}
        <Text className="w-12 text-right font-sans text-sm leading-5 text-muted">{clock(length)}</Text>
      </View>

      <View className="mb-3 mt-2 flex-row items-center justify-between">
        <Pressable accessibilityRole="button" accessibilityLabel="Speed" onPress={onSpeed} className="h-12 w-14 items-center justify-center">
          <Text className={`font-sans text-base font-semibold leading-6 ${audio.settings.speed === 1 ? 'text-muted' : 'text-audio'}`}>{`${audio.settings.speed}×`}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous" disabled={at <= 0 && !mine} onPress={() => listen.prev()} className={`h-14 w-14 items-center justify-center ${at <= 0 && !mine ? 'opacity-30' : ''}`}>
          <Icon icon={SkipBack} size={28} tone="foreground" />
        </Pressable>
        <Button size="lg" isIconOnly className="h-16 w-16 rounded-full bg-audio" accessibilityLabel={isPlaying ? 'Pause' : 'Play'} onPress={() => (take ? listen.toggle() : notify('Nothing recorded on this line yet.'))}>
          <Icon icon={isPlaying ? Pause : Play} size={30} tone="audio-foreground" />
        </Button>
        <Pressable accessibilityRole="button" accessibilityLabel="Next" disabled={!next} onPress={() => listen.next()} className={`h-14 w-14 items-center justify-center ${next ? '' : 'opacity-30'}`}>
          <Icon icon={SkipForward} size={28} tone="foreground" />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Repeat line" onPress={() => listen.setRepeat(!ls.repeat)} className={`h-14 w-16 items-center justify-center gap-0.5 rounded-xl ${ls.repeat ? 'bg-audio/15' : ''}`}>
          <Icon icon={Repeat} size={19} tone={ls.repeat ? 'audio' : 'muted'} />
          <Text className={`font-sans text-[10px] leading-3 ${ls.repeat ? 'text-audio' : 'text-muted'}`}>Repeat line</Text>
        </Pressable>
      </View>

      <View className="flex-row gap-2.5">
        <Button size="lg" className={`flex-1 ${button.kind === 'approve' || button.kind === 'record' ? 'bg-audio' : ''}`} variant={button.kind === 'approve' || button.kind === 'record' ? 'primary' : 'secondary'} onPress={onWide}>
          <Icon icon={button.kind === 'approve' ? CheckCheck : button.kind === 'remove' ? Undo2 : button.kind === 'record' ? Mic : Info} size={18} tone={button.kind === 'approve' || button.kind === 'record' ? 'accent-foreground' : 'foreground'} />
          <Button.Label>{button.label}</Button.Label>
        </Button>
        {button.kind === 'record' && next ? (
          <Button size="lg" variant="secondary" onPress={() => listen.next()}>
            Next ›
          </Button>
        ) : null}
      </View>
    </View>
  )
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]

/** Listening options and Speed, in the one sheet (Speed is a step of its own when opened from the player). */
function ListenOptions({ sheetRef, step, onStep, chapterId }: { sheetRef: React.RefObject<BottomSheetRef | null>; step: 'options' | 'speed'; onStep: (s: 'options' | 'speed') => void; chapterId: string }) {
  const store = useProject()
  const audio = useAudio()
  const listen = useListen()
  const chapter = store.chapter(chapterId)
  const file = store.file(chapter.fileId)
  const s = audio.settings
  const set = (p: Parameters<typeof audio.setSettings>[0]) => audio.setSettings(p)
  const unrecorded = store.chapterLines(chapter.id).filter((l) => !audio.playing(l.id)).length
  if (step === 'speed') {
    return (
      <Sheet sheetRef={sheetRef} title="Speed" sub="Takes, source and film together">
        <Group>
          {SPEEDS.map((r) => (
            <Row
              key={r}
              title={`${r}×`}
              sub={r === 1 ? 'Normal' : undefined}
              trailing={s.speed === r ? <Icon icon={CheckCheck} tone="audio" /> : undefined}
              onPress={() => {
                listen?.setSpeed(r)
                void sheetRef.current?.dismiss()
              }}
            />
          ))}
        </Group>
      </Sheet>
    )
  }
  return (
    <Sheet sheetRef={sheetRef} title="Listening" sub={`${chapter.title} · ${file.targetLanguage}`}>
      <Group label="Yours, on this phone">
        <SwitchRow icon={ListOrdered} title="Skip lines with nothing to play" sub={s.skipEmpty ? 'Goes straight to the next recorded line' : 'Off: playing stops there so you can record it'} value={s.skipEmpty} onChange={(v) => set({ skipEmpty: v })} />
        <SwitchRow icon={CheckCheck} title="Approve, then play the next" sub="Checks a chapter in one go" value={s.approveThenNext} onChange={(v) => set({ approveThenNext: v })} />
        <SwitchRow icon={MapPin} title="Follow the line that plays" sub="Keeps it at the top" value={s.follow} onChange={(v) => set({ follow: v })} />
        <SwitchRow icon={Gauge} title="Full-quality voices" sub={s.fullQuality ? 'On: original files' : 'Off: smaller files, start faster'} value={s.fullQuality} onChange={(v) => set({ fullQuality: v })} />
        <Row icon={Gauge} title="Speed" right={`${s.speed}×`} next onPress={() => onStep('speed')} />
      </Group>
      <Group label="This chapter">
        <Row icon={ListChecks} title="Check every take against the text" sub="Runs on the server; comes with the transcription work" onPress={() => notify('Checking takes against the text runs on the server and comes with the transcription work.')} />
        <Row icon={Sparkles} title="AI voice for lines with no recording" sub={unrecorded === 1 ? '1 line' : `${unrecorded} lines`} onPress={() => notify('AI voice takes come with the Voices and Library work.')} />
      </Group>
    </Sheet>
  )
}
