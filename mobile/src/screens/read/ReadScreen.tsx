'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// The reading and review view (mock-up "read-translation", "read-source", "read-empty"): the chapter as a page on
// white paper, the chapter number dropped in large, small blue verse numbers. One text at a time with a
// Translation · Source switch (standing direction: never two columns, so the mock-up's "Both" is left out).
// Untranslated verses show the source in grey italics so the page still reads.
//
// Tap a verse: the same full-screen editor (Done comes back here). Long-press a verse: the ⋯ of the text you are
// reading. Swipe the page left or right: switch Translation and Source.

import { useEffect, useMemo } from 'react'
import { createListDataSource, List, Text, useSafeAreaInsets, View, type ListItem } from 'nitro-ui-renderer'
import { metrics, usePalette } from '../../design/aquilla'
import { type as styles, useFace } from '../../design/type'
import { lineState } from '../../data/types'
import { useApp, useProject, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { NumberedText } from '../../ui/inlineNumber'
import { RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { useLongPress, usePan, useTap } from '../../ui/gestures'
import { Dock, ToastView } from '../common'

type View2 = 'translation' | 'source'

type VerseData = { lineId: string; number: string; text: string; isUntranslated: boolean; isFirst: boolean; scale: number; view: View2 }
type Items = {
  title: { title: string; heading?: string; headingUntranslated: boolean; scale: number }
  verse: VerseData
  note: { text: string }
}

export function ReadScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const { store } = useApp()
  useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  // Kept in the phone settings, so the reading view opens on the text it was left on (q269)
  const view: View2 = store.settings.readingView
  const setView = (next: View2 | ((v: View2) => View2)) =>
    store.updateSettings({ readingView: typeof next === 'function' ? next(store.settings.readingView) : next })
  const chapter = store.chapter(ui.chapterId)
  const scale = store.settings.textScale

  const dataSource = useMemo(() => createListDataSource<Items>(), [])
  const rev = store.getRevision()
  useEffect(() => {
    const lines = store.chapterLines(chapter.id)
    const heading = lines.find((l) => l.kind === 'heading')
    const verses = lines.filter((l) => l.kind === 'verse')
    const items: ListItem<Items>[] = []
    const headingText = heading ? (view === 'translation' && heading.target ? heading.target : heading.source) : undefined
    items.push({
      type: 'title',
      key: `${chapter.id}.${view}`,
      data: { title: view === 'translation' ? chapter.targetTitle : chapter.title, heading: headingText, headingUntranslated: view === 'translation' && !!heading && !heading.target, scale },
    })
    let untranslated = 0
    verses.forEach((l, i) => {
      const isUntranslated = view === 'translation' && lineState(l) === 'empty'
      if (isUntranslated) untranslated += 1
      items.push({
        type: 'verse',
        key: `${l.id}.${view}`,
        data: { lineId: l.id, number: String(l.verse ?? ''), text: view === 'translation' && !isUntranslated ? l.target : l.source, isUntranslated, isFirst: i === 0, scale, view },
      })
    })
    if (untranslated > 0) {
      items.push({ type: 'note', key: chapter.id, data: { text: 'Grey italics: not translated yet. The English source stands in its place so the page still reads.' } })
    }
    dataSource.replaceData(items)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, chapter.id, view, dataSource])

  const swipe = usePan('x', {
    onEnd(dx, _dy, vx, _vy, _v, cancelled) {
      if (cancelled) return
      if (Math.abs(dx) > 60 || Math.abs(vx) > 800) setView((v) => (v === 'translation' ? 'source' : 'translation'))
    },
  })

  const renderers = useMemo(
    () => ({
      title: ({ item }: { item: ListItem<Items, 'title'> }) => <PageTitle d={item.data} />,
      verse: ({ item }: { item: ListItem<Items, 'verse'> }) => <Verse d={item.data} />,
      note: ({ item }: { item: ListItem<Items, 'note'> }) => (
        <View layout={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
          <Icon name="info" size={18} color={p.quiet} layout={{ marginTop: 2 }} />
          <T t="hint" color={p.quiet} layout={{ flex: 1 }}>{item.data.text}</T>
        </View>
      ),
    }),
    [p.quiet],
  )

  const reveal = ui.reveal
  return (
    <View style={{ background: p.mist }} layout={{ flex: 1, paddingTop: insets.top }}>
      <View layout={{ height: metrics.headerHeight, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 }}>
        <RoundButton icon="chevron-left" onPress={() => nav.goBack()} />
        <Segmented
          options={[
            { key: 'translation', label: 'Translation' },
            { key: 'source', label: 'Source' },
          ]}
          value={view}
          onChange={setView}
          layout={{ flex: 1 }}
        />
        <RoundButton icon="a-large-small" iconSize={22} onPress={() => nav.navigate('ReadingText')} />
      </View>
      <View gestureRecognizers={[swipe]} style={{ background: p.paper, cornerRadius: 26, maskedCorners: ['topLeft', 'topRight'] }} layout={{ flex: 1, marginTop: 4, overflow: 'hidden' }}>
        <List
          dataSource={dataSource}
          renderers={renderers}
          estimatedItemSize={140}
          anchorItem={reveal && reveal.lineId !== '__top' ? { type: 'verse', key: `${reveal.lineId}.${view}`, alignment: 0.2 } : undefined}
          contentPadding={{ left: 26, right: 26, top: 18, bottom: insets.bottom + metrics.dockBottom + metrics.dockHeight + 28 }}
          layout={{ flex: 1 }}
        />
      </View>
      <Dock />
      <ToastView ui={ui} uiStore={uiStore} />
    </View>
  )
}

function PageTitle({ d }: { d: Items['title'] }) {
  const p = usePalette()
  return (
    <View layout={{ marginBottom: 14 }}>
      <T t="pageTitle" color={p.quiet}>{d.title}</T>
      {d.heading ? <T t="pageHeading" color={d.headingUntranslated ? p.quiet : p.slate} scale={d.scale} layout={{ marginTop: 6 }}>{d.heading}</T> : null}
    </View>
  )
}

/** A verse on the page. The first verse gets the dropped chapter number; the rest a small blue number. */
function Verse({ d }: { d: VerseData }) {
  const p = usePalette()
  const nav = useNav()
  const { ui } = useApp()
  const tap = useTap(() => nav.navigate('Editor', { lineId: d.lineId }))
  const hold = useLongPress(() => {
    ui.set({ focus: { lineId: d.lineId, half: d.view === 'translation' ? 'target' : 'source' } })
    nav.navigate('LineMenu', { lineId: d.lineId, half: d.view === 'translation' ? 'target' : 'source' })
  })
  const t = d.isUntranslated ? 'readingUntranslated' : 'reading'
  const color = d.isUntranslated ? p.quiet : p.ink
  const face = useFace()
  if (d.isFirst) {
    const drop = styles.dropCap
    return (
      <View gestureRecognizers={[tap, hold]} layout={{ flexDirection: 'row', gap: 12, marginBottom: 2 }}>
        <Text font={face(drop.font)} fontSize={drop.size * d.scale} lineHeight={drop.lineHeight * d.scale} color={p.blue} layout={{ marginTop: 4 }}>
          {d.number}
        </Text>
        <T t={t} color={color} scale={d.scale} layout={{ flex: 1 }}>{d.text}</T>
      </View>
    )
  }
  return (
    <View gestureRecognizers={[tap, hold]} layout={{ marginBottom: 2 }}>
      <NumberedText number={d.number} text={d.text} t={t} numberT="superscript" color={color} numberColor={p.blue} scale={d.scale} gap={5} superscript />
    </View>
  )
}
