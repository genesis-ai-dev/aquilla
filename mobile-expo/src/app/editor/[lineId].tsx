'use no memo'
// The React Compiler would cache what this reads from the project store, whose object never changes identity.

// The line editor (mock-up "editor-keyboard"). Meeting Dec 14: NO validate button here — Done stays, and validation
// lives on the line card (its footer words and its swipe). So the header is Done, ‹ the reference ›, and the line's ⋯.
//   - The source sits in its own panel that scrolls (a large source cell could not be read in full before).
//   - The translation fills the rest and scrolls too; everything saves on the phone as you type, so Done, Back and
//     the system gesture all just close it.
//   - Grey words that fit the source continue the line; tap them to accept (q188).
//   - The bar above the keyboard: Undo, Words that fit, Draft, Line break. Return goes to the next line.
// Live: the others see this line as being edited from the phone while it is open. Someone else holding it locks every
// way of changing the words until they let go; then this editor holds it (components/editor/lineEditor.ts).

import { useBibleType } from '../../components/bibleFont'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, useThemeColor } from 'heroui-native'
import { ChevronLeft, ChevronRight, Ellipsis } from 'lucide-react-native'
import { useRef } from 'react'
import { KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { EditorBar, EditorStatus, useLineEditing, writePlaceholder } from '../../components/editor/useLineEditing'
import { ConflictNote } from '../../components/file/ConflictNote'
import { LineSheet, type LineSheetHandle } from '../../components/file/LineSheet'
import { Icon } from '../../components/Icon'
import { titleRef } from '../../data/types'
import { useApp, useSession } from '../../state/app'

export default function Editor() {
  const session = useSession()
  const store = session.project
  if (!store) return null
  return <EditorBody />
}

function EditorBody() {
  const bible = useBibleType()
  const insets = useSafeAreaInsets()
  const { height } = useWindowDimensions()
  const router = useRouter()
  const { lineId, editSource } = useLocalSearchParams<{ lineId: string; editSource?: string }>()
  const { ui, session, storageKept } = useApp()
  useSession()
  const store = session.project!
  const [placeholder, accent] = useThemeColor(['field-placeholder', 'accent'])
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const file = chapter ? store.file(chapter.fileId) : undefined
  const lines = chapter ? store.chapterLines(chapter.id) : []
  const at = lines.findIndex((l) => l.id === lineId)
  const isSource = editSource === '1'
  const lineSheet = useRef<LineSheetHandle>(null)
  // The editor's rules (components/editor/useLineEditing.tsx, the same a card written in place uses): saving, outside
  // changes, the lock, Undo, Draft and the bar above the keyboard
  const e = useLineEditing(store, lineId, isSource)
  const go = (delta: number) => {
    const next = lines[at + delta]
    if (!next) return
    e?.flush()
    ui.reveal(next.id)
    router.setParams({ lineId: next.id, editSource: undefined })
  }
  const done = () => {
    e?.flush()
    ui.reveal(lineId)
    router.back()
  }
  const openMenu = (step: 'target' | 'source') => {
    // the held words save first, so a change made in the sheet isn't wiped by a save landing after it
    e?.flush()
    lineSheet.current?.open(lineId, step)
  }

  if (!e || !line || !chapter || !file) {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-background px-8">
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="text-center font-sans text-base leading-6 text-foreground">This line isn’t in the file any more.</Text>
        <Button onPress={() => router.back()}>Back</Button>
      </View>
    )
  }
  const ref = titleRef(chapter, line)
  const { text, canEdit, locked, rest, accept } = e

  return (
    // The phone draws edge to edge, so the window doesn't shrink for the keyboard: the page makes room itself and
    // the bar above the keyboard stays in the thumb zone
    <KeyboardAvoidingView behavior="padding" className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Stack.Screen options={{ headerShown: false }} />
      {/* Done · ‹ reference › · ⋯ */}
      <View className="h-14 flex-row items-center gap-1 px-2">
        <Button variant="ghost" onPress={done}>
          Done
        </Button>
        <View className="min-w-0 flex-1 flex-row items-center justify-center">
          <Pressable accessibilityRole="button" accessibilityLabel="Previous line" disabled={at <= 0} onPress={() => go(-1)} className={`h-11 w-10 items-center justify-center ${at <= 0 ? 'opacity-30' : ''}`}>
            <Icon icon={ChevronLeft} size={22} />
          </Pressable>
          <Text className="shrink text-center font-sans text-base font-semibold leading-6 text-foreground" numberOfLines={1}>
            {ref}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Next line" disabled={at >= lines.length - 1} onPress={() => go(1)} className={`h-11 w-10 items-center justify-center ${at >= lines.length - 1 ? 'opacity-30' : ''}`}>
            <Icon icon={ChevronRight} size={22} />
          </Pressable>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Line menu" onPress={() => openMenu('target')} className="h-11 w-14 items-center justify-center">
          <Icon icon={Ellipsis} size={22} tone="foreground" />
        </Pressable>
      </View>

      {/* The source, in its own panel that scrolls */}
      <View className="mx-3 rounded-2xl bg-surface-secondary">
        <View className="flex-row items-center px-4 pt-2">
          <Text className="flex-1 font-sans text-sm font-medium leading-5 text-muted">{line.kind === 'heading' ? `${file.sourceLanguage} heading` : `${file.sourceLanguage.replace(/ \(.*\)$/, '')} source`}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Source menu" onPress={() => openMenu('source')} className="h-9 w-10 items-center justify-center">
            <Icon icon={Ellipsis} size={20} />
          </Pressable>
        </View>
        {isSource ? (
          <TextInput
            value={e.sourceText}
            onChangeText={e.changeSource}
            editable={e.canEditSource}
            multiline
            autoFocus
            // The phone's spell check knows the phone's language, not the one being translated
            spellCheck={false}
            autoCorrect={false}
            cursorColor={accent}
            selectionColor={accent}
            placeholderTextColor={placeholder}
            className="mx-2 mb-2 rounded-xl bg-field px-3 py-2 font-sans text-lg leading-7 text-foreground"
            style={{ maxHeight: height * 0.3, textAlignVertical: 'top' }}
          />
        ) : (
          <ScrollView style={{ maxHeight: height * 0.3 }} contentContainerClassName="px-4 pb-3" nestedScrollEnabled showsVerticalScrollIndicator>
            <Text className="font-serif text-slate" style={[{ fontSize: 18 * store.settings.textScale, lineHeight: bible.line(Math.round(18 * store.settings.textScale * 1.55)) }, bible.font(line.source, 'regular')]} selectable>
              {line.source}
            </Text>
          </ScrollView>
        )}
      </View>

      {/* The translation */}
      <View className="min-h-0 flex-1 px-4 pt-3">
        <View className="flex-row items-center gap-2 pb-1">
          <Text className="font-sans text-sm font-medium leading-5 text-muted">{`${file.targetLanguage} translation`}</Text>
          <EditorStatus e={e} store={store} storageKept={storageKept} />
        </View>
        {line.conflict ? <ConflictNote lineId={line.id} onResolved={e.reload} /> : null}
        <TextInput
          ref={e.input}
          value={text}
          onChangeText={e.change}
          onSelectionChange={(ev) => {
            e.selection.current = ev.nativeEvent.selection
          }}
          editable={canEdit}
          multiline
          autoFocus={!isSource && !locked}
          spellCheck={false}
          autoCorrect={false}
          submitBehavior="submit"
          returnKeyType="next"
          onSubmitEditing={() => go(1)}
          placeholder={writePlaceholder(store)}
          placeholderTextColor={placeholder}
          cursorColor={accent}
          selectionColor={accent}
          className="min-h-0 shrink rounded-2xl bg-field px-3 py-2 font-serif-text text-foreground"
          style={[{ fontSize: 21 * store.settings.textScale, lineHeight: bible.line(Math.round(21 * store.settings.textScale * 1.55)), textAlignVertical: 'top', maxHeight: '100%' }, bible.font(text)]}
        />
        {rest ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Accept the suggested words" disabled={!canEdit} onPress={accept} className="px-3 py-2 active:opacity-60">
            <Text className="font-serif text-muted" style={[{ fontSize: 18 * store.settings.textScale, lineHeight: bible.line(Math.round(18 * store.settings.textScale * 1.5)) }, bible.font(rest, 'regular')]} numberOfLines={2}>
              {`…${rest.trimStart()}`}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <EditorBar e={e} />
      <LineSheet ref={lineSheet} inEditor />
    </KeyboardAvoidingView>
  )
}
