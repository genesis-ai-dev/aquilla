'use no memo'
// The React Compiler would cache what this reads from the project store, whose object never changes identity; it
// re-renders on every store change instead (useProject subscribes).

// The reading view (File options → Reading view; mock-ups "read-translation", "read-source", "read-empty"): the
// chapter as a page, the chapter number dropped in large beside the first verse, small accent verse numbers. One text
// at a time with a Translation · Source switch, kept in the phone settings so it opens on the text it was left on
// (q269; standing direction: never two columns, so the mock-up's "Both" is left out). Untranslated verses show the
// source in grey italics so the page still reads.
//
// Tap a verse: the full-screen editor (Done comes back here). Long-press a verse: the ⋯ of the text you're reading.

import { useBibleType } from '../bibleFont'
import { LegendList } from '@legendapp/list/react-native'
import { useRouter } from 'expo-router'
import { Tabs } from 'heroui-native'
import { Info } from 'lucide-react-native'
import { useRef } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ProjectStore } from '../../data/store'
import { lineState, type Line } from '../../data/types'
import { useProject } from '../../state/app'
import { Icon } from '../Icon'
import { LineSheet, type LineSheetHandle } from './LineSheet'

type Side = 'translation' | 'source'

type Item = { kind: 'title' } | { kind: 'line'; line: Line; isFirstVerse: boolean } | { kind: 'note' }

export function ReadingView({ store, chapterId }: { store: ProjectStore; chapterId: string }) {
  useProject()
  const bible = useBibleType()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const lineSheet = useRef<LineSheetHandle>(null)
  const view: Side = store.settings.readingView ?? 'translation'
  const setView = (v: Side) => store.updateSettings({ readingView: v })
  const scale = store.settings.textScale ?? 1
  const chapter = store.chapter(chapterId)
  const lines = store.chapterLines(chapterId)
  const translation = view === 'translation'

  const firstVerse = lines.find((l) => l.kind === 'verse')
  const items: Item[] = [{ kind: 'title' }, ...lines.map((line): Item => ({ kind: 'line', line, isFirstVerse: line === firstVerse }))]
  const untranslated = translation && lines.some((l) => lineState(l) === 'empty')
  if (untranslated) items.push({ kind: 'note' })

  const textSize = 18 * scale
  const textLine = bible.line(Math.round(textSize * 1.6))

  const renderLine = (l: Line, isFirstVerse: boolean) => {
    const isEmpty = translation && lineState(l) === 'empty'
    const text = translation && !isEmpty ? l.target : l.source
    const textClass = isEmpty ? 'italic text-muted' : 'text-foreground'
    const open = () => router.push({ pathname: '/editor/[lineId]', params: { lineId: l.id } })
    const menu = () => lineSheet.current?.open(l.id, translation ? 'target' : 'source')
    if (l.kind === 'heading') {
      return (
        <Pressable accessibilityRole="button" onPress={open} onLongPress={menu} className="pb-2 pt-4">
          <Text className={`font-serif-strong ${isEmpty ? 'italic text-muted' : 'text-foreground'}`} style={[{ fontSize: 19 * scale, lineHeight: bible.line(Math.round(19 * scale * 1.45)) }, bible.font(text, 'strong')]}>
            {text}
          </Text>
        </Pressable>
      )
    }
    if (isFirstVerse) {
      const drop = 52 * scale
      return (
        <Pressable accessibilityRole="button" accessibilityHint="Opens the editor; hold for the line's options" onPress={open} onLongPress={menu} className="mb-0.5 flex-row gap-3">
          <Text className="font-serif-strong text-accent" style={[{ fontSize: drop, lineHeight: Math.round(drop * 1.05), marginTop: 2 }, bible.font(undefined, 'strong')]}>
            {String(chapter.number)}
          </Text>
          <Text className={`flex-1 font-serif-text ${textClass}`} style={[{ fontSize: textSize, lineHeight: textLine }, bible.font(text)]}>
            {text}
          </Text>
        </Pressable>
      )
    }
    return (
      <Pressable accessibilityRole="button" accessibilityHint="Opens the editor; hold for the line's options" onPress={open} onLongPress={menu} className="mb-0.5">
        <Text className={`font-serif-text ${textClass}`} style={[{ fontSize: textSize, lineHeight: textLine }, bible.font(text)]}>
          <Text className="font-sans font-semibold not-italic text-accent" style={{ fontSize: Math.round(12 * scale) }}>{`${l.verse ?? ''} `}</Text>
          {text}
        </Text>
      </Pressable>
    )
  }

  return (
    <View className="flex-1">
      <View className="px-3 pb-2">
        <Tabs value={view} onValueChange={(v) => setView(v as Side)}>
          <Tabs.List className="w-full">
            <Tabs.Indicator />
            <Tabs.Trigger value="translation" className="flex-1">
              <Tabs.Label>Translation</Tabs.Label>
            </Tabs.Trigger>
            <Tabs.Trigger value="source" className="flex-1">
              <Tabs.Label>Source</Tabs.Label>
            </Tabs.Trigger>
          </Tabs.List>
        </Tabs>
      </View>
      <LegendList
        data={items}
        keyExtractor={(it) => (it.kind === 'line' ? `${it.line.id}.${view}` : `${it.kind}.${view}`)}
        getItemType={(it) => it.kind}
        estimatedItemSize={80}
        extraData={`${view}|${scale}|${bible.sans}|${store.getRevision()}`}
        contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: insets.bottom + 28 }}
        renderItem={({ item }) =>
          item.kind === 'title' ? (
            <Text className="mb-3.5 font-sans text-base font-medium leading-6 text-muted">{translation ? chapter.targetTitle || chapter.title : chapter.title}</Text>
          ) : item.kind === 'note' ? (
            <View className="mt-1.5 flex-row gap-2">
              <Icon icon={Info} size={18} />
              <Text className="flex-1 font-sans text-sm leading-5 text-muted">Grey italics: not translated yet. The source stands in its place so the page still reads.</Text>
            </View>
          ) : (
            renderLine(item.line, item.isFirstVerse)
          )
        }
      />
      <LineSheet ref={lineSheet} />
    </View>
  )
}
