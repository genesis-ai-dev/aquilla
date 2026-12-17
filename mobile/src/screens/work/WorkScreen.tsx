'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// The work screen (mock-up "work"): header, then a list whose first item is the big chapter title and its
// line-by-line meter (q185: they scroll away with the text), then one card per line, then the end of the chapter.
// The dock floats over the bottom. Only the cards on screen are drawn (NitroUI's recycling List), so a 176-line
// chapter scrolls like a 6-line one.

import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import {
  createListDataSource,
  GestureRecognizerState,
  List,
  PanGestureRecognizer,
  useSafeAreaInsets,
  View,
  type ListItem,
} from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../../design/aquilla'
import { lineState, type LineState } from '../../data/types'
import { splitLineId } from '../../data/cells'
import { useApp, useAudio, useProject, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { BigButton, HeaderButton, Pressable } from '../../ui/parts'
import { ChapterTop } from '../chapterTop'
import { OfflineStrip } from '../../ui/frame'
import { T } from '../../ui/T'
import { MiniPlayer } from '../audio/listenSheets'
import { copyLines, Dock, SelectionBar, ToastView, useChapterStep, useRealRefresh } from '../common'
import { CardActionsContext, LineCard, type CardActions, type CardData } from './LineCard'

type HeroData = { title: string; meter: LineState[]; validated: number; total: number; toCheck: number; ai: number; empty: number }
type StartData = { chapterTitle: string; firstLineId?: string; firstRef: string }
type EndData = { finished: boolean; chapterTitle: string; nextTitle?: string; waiting: number; isOffline: boolean }

type Items = {
  hero: HeroData
  start: StartData
  line: CardData
  hidden: { lineId: string; count: number }
  end: EndData
}

const METER_MAX = 30

/** One segment per line; a long chapter groups lines so the meter keeps at most 30 segments. */
function meterOf(states: LineState[]): LineState[] {
  if (states.length <= METER_MAX) return states
  const out: LineState[] = []
  const per = states.length / METER_MAX
  for (let i = 0; i < METER_MAX; i++) {
    const group = states.slice(Math.floor(i * per), Math.floor((i + 1) * per))
    // A group shows its least-finished line, so nothing unfinished hides
    const order: LineState[] = ['empty', 'ai', 'translated', 'validated']
    out.push(order.find((s) => group.includes(s)) ?? 'empty')
  }
  return out
}

export function WorkScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const { store, audio: audioStore, listen, session } = useApp()
  useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const step = useChapterStep()
  const chapter = store.chapter(ui.chapterId)
  const file = store.file(ui.fileId)
  const settings = store.settings
  const isViewer = store.me.role === 'viewer'
  const real = useRealRefresh()

  // Live: the others see which file the phone has open (data/live.ts)
  useEffect(() => {
    if (ui.fileId) session.live?.setPresence({ fileId: ui.fileId })
  }, [session, ui.fileId])

  // Leaving Select with the system back gesture, as with Done
  useLayoutEffect(() => {
    nav.setOptions({ onAndroidBackPress: ui.selection ? () => uiStore.stopSelecting() : undefined })
  }, [nav, ui.selection, uiStore])

  const actions = useMemo<CardActions>(
    () => ({
      open: (lineId) => nav.navigate('Editor', { lineId }),
      menu: (lineId, half) => {
        uiStore.set({ focus: { lineId, half }, swipedOpen: undefined })
        // Keep the outlined card in view above the half sheet
        uiStore.reveal(lineId)
        nav.navigate('LineMenu', { lineId, half })
      },
      toggleValidation: (lineId) => {
        const r = store.toggleValidation(lineId)
        const line = store.line(lineId)
        const ref = line ? `${store.chapter(line.chapterId).title}:${line.verse}` : ''
        if (r.ok) uiStore.toast(r.validated ? `Validated ${ref}` : `Removed my validation of ${ref}`, { label: 'Undo', run: () => store.undo() })
        else uiStore.toast(r.reason)
      },
      draft: (lineId) => {
        const r = store.draftWithAI([lineId], 'empty-only')
        if (r.ok) uiStore.toast('AI drafted this line. Check it, then validate.', { label: 'Undo', run: () => store.undo() })
        else uiStore.toast(r.reason)
      },
      comments: (lineId) => {
        uiStore.set({ swipedOpen: undefined, focus: { lineId, half: 'target' } })
        nav.navigate('Comments', { lineId })
      },
      history: (lineId) => {
        uiStore.set({ focus: { lineId, half: 'target' } })
        nav.navigate('History', { lineId })
      },
      tick: (lineId) => uiStore.toggleTick(lineId),
      swipeOpen: (lineId) => uiStore.set({ swipedOpen: lineId }),
      audio: (lineId, what) => {
        if (what === 'record') {
          nav.navigate('Record', { lineId })
          return
        }
        // A card's play: this line's take, straight away, through Listen's queue (one line only), so the slim
        // player above the dock shows it and Open Listen goes on from there
        if (!audioStore.playing(lineId)) uiStore.toast('This line has no recording yet. Tap the mic to record it.')
        else if (listen.isPlaying(lineId)) listen.toggle()
        else void listen.play(lineId, { playOn: false })
      },
    }),
    [nav, store, uiStore, audioStore, listen],
  )

  const dataSource = useMemo(
    () =>
      createListDataSource<Items>({
        isContentEqualByType: {
          line: (a, b) => {
            const x = a.data
            const y = b.data
            return (
              x.line === y.line &&
              x.isTicked === y.isTicked &&
              x.isTicking === y.isTicking &&
              x.focus === y.focus &&
              x.isSwipedOpen === y.isSwipedOpen &&
              x.scale === y.scale &&
              x.showNumbers === y.showNumbers &&
              x.showLabels === y.showLabels &&
              x.showBackTranslation === y.showBackTranslation &&
              x.highlightComments === y.highlightComments &&
              x.canValidate === y.canValidate
            )
          },
        },
      }),
    [],
  )

  // Rebuild the rows from the project and the UI state. Unchanged rows keep their cells.
  const rev = store.getRevision()
  useEffect(() => {
    const all = store.chapterLines(chapter.id, true)
    const visible = all.filter((l) => !l.isHidden || settings.showHiddenLines)
    const stats = store.chapterStats(chapter.id)
    const items: ListItem<Items>[] = []
    items.push({
      type: 'hero',
      key: chapter.id,
      data: {
        title: chapter.title,
        meter: meterOf(all.filter((l) => !l.isHidden && l.kind === 'verse').map(lineState)),
        validated: stats.validated,
        total: stats.total,
        toCheck: stats.translated,
        ai: stats.ai,
        empty: stats.empty,
      },
    })
    const verses = all.filter((l) => l.kind === 'verse')
    if (verses.length > 0 && verses.every((l) => lineState(l) === 'empty')) {
      items.push({ type: 'start', key: chapter.id, data: { chapterTitle: chapter.title, firstLineId: verses[0]?.id, firstRef: `${chapter.number}:${verses[0]?.verse ?? 1}` } })
    }
    let hiddenRun: string[] = []
    const flushHidden = () => {
      if (hiddenRun.length > 0) items.push({ type: 'hidden', key: hiddenRun[0]!, data: { lineId: hiddenRun[0]!, count: hiddenRun.length } })
      hiddenRun = []
    }
    for (const line of all) {
      if (line.isHidden && !settings.showHiddenLines) {
        hiddenRun.push(line.id)
        continue
      }
      flushHidden()
      if (!visible.includes(line)) continue
      items.push({
        type: 'line',
        key: line.id,
        data: {
          line,
          state: lineState(line),
          number: line.kind === 'heading' ? 'Heading' : String(line.verse ?? ''),
          isTicking: ui.selection !== undefined,
          isTicked: ui.selection?.has(line.id) ?? false,
          focus: ui.focus?.lineId === line.id ? ui.focus.half : undefined,
          isSwipedOpen: ui.swipedOpen === line.id,
          scale: settings.textScale,
          showNumbers: settings.lineNumbers,
          showLabels: settings.lineLabels,
          showBackTranslation: settings.showBackTranslation,
          highlightComments: settings.highlightOpenComments,
          remoteBy: line.remoteChange?.by,
          editingBy: store.othersEditing[splitLineId(line.id).cellId],
          canValidate: store.can('validate'),
          isMineValidated: line.validations.some((v) => v.by === store.me.id),
        },
      })
    }
    flushHidden()
    const nextId = file.chapterIds[file.chapterIds.indexOf(chapter.id) + 1]
    items.push({
      type: 'end',
      key: chapter.id,
      data: {
        finished: stats.total > 0 && stats.validated === stats.total,
        chapterTitle: chapter.title,
        nextTitle: nextId ? store.chapter(nextId).title : undefined,
        waiting: store.waitingCount,
        isOffline: !store.isOnline,
      },
    })
    dataSource.replaceData(items)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, ui.chapterId, ui.selection, ui.focus, ui.swipedOpen, dataSource])

  // Two fingers down the cards starts Select (as in iPhone Mail and Files)
  const twoFinger = useMemo(() => {
    const g = new PanGestureRecognizer()
    g.minimumNumberOfTouches = 2
    g.maximumNumberOfTouches = 2
    g.onPan = (r) => {
      if (r.state === GestureRecognizerState.Began && !uiStore.get().selection) uiStore.startSelecting()
    }
    return g
  }, [uiStore])
  useEffect(() => () => twoFinger.dispose(), [twoFinger])

  const renderers = useMemo(
    () => ({
      hero: ({ item }: { item: ListItem<Items, 'hero'> }) => <Hero d={item.data} />,
      start: ({ item }: { item: ListItem<Items, 'start'> }) => <StartCard d={item.data} />,
      line: ({ item }: { item: ListItem<Items, 'line'> }) => <LineCard d={item.data} />,
      hidden: ({ item }: { item: ListItem<Items, 'hidden'> }) => <HiddenRow d={item.data} />,
      end: ({ item }: { item: ListItem<Items, 'end'> }) => <EndOfChapter d={item.data} onNext={step.next} />,
    }),
    [step.next],
  )

  // The selection bar's Copy: the ticked lines' translations, in chapter order
  const copy = () => {
    const ticked = ui.selection ?? new Set<string>()
    copyLines(uiStore, store.chapterLines(ui.chapterId).filter((l) => ticked.has(l.id)), 'target')
  }
  const selecting = ui.selection !== undefined
  const reveal = ui.reveal

  return (
    <CardActionsContext.Provider value={actions}>
      <View style={{ background: p.mist }} layout={{ flex: 1 }}>
        <OfflineStrip />
        {selecting ? (
          // Selecting: the count and Done, as before
          <View layout={{ height: metrics.headerHeight, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 14 }}>
            <View layout={{ flex: 1, minWidth: 0 }}>
              <T t="headerTitle" color={p.ink} numberOfLines={1}>{`${ui.selection?.size ?? 0} selected`}</T>
              <T t="headerSub" color={p.quiet} numberOfLines={1} layout={{ marginTop: 2 }}>{chapter.title}</T>
            </View>
            <HeaderButton label="Done" onPress={() => uiStore.stopSelecting()} />
          </View>
        ) : (
          // Dec 12: the laptop's bar (History, then Text · Media · Transcribe · Agent); Select stays at the top right
          // (the laptop's checkbox column), the reading view moved to File options → View & navigate
          <ChapterTop view="text" right={<HeaderButton label="Select" onPress={() => uiStore.startSelecting()} />} />
        )}
        {isViewer ? <ViewerNote /> : null}
        <List
          dataSource={dataSource}
          renderers={renderers}
          gestureRecognizers={[twoFinger]}
          estimatedItemSize={260}
          anchorItem={reveal ? (reveal.lineId === '__top' ? { type: 'hero', key: chapter.id } : { type: 'line', key: reveal.lineId, alignment: 0.1 }) : undefined}
          contentPadding={{ left: metrics.gutter, right: metrics.gutter, top: 4, bottom: insets.bottom + metrics.dockBottom + metrics.dockHeight + 24 }}
          refreshControl={{ refreshing: real.refreshing, tintColor: p.blue, onRefresh: () => void real.refresh() }}
          layout={{ flex: 1 }}
        />
        {selecting ? null : <MiniPlayer />}
        {selecting ? <SelectionBar onCopy={copy} /> : <Dock />}
        <ToastView ui={ui} uiStore={uiStore} />
      </View>
    </CardActionsContext.Provider>
  )
}

/** .hero — the chapter's name set large, its line-by-line meter, and the counts in words. */
function Hero({ d }: { d: HeroData }) {
  const p = usePalette()
  const color: Record<LineState, string> = { validated: p.leaf, translated: p.leafSoft, ai: p.violetSoft, empty: p.track }
  const rest: string[] = []
  if (d.toCheck > 0) rest.push(`${d.toCheck} to check`)
  if (d.ai > 0) rest.push(`${d.ai} AI ${d.ai === 1 ? 'draft' : 'drafts'}`)
  if (d.empty > 0 && d.empty < d.total) rest.push(`${d.empty} empty`)
  const isUntouched = d.empty === d.total
  return (
    <View layout={{ paddingTop: 6, paddingHorizontal: 8, paddingBottom: 18 }}>
      <T t="heroTitle" color={p.ink}>{d.title}</T>
      <View layout={{ flexDirection: 'row', gap: 3, height: 8, marginTop: 14, marginBottom: 9 }}>
        {d.meter.map((s, i) => (
          <View key={i} style={{ background: color[s], cornerRadius: 4 }} layout={{ flex: 1 }} />
        ))}
      </View>
      <RecordingBars />
      {isUntouched ? (
        <T t="meterCaption" color={p.quiet}>{`0 of ${d.total} translated`}</T>
      ) : (
        <View layout={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          <T t="meterCaptionBold" color={p.leaf}>{`${d.validated} of ${d.total} validated`}</T>
          {rest.length > 0 ? <T t="meterCaption" color={p.quiet}>{`, ${rest.join(', ')}`}</T> : null}
        </View>
      )}
      <RecordingCaption />
    </View>
  )
}

/** The hero's second meter (m-work-mini): one plum segment per line (approved, to check, not recorded), then the
 * counts in plum words under the text's caption. Nothing shows while a chapter has no recordings at all. */
function useRecordingStats() {
  const store = useProject()
  const audio = useAudio()
  const [ui] = useUi()
  const lines = store.chapterLines(ui.chapterId).filter((l) => l.kind === 'verse')
  const takes = lines.map((l) => audio.playing(l.id))
  const seg = (t: (typeof takes)[number]) => (!t ? 'none' : audio.isApproved(t) ? 'approved' : 'check')
  return {
    any: takes.some((t) => t),
    total: takes.length,
    segments: (takes.length > METER_MAX ? takes.filter((_, i) => i % Math.ceil(takes.length / METER_MAX) === 0) : takes).map(seg),
    approved: takes.filter((t) => seg(t) === 'approved').length,
    toCheck: takes.filter((t) => seg(t) === 'check').length,
    toRecord: takes.filter((t) => !t).length,
  }
}

function RecordingBars() {
  const p = usePalette()
  const r = useRecordingStats()
  if (!r.any) return null
  const colour = { approved: p.plum, check: p.plumSoft, none: p.track }
  return (
    <View layout={{ flexDirection: 'row', gap: 3, height: 8, marginTop: -3, marginBottom: 9 }}>
      {r.segments.map((s, i) => (
        <View key={i} style={{ background: colour[s], cornerRadius: 4 }} layout={{ flex: 1 }} />
      ))}
    </View>
  )
}

function RecordingCaption() {
  const p = usePalette()
  const r = useRecordingStats()
  if (!r.any) return null
  const rest = [r.toCheck ? `${r.toCheck} to check` : '', r.toRecord ? `${r.toRecord} to record` : ''].filter(Boolean)
  return (
    <View layout={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 2 }}>
      <T t="meterCaptionBold" color={p.plum}>{`${r.approved} of ${r.total} recordings approved`}</T>
      {rest.length ? <T t="meterCaption" color={p.quiet}>{`, ${rest.join(', ')}`}</T> : null}
    </View>
  )
}

/** .startc — an untranslated chapter says so once, with Start and Draft (violet, because it is AI). */
function StartCard({ d }: { d: StartData }) {
  const p = usePalette()
  const shadows = useShadows()
  const { store, ui } = useApp()
  const nav = useNav()
  const draft = () => {
    const ids = store.chapterLines(ui.get().chapterId).map((l) => l.id)
    const r = store.draftWithAI(ids, 'empty-only')
    if (r.ok) ui.toast(`AI drafted ${r.count} lines. Check each one, then validate.`, { label: 'Undo', run: () => store.undo() })
    else ui.toast(r.reason)
  }
  return (
    <View style={{ background: p.paper, cornerRadius: metrics.cardRadius, boxShadow: shadows.card }} layout={{ paddingTop: 18, paddingHorizontal: 18, paddingBottom: 16, marginBottom: metrics.cardGap }}>
      <T t="startTitle" color={p.ink}>{`Nothing in ${d.chapterTitle} is translated yet`}</T>
      <T t="hint" color={p.quiet} layout={{ marginTop: 4 }}>Write the first line yourself, or let AI draft the chapter for you to check.</T>
      <View layout={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
        <BigButton small icon="pencil" label={`Start at ${d.firstRef}`} onPress={() => d.firstLineId && nav.navigate('Editor', { lineId: d.firstLineId })} />
        <BigButton small icon="sparkles" tone="ai" label={`Draft ${d.chapterTitle}`} isDisabled={!store.can('draftAI')} onPress={draft} />
      </View>
    </View>
  )
}

/** "1 hidden line · Show" where the hidden line sits. */
function HiddenRow({ d }: { d: { lineId: string; count: number } }) {
  const p = usePalette()
  const { store } = useApp()
  return (
    <Pressable onPress={() => store.updateSettings({ showHiddenLines: true })} layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 18, marginBottom: metrics.cardGap }}>
      <Icon name="eye-off" size={18} color={p.quiet} />
      <T t="state" color={p.quiet}>{`${d.count} hidden ${d.count === 1 ? 'line' : 'lines'} ·`}</T>
      <T t="state" color={p.blue}>Show</T>
    </Pressable>
  )
}

/** .endch — the end of every chapter: "Go on to …"; a finished chapter also gets a green tick and a sentence. */
function EndOfChapter({ d, onNext }: { d: EndData; onNext?: () => void }) {
  const p = usePalette()
  return (
    <View layout={{ alignItems: 'center', paddingTop: 26, paddingHorizontal: 20 }}>
      {d.finished ? (
        <>
          <View style={{ background: p.leafWash, cornerRadius: 32 }} layout={{ width: 64, height: 64, alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
            <Icon name="check-check" size={32} color={p.leaf} />
          </View>
          <T t="endTitle" color={p.ink} align="center">{`Every line in ${d.chapterTitle} is validated`}</T>
          {d.isOffline && d.waiting > 0 ? (
            <T t="hint" color={p.quiet} align="center" layout={{ marginTop: 6 }}>{`${d.waiting} ${d.waiting === 1 ? 'change is' : 'changes are'} saved on this phone and will send when you are back online.`}</T>
          ) : null}
        </>
      ) : null}
      {d.nextTitle ? (
        <View layout={{ marginTop: 16, width: 230, flexDirection: 'row' }}>
          <BigButton label={`Go on to ${d.nextTitle}`} tone={d.finished ? 'primary' : 'plain'} onPress={onNext} />
        </View>
      ) : null}
    </View>
  )
}

/** .banner — a Viewer sees one line: what they can do, with an (i) that opens the rest in place. */
function ViewerNote() {
  const p = usePalette()
  const shadows = useShadows()
  const [isOpen, setOpen] = useState(false)
  return (
    <Pressable onPress={() => setOpen((o) => !o)} style={{ background: p.paper, cornerRadius: 18, boxShadow: shadows.card }} layout={{ marginHorizontal: 12, marginBottom: 10, paddingVertical: 12, paddingHorizontal: 14, gap: 6 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name="eye" size={20} color={p.blue} />
        <T t="hint" color={p.slate} layout={{ flex: 1 }}>You can read, copy and look closer.</T>
        <Icon name="info" size={19} color={p.quiet} />
      </View>
      {isOpen ? <T t="small" color={p.quiet}>You are a Viewer on this project. Editing, validating and commenting are greyed in each ⋯, with who can do them.</T> : null}
    </Pressable>
  )
}
