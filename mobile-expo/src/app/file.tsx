'use no memo'
// The React Compiler would cache what this reads from the project store, whose object never changes identity; it
// re-renders on every store change instead (useProject subscribes), and the list binds rows lazily.

// A file (mock-up "work"): ‹ the chapter and project, Select; then the laptop's editor bar — History, and the four
// modes kept together (meeting Dec 14: Text, Media, Transcribe, Agent, in desktop's order and names). Text is the
// line list: the chapter's name and meter, one card per line (components/file/LineCard.tsx), the end of the chapter.
// The dock sits at the bottom in the thumb zone: Search, ‹, the chapter name (opens Chapters), ›, ⋯ (File options).
// While selecting, the selection bar takes its place. Every menu opens from the bottom (option B sheets).
//
// Params: projectId, and optionally fileId / chapterId / lineId to open at a place (Inbox, Comments, a link).

import { LegendList, type LegendListRef } from '@legendapp/list/react-native'
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Spinner, Tabs } from 'heroui-native'
import { AudioWaveform, Bot, Captions, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, EyeOff, History, Pencil, Search, Sparkles } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BackHandler, Keyboard, KeyboardAvoidingView, Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AgentView } from '../components/agent/AgentView'
import { CardActionsContext, LineCard, type CardActions, type CardData } from '../components/file/LineCard'
import { copyLines, plural } from '../components/file/copy'
import { FileSheets, type FileSheetsHandle } from '../components/file/FileSheets'
import { LineSheet, type LineSheetHandle } from '../components/file/LineSheet'
import { InPlaceSession } from '../components/file/InPlace'
import { InPlaceHub, type InPlaceActions } from '../components/file/inPlaceHub'
import { TranscribeView } from '../components/audio/TranscribeView'
import { ReadingView } from '../components/file/ReadingView'
import { Icon } from '../components/Icon'
import { notify, report } from '../components/toast'
import { MiniPlayer } from '../components/audio/MiniPlayer'
import { splitLineId } from '../data/cells'
import type { ProjectStore } from '../data/store'
import { lineState, shortChapterName, type LineState } from '../data/types'
import { useApp, useProject, useSession, useUi } from '../state/app'
import { firstOpenChapter, showChapter } from '../state/open'
import { MediaView } from '../components/audio/MediaView'

type Mode = 'text' | 'media' | 'transcribe' | 'agent'
const MODES: { key: Mode; label: string; icon: typeof Pencil }[] = [
  { key: 'text', label: 'Text', icon: Pencil },
  { key: 'media', label: 'Media', icon: AudioWaveform },
  { key: 'transcribe', label: 'Transcribe', icon: Captions },
  { key: 'agent', label: 'Agent', icon: Bot },
]

type Item =
  | { kind: 'hero'; key: string }
  | { kind: 'start'; key: string; firstLineId?: string; firstRef: string }
  | { kind: 'line'; key: string; d: CardData }
  | { kind: 'hidden'; key: string; count: number }
  | { kind: 'end'; key: string }

export default function FileScreen() {
  const params = useLocalSearchParams<{ projectId: string; fileId?: string; chapterId?: string; lineId?: string; mode?: Mode }>()
  const session = useSession()
  const { ui } = useApp()
  const store = session.open.kind === 'open' && session.open.projectId === params.projectId ? session.project : undefined

  // Opened from a link or a notice: open the project, then the place
  useEffect(() => {
    let live = true
    void (async () => {
      const s = store ?? (await session.openProject(params.projectId))
      if (!live || !s) return
      // No file in the link (an old link, or the app reloaded on this page): the one shown last, else the first
      const fileId =
        params.fileId ?? (params.lineId?.includes('|') ? splitLineId(params.lineId).fileId : undefined) ?? (ui.get().fileId || Object.keys(s.project.files)[0])
      if (fileId && s.project.files[fileId] && (ui.get().fileId !== fileId || !s.project.chapters[ui.get().chapterId])) {
        if (s.fileState(fileId).kind !== 'ready') await s.loadFile(fileId)
        const line = params.lineId ? s.line(params.lineId) : undefined
        const ch = line?.chapterId ?? (params.chapterId && s.project.chapters[params.chapterId] ? params.chapterId : firstOpenChapter(s, fileId))
        if (ch) showChapter(session, ui, s, fileId, ch, params.lineId)
      }
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.projectId, params.fileId, params.lineId])

  const uiState = useUi()[0]
  const ready = store && uiState.fileId && store.project.files[uiState.fileId] && store.project.chapters[uiState.chapterId]
  if (!ready) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-background">
        <Stack.Screen options={{ headerShown: false }} />
        {session.open.kind === 'failed' ? <Text className="px-8 text-center font-sans text-base leading-6 text-foreground">{session.open.message}</Text> : <Spinner />}
      </View>
    )
  }
  return <File initialMode={params.mode ?? 'text'} />
}

function File({ initialMode }: { initialMode: Mode }) {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const app = useApp()
  const { session } = app
  const store = useProject()
  const [ui, uiStore] = useUi()
  const [mode, setMode] = useState<Mode>(initialMode === 'transcribe' ? 'text' : initialMode)
  const [mediaHistory, setMediaHistory] = useState(false)
  const [reading, setReading] = useState(false)
  const lineSheet = useRef<LineSheetHandle>(null)
  const fileSheets = useRef<FileSheetsHandle>(null)
  const list = useRef<LegendListRef>(null)
  const chapter = store.chapter(ui.chapterId)
  const file = store.file(ui.fileId)
  const settings = store.settings
  const selecting = ui.selection !== undefined
  // q324: the one line written in place on its card (undefined: none). The session beside the list holds it.
  const [inPlace, setInPlace] = useState<string | undefined>()
  const hub = useRef<InPlaceHub>(null)
  if (!hub.current) hub.current = new InPlaceHub()
  const endInPlace = useCallback(() => {
    Keyboard.dismiss()
    setInPlace(undefined)
  }, [])
  // Before anything else takes the line (an editor, the recorder, a line menu's action): save and let go now, so the
  // card's later cleanup can't release a hold the next screen has taken
  const leaveInPlace = useCallback(() => {
    if (!hub.current?.e) return
    hub.current.e.release()
    setInPlace(undefined)
  }, [])
  // Another chapter, mode, Select or the reading view: the card closes (its words are saved as it goes)
  useEffect(() => {
    setInPlace(undefined)
  }, [ui.chapterId, mode, selecting, reading])

  // Live: the others see which file the phone has open
  useEffect(() => {
    if (ui.fileId) session.live?.setPresence({ fileId: ui.fileId })
  }, [session, ui.fileId])

  // Android Back leaves Select first, then the reading view, then the file
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (hub.current?.e) {
          endInPlace()
          return true
        }
        if (uiStore.get().selection) {
          uiStore.stopSelecting()
          return true
        }
        if (reading) {
          setReading(false)
          return true
        }
        return false
      })
      return () => sub.remove()
    }, [uiStore, reading, endInPlace]),
  )

  const actions = useMemo<CardActions>(
    () => ({
      // q324: a tap writes in place on the card; the full-screen editor is its expand button and the line's menu
      open: (lineId) => setInPlace(lineId),
      menu: (lineId, half) => {
        // the words held on a card written in place save first, so the sheet acts on them
        hub.current?.flush()
        lineSheet.current?.open(lineId, half)
      },
      toggleValidation: (lineId) => {
        const r = store.toggleValidation(lineId)
        const line = store.line(lineId)
        const ref = line ? `${store.chapter(line.chapterId).title}:${line.verse ?? ''}` : ''
        report(r, r.ok && r.validated ? `Validated ${ref}` : `Removed my validation of ${ref}`, () => store.undo())
      },
      draft: (lineId) => report(store.draftWithAI([lineId], 'empty-only'), 'AI drafted this line. Check it, then validate.', () => store.undo()),
      comments: (lineId) => {
        hub.current?.flush()
        lineSheet.current?.open(lineId, 'comments')
      },
      history: (lineId) => {
        hub.current?.flush()
        lineSheet.current?.open(lineId, 'history')
      },
      tick: (lineId) => uiStore.toggleTick(lineId),
      audio: (lineId, what) => {
        if (what === 'record') {
          leaveInPlace()
          return router.push({ pathname: '/record/[lineId]', params: { lineId } })
        }
        // a card's play: this line's take, straight away, through Listen's queue (one line only), so the slim
        // player shows it and Open Listen goes on from there
        const listen = app.listen
        if (!session.audio?.playing(lineId)) notify('This line has no recording yet. Tap the mic to record it.')
        else if (listen?.isPlaying(lineId)) listen.toggle()
        else void listen?.play(lineId, { playOn: false })
      },
      inPlace: hub.current ?? undefined,
    }),
    [router, store, uiStore, app, session, leaveInPlace],
  )

  // The rows: the chapter's hero, a start card for an untouched chapter, the lines (hidden runs folded), the end
  const all = store.chapterLines(chapter.id, true)
  const items: Item[] = [{ kind: 'hero', key: `hero:${chapter.id}` }]
  const verses = all.filter((l) => l.kind === 'verse')
  // the start card writes the first verse that has a card on screen
  const firstShown = verses.find((l) => !l.isHidden || settings.showHiddenLines) ?? verses[0]
  if (verses.length > 0 && verses.every((l) => lineState(l) === 'empty')) items.push({ kind: 'start', key: `start:${chapter.id}`, firstLineId: firstShown?.id, firstRef: `${chapter.number}:${firstShown?.verse ?? 1}` })
  let hiddenRun: string[] = []
  const flushHidden = () => {
    if (hiddenRun.length > 0) items.push({ kind: 'hidden', key: `hidden:${hiddenRun[0]}`, count: hiddenRun.length })
    hiddenRun = []
  }
  for (const line of all) {
    if (line.isHidden && !settings.showHiddenLines) {
      hiddenRun.push(line.id)
      continue
    }
    flushHidden()
    items.push({
      kind: 'line',
      key: line.id,
      d: {
        line,
        state: lineState(line),
        number: line.kind === 'heading' ? 'Heading' : String(line.verse ?? ''),
        isTicking: selecting,
        isTicked: ui.selection?.has(line.id) ?? false,
        focus: ui.focus?.lineId === line.id ? ui.focus.half : undefined,
        scale: settings.textScale,
        showNumbers: settings.lineNumbers,
        showLabels: settings.lineLabels,
        showBackTranslation: settings.showBackTranslation,
        showFootnotes: settings.footnotes === 'Shown',
        highlightComments: settings.highlightOpenComments,
        remoteBy: line.remoteChange?.by,
        editingBy: store.editingBy(line.id),
        canValidate: store.can('validate'),
        isMineValidated: line.validations.some((v) => v.by === store.me.id),
      },
    })
  }
  flushHidden()
  items.push({ kind: 'end', key: `end:${chapter.id}` })

  // Bring a line into view (after the editor's Done, Search, Next unfinished, a sheet's ‹ ›)
  const reveal = ui.reveal
  useEffect(() => {
    if (!reveal) return
    const at = reveal.lineId === '__top' ? 0 : items.findIndex((x) => x.key === reveal.lineId)
    if (at < 0) return
    const id = setTimeout(() => void list.current?.scrollToIndex({ index: at, animated: false, viewPosition: 0.15 }), 50)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.nonce])

  // The line written in place lost its card (hidden, removed): close it, so no bar is left with nothing to type into
  const inPlaceShown = !inPlace || items.some((x) => x.key === inPlace)
  useEffect(() => {
    if (!inPlaceShown) setInPlace(undefined)
  }, [inPlaceShown])
  // Keep the card written in place just above the keyboard (after it comes up, and as the line grows)
  const scrollTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(scrollTimer.current), [])
  const showInPlace = () => {
    const at = items.findIndex((x) => x.key === inPlace)
    clearTimeout(scrollTimer.current)
    if (at >= 0) scrollTimer.current = setTimeout(() => void list.current?.scrollToIndex({ index: at, animated: true, viewPosition: 1 }), 60)
  }
  const showInPlaceRef = useRef(showInPlace)
  showInPlaceRef.current = showInPlace
  useEffect(() => {
    if (!inPlace) return
    showInPlaceRef.current()
    const sub = Keyboard.addListener('keyboardDidShow', () => showInPlaceRef.current())
    return () => sub.remove()
  }, [inPlace])
  const inPlaceActions: InPlaceActions = {
    done: endInPlace,
    expand: () => {
      const lineId = hub.current?.e?.lineId
      if (!lineId) return
      // save and let the line go first, so the full-screen editor holds it with the same words
      hub.current?.e?.release()
      setInPlace(undefined)
      router.push({ pathname: '/editor/[lineId]', params: { lineId } })
    },
    next: () => {
      const lines = store.chapterLines(chapter.id)
      const next = lines[lines.findIndex((l) => l.id === inPlace) + 1]
      if (next) setInPlace(next.id)
      else endInPlace()
    },
    grew: () => showInPlaceRef.current(),
  }

  const ids = file.chapterIds
  const at = ids.indexOf(chapter.id)
  const step = (delta: number) => {
    const next = ids[at + delta]
    if (next) {
      uiStore.set({ chapterId: next, selection: undefined, reveal: undefined })
      void list.current?.scrollToOffset({ offset: 0, animated: false })
    }
  }

  const header = selecting ? (
    <View className="h-14 flex-row items-center gap-3 pl-5 pr-3">
      <View className="min-w-0 flex-1">
        <Text className="font-sans text-lg font-semibold leading-7 text-foreground" numberOfLines={1}>{`${ui.selection?.size ?? 0} selected`}</Text>
        <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
          {chapter.title}
        </Text>
      </View>
      <Button variant="ghost" onPress={() => uiStore.stopSelecting()}>
        <Button.Label className="font-semibold text-accent">Done</Button.Label>
      </Button>
    </View>
  ) : (
    <View className="h-14 flex-row items-center gap-1 pl-1 pr-3">
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} className="h-12 w-12 items-center justify-center">
        <Icon icon={ChevronLeft} size={26} tone="foreground" />
      </Pressable>
      <View className="min-w-0 flex-1">
        <Text className="font-sans text-[20px] font-semibold leading-7 text-foreground" numberOfLines={1}>
          {reading ? `Reading ${chapter.title}` : chapter.title}
        </Text>
        <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
          {store.project.name.includes(file.targetLanguage) ? store.project.name : [store.project.name, file.targetLanguage].filter(Boolean).join(' · ')}
        </Text>
      </View>
      {reading ? (
        <Button variant="ghost" onPress={() => setReading(false)}>
          <Button.Label className="font-semibold text-accent">Done</Button.Label>
        </Button>
      ) : mode === 'text' ? (
        <Button variant="ghost" onPress={() => uiStore.startSelecting()}>
          <Button.Label className="font-semibold text-accent">Select</Button.Label>
        </Button>
      ) : null}
    </View>
  )

  return (
    <CardActionsContext.Provider value={actions}>
      {/* The phone draws edge to edge, so the window doesn't shrink for the keyboard: while a card is written in
          place the page makes room itself, and the bar sits on the keyboard */}
      <KeyboardAvoidingView behavior="padding" enabled={!!inPlace} className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
        <Stack.Screen options={{ headerShown: false }} />
        {header}
        {selecting || reading ? null : (
          <View className="flex-row items-center gap-2 px-3 pb-2">
            <Button variant="secondary" isIconOnly accessibilityLabel="Undo history" onPress={() => (mode === 'media' ? setMediaHistory((o) => !o) : fileSheets.current?.open('undo'))}>
              <Icon icon={History} tone="foreground" />
            </Button>
            <Tabs
              value={mode}
              onValueChange={(v) => setMode(v as Mode)}
              className="flex-1"
            >
              <Tabs.List className="w-full">
                <Tabs.Indicator />
                {/* Four equal slots that never change size, each with its icon over its name (q312): only the
                    indicator moves, so it can't chase a tab that grows as it is picked (the old morph went wrong
                    on Transcribe, the longest name) */}
                {MODES.map((m) => (
                  <Tabs.Trigger key={m.key} value={m.key} className="flex-1 px-0.5 py-1" accessibilityLabel={m.label}>
                    <View className="items-center gap-0.5">
                      <Icon icon={m.icon} size={18} tone={m.key === mode ? 'foreground' : 'muted'} />
                      <Tabs.Label numberOfLines={1} className="text-xs leading-4">{m.label}</Tabs.Label>
                    </View>
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
            </Tabs>
          </View>
        )}

        {mode === 'agent' && !reading ? (
          <AgentView onShowLine={() => setMode('text')} />
        ) : mode === 'transcribe' && !reading ? (
          <TranscribeView chapterId={chapter.id} />
        ) : mode === 'media' ? (
          <MediaView chapterId={chapter.id} historyOpen={mediaHistory} onCloseHistory={() => setMediaHistory(false)} />
        ) : reading ? (
          <ReadingView store={store} chapterId={chapter.id} />
        ) : (
          <LegendList
            ref={list}
            data={items}
            keyExtractor={(x) => x.key}
            getItemType={(x) => x.kind}
            estimatedItemSize={220}
            recycleItems
            extraData={store.getRevision()}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingTop: 4, paddingBottom: inPlace ? 12 : insets.bottom + 96 }}
            renderItem={({ item }) => {
              switch (item.kind) {
                case 'hero':
                  return <Hero store={store} chapterId={chapter.id} />
                case 'start':
                  return <StartCard store={store} chapterTitle={chapter.title} firstRef={item.firstRef} onStart={() => item.firstLineId && setInPlace(item.firstLineId)} chapterId={chapter.id} />
                case 'line':
                  return <LineCard d={item.d} />
                case 'hidden':
                  return (
                    <Pressable accessibilityRole="button" onPress={() => store.updateSettings({ showHiddenLines: true })} className="mx-3 mb-3 h-11 flex-row items-center gap-2 px-4">
                      <Icon icon={EyeOff} size={18} />
                      <Text className="font-sans text-sm leading-5 text-muted">{`${plural(item.count, 'hidden line', 'hidden lines')} ·`}</Text>
                      <Text className="font-sans text-sm font-medium leading-5 text-accent">Show</Text>
                    </Pressable>
                  )
                case 'end':
                  return <EndOfChapter store={store} chapterId={chapter.id} nextTitle={ids[at + 1] ? store.chapter(ids[at + 1]!).title : undefined} onNext={() => step(1)} />
              }
            }}
          />
        )}

        <InPlaceSession store={store} lineId={inPlace} hub={hub.current} actions={inPlaceActions} />
        {mode === 'text' && !reading && !selecting && !inPlace ? <MiniPlayer bottom={12 + 64 + 8} /> : null}
        {mode === 'text' && !reading && !inPlace ? (
          selecting ? (
            <SelectionBar onMore={() => fileSheets.current?.open('selection')} />
          ) : (
            <Dock
              chapterName={shortChapterName(chapter.title)}
              validated={store.chapterStats(chapter.id)}
              failed={store.status.kind === 'failed'}
              onSearch={() => router.push('/search')}
              onPrev={at > 0 ? () => step(-1) : undefined}
              onNext={at < ids.length - 1 ? () => step(1) : undefined}
              onChapters={() => fileSheets.current?.open('chapters')}
              onMenu={() => fileSheets.current?.open('menu')}
              onRetry={() => void store.syncNow()}
            />
          )
        ) : null}
        <LineSheet ref={lineSheet} beforeLeave={leaveInPlace} />
        <FileSheets ref={fileSheets} onReading={() => setReading(true)} />
      </KeyboardAvoidingView>
    </CardActionsContext.Provider>
  )
}

/**
 * The chapter's name large (Literata, one of the two serif display titles, q325), its line-by-line meter in text progress blue (q311, Sam Dec 17: text progress is
 * blue everywhere, as on Home, Overview, the chapter list and the computer: dark blue validated, pale blue translated
 * and waiting for a check, violet AI draft), the counts in words, and, once the chapter has
 * recordings, a second plum meter with its own counts (the NitroUI design).
 */
function Hero({ store, chapterId }: { store: ProjectStore; chapterId: string }) {
  const c = store.chapter(chapterId)
  const d = store.chapterStats(chapterId)
  const states = store
    .chapterLines(chapterId, true)
    .filter((l) => !l.isHidden && l.kind === 'verse')
    .map(lineState)
  const meter = meterOf(states)
  const colour: Record<LineState, string> = { validated: 'bg-progress-text-validated', translated: 'bg-progress-text-translated', ai: 'bg-state-ai', empty: 'bg-surface-tertiary' }
  const rest: string[] = []
  if (d.translated > 0) rest.push(`${d.translated} to check`)
  if (d.ai > 0) rest.push(`${d.ai} AI ${d.ai === 1 ? 'draft' : 'drafts'}`)
  if (d.empty > 0 && d.empty < d.total) rest.push(`${d.empty} empty`)
  return (
    <View className="px-5 pb-4 pt-1">
      <Text className="font-display text-[36px] leading-[51px] text-foreground">{c.title}</Text>
      <View className="mb-1.5 mt-2 h-2 flex-row gap-[3px]">
        {meter.map((s, i) => (
          <View key={i} className={`flex-1 rounded-full ${colour[s]}`} />
        ))}
      </View>
      <RecordingMeter store={store} chapterId={chapterId} part="bars" />
      {d.empty === d.total ? (
        <Text className="font-sans text-[15px] leading-5 text-muted">{`0 of ${d.total} translated`}</Text>
      ) : (
        <Text className="font-sans text-[15px] leading-6 text-muted">
          <Text className="font-semibold text-progress-text-validated">{`${d.validated} of ${d.total} validated`}</Text>
          {rest.length ? `, ${rest.join(', ')}` : ''}
        </Text>
      )}
      <RecordingMeter store={store} chapterId={chapterId} part="words" />
    </View>
  )
}

/**
 * The chapter's recordings: plum segments (approved, to check, not recorded) grouped like the text meter, and the
 * counts in words. It listens to the recordings itself (the page re-renders on text changes only), so approving in
 * Listen or recording a line shows here straight away.
 */
function RecordingMeter({ store, chapterId, part }: { store: ProjectStore; chapterId: string; part: 'bars' | 'words' }) {
  const session = useSession()
  const audio = session.audio
  useSyncExternalStore(audio?.subscribe ?? noSubscribe, audio?.getRevision ?? noRevision)
  if (!audio) return null
  const takes = store
    .chapterLines(chapterId, true)
    .filter((l) => !l.isHidden && l.kind === 'verse')
    .map((l) => audio.playing(l.id))
  if (!takes.some((t) => t)) return null
  const states: RecState[] = takes.map((t) => (!t ? 'none' : audio.isApproved(t) ? 'approved' : 'check'))
  const approved = states.filter((x) => x === 'approved').length
  const toCheck = states.filter((x) => x === 'check').length
  const toRecord = states.length - approved - toCheck
  if (part === 'bars') {
    const colour: Record<RecState, string> = { approved: 'bg-audio', check: 'bg-progress-audio-recorded', none: 'bg-surface-tertiary' }
    return (
      <View className="mb-2 h-2 flex-row gap-[3px]">
        {groupWorst(states, REC_ORDER).map((x, i) => (
          <View key={i} className={`flex-1 rounded-full ${colour[x]}`} />
        ))}
      </View>
    )
  }
  const rest = [toCheck ? `${toCheck} to check` : '', toRecord ? `${toRecord} to record` : ''].filter(Boolean)
  return (
    <Text className="font-sans text-[15px] leading-6 text-muted">
      <Text className="font-semibold text-audio">{`${approved} of ${takes.length} recordings approved`}</Text>
      {rest.length ? `, ${rest.join(', ')}` : ''}
    </Text>
  )
}

type RecState = 'none' | 'check' | 'approved'
const REC_ORDER: RecState[] = ['none', 'check', 'approved']
const noSubscribe = () => () => undefined
const noRevision = () => 0

const METER_MAX = 30
/** Up to 30 segments; a long chapter's lines are grouped, each group showing its worst state (worst first in order). */
function groupWorst<T>(states: T[], order: T[]): T[] {
  if (states.length <= METER_MAX) return states
  const out: T[] = []
  const per = states.length / METER_MAX
  for (let i = 0; i < METER_MAX; i++) {
    const group = states.slice(Math.floor(i * per), Math.floor((i + 1) * per))
    out.push(order.find((s) => group.includes(s)) ?? order[0]!)
  }
  return out
}
function meterOf(states: LineState[]): LineState[] {
  return groupWorst(states, ['empty', 'ai', 'translated', 'validated'])
}

/** An untranslated chapter says so once, with Start and Draft. */
function StartCard({ store, chapterTitle, firstRef, onStart, chapterId }: { store: ProjectStore; chapterTitle: string; firstRef: string; onStart: () => void; chapterId: string }) {
  const draft = () => {
    const ids = store.chapterLines(chapterId).map((l) => l.id)
    const r = store.draftWithAI(ids, 'empty-only')
    report(r, `AI drafted ${plural(r.ok ? (r.count ?? 0) : 0, 'line', 'lines')}. Check each one, then validate.`, () => store.undo())
  }
  return (
    <View className="mx-3 mb-3 gap-3 rounded-3xl bg-surface p-4 shadow-surface">
      <View className="gap-1">
        <Text className="font-sans text-[21px] font-semibold leading-7 text-foreground">{`Nothing in ${chapterTitle} is translated yet`}</Text>
        <Text className="font-sans text-sm leading-5 text-muted">Write the first line yourself, or let AI draft the chapter for you to check.</Text>
      </View>
      <View className="flex-row gap-2">
        <Button className="flex-1" onPress={onStart}>
          <Icon icon={Pencil} size={18} tone="accent-foreground" />
          <Button.Label>{`Start at ${firstRef}`}</Button.Label>
        </Button>
        <Button className="flex-1" variant="secondary" isDisabled={!store.can('draftAI')} onPress={draft}>
          <Icon icon={Sparkles} size={18} tone="ai" />
          <Button.Label className="text-ai">Draft</Button.Label>
        </Button>
      </View>
    </View>
  )
}

function EndOfChapter({ store, chapterId, nextTitle, onNext }: { store: ProjectStore; chapterId: string; nextTitle?: string; onNext: () => void }) {
  const s = store.chapterStats(chapterId)
  const finished = s.total > 0 && s.validated === s.total
  const c = store.chapter(chapterId)
  return (
    <View className="items-center gap-3 px-6 pb-4 pt-6">
      {finished ? (
        <>
          <View className="h-16 w-16 items-center justify-center rounded-full bg-success/15">
            <Icon icon={CheckCheck} size={32} tone="success" />
          </View>
          <Text className="text-center font-sans text-lg font-semibold leading-7 text-foreground">{`Every line in ${c.title} is validated`}</Text>
          {!store.isOnline && store.waitingCount > 0 ? <Text className="text-center font-sans text-sm leading-5 text-muted">{`${plural(store.waitingCount, 'change is', 'changes are')} saved on this phone and will send when you are back online.`}</Text> : null}
        </>
      ) : null}
      {nextTitle ? (
        <Button variant={finished ? 'primary' : 'secondary'} onPress={onNext}>
          {`Go on to ${nextTitle}`}
        </Button>
      ) : null}
    </View>
  )
}

/** The dock, in the thumb zone: Search, ‹, the chapter (opens Chapters), ›, ⋯ (File options). */
function Dock(props: {
  chapterName: string
  validated: { validated: number; translated: number; ai: number; total: number }
  failed: boolean
  onSearch: () => void
  onPrev?: () => void
  onNext?: () => void
  onChapters: () => void
  onMenu: () => void
  onRetry: () => void
}) {
  const insets = useSafeAreaInsets()
  const s = props.validated
  const v = s.total ? (s.validated / s.total) * 100 : 0
  const t = s.total ? ((s.translated + s.ai) / s.total) * 100 : 0
  return (
    <View className="absolute left-3 right-3 h-16 flex-row items-center gap-1 rounded-3xl border border-border bg-surface px-2 shadow-md" style={{ bottom: insets.bottom + 12 }}>
      <DockButton icon={Search} label="Search" onPress={props.onSearch} />
      <DockButton icon={ChevronLeft} label="Previous chapter" onPress={props.onPrev} />
      <Pressable accessibilityRole="button" accessibilityLabel={`${props.chapterName}, chapters`} onPress={props.onChapters} className="min-w-0 flex-1 items-center justify-center py-1.5">
        <View className="flex-row items-center gap-0.5">
          <Text className="shrink font-sans text-[17px] font-semibold leading-6 text-foreground" numberOfLines={1}>
            {props.chapterName}
          </Text>
          <Icon icon={ChevronDown} size={16} />
        </View>
        <View className="mt-1 h-1 w-20 flex-row overflow-hidden rounded-full bg-surface-tertiary">
          <View className="bg-progress-text-validated" style={{ width: `${v}%` }} />
          <View className="bg-progress-text-translated" style={{ width: `${t}%` }} />
        </View>
      </Pressable>
      {props.failed ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Sending failed. Try again" onPress={props.onRetry} className="h-6 w-6 items-center justify-center">
          <View className="h-2.5 w-2.5 rounded-full bg-danger" />
        </Pressable>
      ) : null}
      <DockButton icon={ChevronRight} label="Next chapter" onPress={props.onNext} />
      <DockButton icon={Ellipsis} label="File options" onPress={props.onMenu} />
    </View>
  )
}

function DockButton({ icon, label, onPress }: { icon: typeof Search; label: string; onPress?: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={!onPress} onPress={onPress} className={`h-12 w-11 items-center justify-center rounded-2xl active:bg-default ${onPress ? '' : 'opacity-30'}`}>
      <Icon icon={icon} size={23} tone="foreground" />
    </Pressable>
  )
}

/** Replaces the dock while lines are ticked: Validate, Copy (or Translate when all are empty), More. */
function SelectionBar({ onMore }: { onMore: () => void }) {
  const insets = useSafeAreaInsets()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const ids = [...(ui.selection ?? [])]
  const lines = ids.map((id) => store.line(id)).filter((l) => l !== undefined)
  const allEmpty = lines.length > 0 && lines.every((l) => lineState(l) === 'empty')
  const none = lines.length === 0
  const validate = () => {
    const r = store.validate(ids)
    report(r, `Validated ${plural(r.ok ? (r.count ?? 0) : 0, 'line', 'lines')}`, () => store.undo())
    if (r.ok) uiStore.stopSelecting()
  }
  const translate = () => {
    const r = store.draftWithAI(ids, 'empty-only')
    report(r, `AI drafted ${plural(r.ok ? (r.count ?? 0) : 0, 'line', 'lines')}`, () => store.undo())
    if (r.ok) uiStore.stopSelecting()
  }
  return (
    <View className="absolute left-3 right-3 flex-row gap-2 rounded-3xl bg-bar p-2 shadow-md" style={{ bottom: insets.bottom + 12 }}>
      <Button className="flex-1" isDisabled={none || allEmpty || !store.can('validate')} onPress={validate}>
        <Icon icon={CheckCheck} size={18} tone="accent-foreground" />
        <Button.Label>Validate</Button.Label>
      </Button>
      {allEmpty ? (
        <Button className="flex-1 bg-bar-button" variant="secondary" onPress={translate}>
          <Icon icon={Sparkles} size={18} tone="bar-ai" />
          <Button.Label className="text-bar-foreground">Translate</Button.Label>
        </Button>
      ) : (
        <Button className="flex-1 bg-bar-button" variant="secondary" isDisabled={none} onPress={() => copyLines(store.chapterLines(ui.chapterId).filter((l) => ui.selection?.has(l.id)), 'target')}>
          <Button.Label className="text-bar-foreground">Copy</Button.Label>
        </Button>
      )}
      <Button className="flex-1 bg-bar-button" variant="secondary" onPress={onMore}>
        <Button.Label className="text-bar-foreground">More</Button.Label>
      </Button>
    </View>
  )
}
