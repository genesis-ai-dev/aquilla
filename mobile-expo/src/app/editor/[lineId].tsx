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

import { bibleFont } from '../../components/bibleFont'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, useThemeColor } from 'heroui-native'
import { ChevronLeft, ChevronRight, CornerDownLeft, Ellipsis, Sparkles, Undo2 } from 'lucide-react-native'
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react'
import { Keyboard, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LineEditor } from '../../components/editor/lineEditor'
import { ConflictNote } from '../../components/file/ConflictNote'
import { LineSheet, type LineSheetHandle } from '../../components/file/LineSheet'
import { Icon } from '../../components/Icon'
import { notify } from '../../components/toast'
import { continuation, suggestNextWords } from '../../data/orrin'
import { titleRef } from '../../data/types'
import { useApp, useSession } from '../../state/app'

export default function Editor() {
  const session = useSession()
  const store = session.project
  if (!store) return null
  return <EditorBody />
}

function EditorBody() {
  const insets = useSafeAreaInsets()
  // With the keyboard up, the bar sits on the keyboard, so it needs no room for the gesture bar
  const [keyboardUp, setKeyboardUp] = useState(Keyboard.isVisible())
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardUp(false))
    return () => { show.remove(); hide.remove() }
  }, [])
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

  const input = useRef<ComponentRef<typeof TextInput>>(null)
  // The editor's rules (components/editor/lineEditor.ts): saving, outside changes, and the lock, all in one place
  const model = useRef<LineEditor | null>(null)
  if (!model.current) model.current = new LineEditor(store, lineId, isSource)
  const ed = model.current
  const [, bump] = useReducer((x: number) => x + 1, 0)
  const revision = useSyncExternalStore(store.subscribe, store.getRevision)
  const text = ed.text
  const sourceText = ed.sourceText
  const [showWords, setShowWords] = useState(false)
  const selection = useRef({ start: 0, end: 0 })
  /**
   * This line's own undo steps, a word at a time (Dec 14: Undo "stepped back oddly"). The store's undo is the whole
   * project's: typing within a few seconds is one step, so Undo took away a whole sentence, or reached a different
   * line. Here each finished word, deletion, paste or AI draft is a step, and Undo stays on this line.
   */
  const steps = useRef<{ lineId: string; texts: string[] }>({ lineId, texts: [] })
  if (steps.current.lineId !== lineId) steps.current = { lineId, texts: [] }
  const lastText = useRef(text)

  // Live: hold the line while it is open (store.beginEdit: presence, the hold, and the words it opened on). Leaving by
  // any route (Done, Back, the gesture) saves and lets go.
  useEffect(() => {
    ed.open()
    return () => ed.close()
  }, [ed])
  // Another line (‹ ›, Return): save the one left, hold this one, show its words, clear "someone else changed this"
  useLayoutEffect(() => {
    if (ed.lineId !== lineId) ed.moveTo(lineId, isSource)
    lastText.current = ed.text
    store.markSeen(lineId)
    bump()
  }, [ed, lineId, isSource, store])
  // The store changed: words changed from outside the editor (a restore, a live change), or the lock lifted
  useLayoutEffect(() => {
    if (ed.refresh()) {
      lastText.current = ed.text
      bump()
    }
  }, [ed, revision])
  // Someone else holding the line is read fresh on every render, so the lock lifts when they let go
  const editingBy = ed.lockedBy
  const locked = ed.locked
  const canEdit = ed.canEdit
  // Who validated these words, while the words are still the validated ones
  const validatedBy =
    !isSource && line && line.validations.length > 0 && text === line.target
      ? (() => {
          const names = line.validations.map((v) => (v.by === store.me.id ? 'you' : (store.person(v.by)?.name ?? v.by)))
          return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
        })()
      : undefined
  const go = (delta: number) => {
    const next = lines[at + delta]
    if (!next) return
    ed.flush()
    ui.reveal(next.id)
    router.setParams({ lineId: next.id, editSource: undefined })
  }
  const done = () => {
    ed.flush()
    ui.reveal(lineId)
    router.back()
  }
  const openMenu = (step: 'target' | 'source') => {
    // the held words save first, so a change made in the sheet isn't wiped by a save landing after it
    ed.beforeMenu()
    lineSheet.current?.open(lineId, step)
  }

  const change = (value: string, isUndo = false) => {
    const before = lastText.current
    if (!ed.change(value)) {
      bump()
      return
    }
    if (!isUndo && value !== before) {
      // a new step when a word ends, on a deletion, or when more than a letter arrives at once (a paste, a suggestion)
      const endsWord = /[\s.,;:!?”"')\]]$/.test(value) && !/[\s.,;:!?”"')\]]$/.test(before)
      const stack = steps.current.texts
      if (endsWord || value.length < before.length || value.length - before.length > 1 || stack.length === 0) {
        if (stack[stack.length - 1] !== before) stack.push(before)
        if (stack.length > 200) stack.shift()
      }
    }
    lastText.current = value
    bump()
  }
  const suggestion = line && store.settings.suggestNextWords && canEdit ? suggestNextWords(line.source, text) : ''
  const rest = suggestion && line ? continuation(line.source, text) : ''
  const accept = () => {
    if (!rest) return
    change(`${text.replace(/\s+$/, '')}${rest}`)
  }
  const words = useMemo(() => (suggestion ? [...new Set(suggestion.replace(/[.,;:!?”“"]/g, '').split(/\s+/).filter(Boolean))].slice(0, 4) : []), [suggestion])

  if (!line || !chapter || !file) {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-background px-8">
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="text-center font-sans text-base leading-6 text-foreground">This line isn’t in the file any more.</Text>
        <Button onPress={() => router.back()}>Back</Button>
      </View>
    )
  }
  const ref = titleRef(chapter, line)

  const draft = () => {
    if (!ed.canDraft) return
    ed.flush()
    steps.current.texts.push(text)
    const r = store.draftWithAI([line.id], text.trim() === '' ? 'empty-only' : 'replace')
    if (r.ok) {
      ed.refresh()
      lastText.current = ed.text
      bump()
      notify('AI draft in place. Your words are in Edit history.', { label: 'Undo', run: () => undo() })
    } else notify(r.reason)
  }
  const undo = () => {
    if (!canEdit) return
    const stack = steps.current.texts
    // the last step that differs from what is shown now
    while (stack.length > 0 && stack[stack.length - 1] === text) stack.pop()
    const prev = stack.pop()
    if (prev !== undefined) {
      change(prev, true)
      ed.flush()
      return
    }
    // nothing typed here this time: the store's last change, only when it was this line's
    ed.flush()
    const top = store.undoEntries[0]
    if (top && Object.keys(top.before).length === 1 && line.id in top.before) {
      store.undo()
      ed.refresh()
      lastText.current = ed.text
      bump()
    } else notify('Nothing more to undo on this line.')
  }
  const lineBreak = () => {
    if (!canEdit) return
    const { start, end } = selection.current
    const value = `${text.slice(0, start)}\n${text.slice(end)}`
    change(value)
    const caret = start + 1
    requestAnimationFrame(() => input.current?.setSelection(caret, caret))
  }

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
            value={sourceText}
            onChangeText={(v) => {
              ed.changeSource(v)
              bump()
            }}
            editable={ed.canEditSource}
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
            <Text className="font-serif text-slate" style={[{ fontSize: 18 * store.settings.textScale, lineHeight: Math.round(18 * store.settings.textScale * 1.55) }, bibleFont(line.source)]} selectable>
              {line.source}
            </Text>
          </ScrollView>
        )}
      </View>

      {/* The translation */}
      <View className="min-h-0 flex-1 px-4 pt-3">
        <View className="flex-row items-center gap-2 pb-1">
          <Text className="font-sans text-sm font-medium leading-5 text-muted">{`${file.targetLanguage} translation`}</Text>
          {editingBy ? (
            <Text className="shrink font-sans text-sm leading-5 text-warning" numberOfLines={1}>{`${editingBy} is editing this line`}</Text>
          ) : validatedBy ? (
            // q316 (Sam Dec 17): a quiet "Validated by Carol" while the words are as validated; changing them takes the
            // validation off (the store clears it with the change), so this line goes as soon as they type
            <Text className="shrink font-sans text-sm leading-5 text-success" numberOfLines={1}>{`Validated by ${validatedBy}`}</Text>
          ) : (
            <Text className={`font-sans text-sm leading-5 ${store.can('editTranslation') && storageKept ? 'text-success' : 'text-muted'}`}>{!store.can('editTranslation') ? 'Read only' : storageKept ? 'Saved' : 'Kept until the app closes'}</Text>
          )}
        </View>
        {line.conflict ? <ConflictNote lineId={line.id} onResolved={() => { ed.refresh(); lastText.current = ed.text; bump() }} /> : null}
        <TextInput
          ref={input}
          value={text}
          onChangeText={change}
          onSelectionChange={(e) => {
            selection.current = e.nativeEvent.selection
          }}
          editable={canEdit}
          multiline
          autoFocus={!isSource && !locked}
          spellCheck={false}
          autoCorrect={false}
          submitBehavior="submit"
          returnKeyType="next"
          onSubmitEditing={() => go(1)}
          placeholder={store.can('editTranslation') ? 'Write the translation' : 'Viewers can read this line'}
          placeholderTextColor={placeholder}
          cursorColor={accent}
          selectionColor={accent}
          className="min-h-0 shrink rounded-2xl bg-field px-3 py-2 font-serif-text text-foreground"
          style={[{ fontSize: 21 * store.settings.textScale, lineHeight: Math.round(21 * store.settings.textScale * 1.55), textAlignVertical: 'top', maxHeight: '100%' }, bibleFont(text)]}
        />
        {rest ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Accept the suggested words" disabled={!canEdit} onPress={accept} className="px-3 py-2 active:opacity-60">
            <Text className="font-serif text-muted" style={{ fontSize: 18 * store.settings.textScale, lineHeight: Math.round(18 * store.settings.textScale * 1.5) }} numberOfLines={2}>
              {`…${rest.trimStart()}`}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {/* Words that fit, then the bar above the keyboard */}
      {showWords && canEdit ? (
        <View className="flex-row flex-wrap gap-2 border-t border-border bg-surface px-2 pt-2">
          {words.length === 0 ? <Text className="p-2 font-sans text-sm leading-5 text-muted">No words to suggest here.</Text> : null}
          {words.map((w) => (
            <Button key={w} size="sm" variant="secondary" isDisabled={!canEdit} onPress={() => change(`${text.replace(/\s+$/, '')} ${w}`)}>
              {w}
            </Button>
          ))}
        </View>
      ) : null}
      <View className={`flex-row items-center gap-2 bg-surface px-2 py-2 ${showWords && canEdit ? '' : 'border-t border-border'}`} style={{ paddingBottom: 8 + (keyboardUp ? 0 : insets.bottom) }}>
        <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Undo" isDisabled={!canEdit} onPress={undo}>
          <Icon icon={Undo2} size={18} tone="foreground" />
        </Button>
        <Button size="sm" variant={showWords ? 'primary' : 'secondary'} isDisabled={!canEdit} onPress={() => setShowWords((s) => !s)}>
          Words that fit
        </Button>
        <Button size="sm" variant="secondary" isDisabled={!ed.canDraft} onPress={draft}>
          <Icon icon={Sparkles} size={16} tone="accent" />
          <Button.Label>Draft</Button.Label>
        </Button>
        <View className="flex-1" />
        <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Line break" isDisabled={!canEdit} onPress={lineBreak}>
          <Icon icon={CornerDownLeft} size={18} tone="foreground" />
        </Button>
      </View>
      <LineSheet ref={lineSheet} inEditor />
    </KeyboardAvoidingView>
  )
}
