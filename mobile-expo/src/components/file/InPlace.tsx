'use no memo'
// Writing a line in place on its card (q324, Sam Dec 17: "in place, with an expand button"). Tap a card's translation
// and the card itself becomes the text box: the keyboard comes up, the list scrolls the card just above it, and the
// bar above the keyboard (Undo, Words that fit, Draft, Line break) is the full editor's own. The card's footer shows
// "Saved" / "Validated by carol" / "Ana is editing this line" / "Read only" as the editor does, a small expand button
// that opens the full-screen editor with the same words, and Done.
//
// Saving, the offline queue, conflicts and the lock are the full editor's (components/editor/useLineEditing.tsx, one
// hook for both). Fallbacks for weak phones: one card is written at a time (the file screen holds one line id), only
// that card re-renders while typing (it alone listens to the hub below), and a long line grows up to a cap, then
// scrolls inside its box; expand opens the roomy editor.

import { Button, useThemeColor } from 'heroui-native'
import { Maximize2 } from 'lucide-react-native'
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Keyboard, Pressable, Text, TextInput, useWindowDimensions, View } from 'react-native'
import type { ProjectStore } from '../../data/store'
import { useBibleType } from '../bibleFont'
import { EditorBar, EditorStatus, useLineEditing, writePlaceholder } from '../editor/useLineEditing'
import type { LineEditing } from '../editor/useLineEditing'
import { Icon } from '../Icon'
import type { InPlaceActions, InPlaceHub } from './inPlaceHub'
import { useApp } from '../../state/app'

/** The card being written in place, or undefined. */
export function useInPlace(hub: InPlaceHub | undefined, lineId: string): LineEditing | undefined {
  const v = useSyncExternalStore(hub?.subscribe ?? noSubscribe, () => hub?.snapshot(lineId) ?? -1)
  return v >= 0 ? hub?.e : undefined
}
const noSubscribe = () => () => {}

/**
 * The file screen's writing session: holds the line written in place (or none) and draws the bar above the keyboard.
 * It sits beside the list, so its typing re-renders it and the one card, never the file screen.
 */
export function InPlaceSession({ store, lineId, hub, actions }: { store: ProjectStore; lineId: string | undefined; hub: InPlaceHub; actions: InPlaceActions }) {
  const e = useLineEditing(store, lineId)
  useLayoutEffect(() => {
    hub.set(e, actions)
  })
  // Leaving the file screen with a card open: the hook's own cleanup saves and lets go
  return e ? <EditorBar e={e} /> : null
}

/** The translation half of a card being written in place. */
export function InPlaceHalf({ e, actions, label, fontSize, lineHeight, isHeading }: {
  e: LineEditing
  actions: InPlaceActions
  label?: string
  fontSize: number
  lineHeight: number
  isHeading: boolean
}) {
  const { session, storageKept } = useApp()
  const bible = useBibleType()
  const store = session.project!
  const [placeholder, accent] = useThemeColor(['field-placeholder', 'accent'])
  const { height } = useWindowDimensions()
  const lastHeight = useRef(0)
  // Return (or a tap on another card) unmounts the last card's box, which drops the keyboard: bring it back here
  const canEdit = e.canEdit
  const input = e.input
  useEffect(() => {
    if (!canEdit) return
    // (Android keeps the new box focused with the keyboard down, so focus() alone does nothing: blur, then focus)
    const t = setTimeout(() => {
      if (input.current?.isFocused() && Keyboard.isVisible()) return
      input.current?.blur()
      setTimeout(() => input.current?.focus(), 50)
    }, 200)
    return () => clearTimeout(t)
  }, [canEdit, input])
  // Long lines grow up to about eight lines (less on a short screen), then scroll inside the box
  const cap = Math.min(lineHeight * 8, Math.round(height * 0.3))
  return (
    <View className="px-2 pb-2 pt-2">
      {label ? <Text className="px-2 pb-1 font-sans text-xs font-medium leading-4 text-muted">{label}</Text> : null}
      <View className="rounded-2xl border-2 border-accent bg-surface px-3 pt-2">
        <TextInput
          ref={e.input}
          value={e.text}
          onChangeText={e.change}
          onSelectionChange={(ev) => {
            e.selection.current = ev.nativeEvent.selection
          }}
          editable={e.canEdit}
          multiline
          autoFocus={e.canEdit}
          scrollEnabled
          // The phone's spell check knows the phone's language, not the one being translated
          spellCheck={false}
          autoCorrect={false}
          submitBehavior="submit"
          returnKeyType="next"
          onSubmitEditing={() => actions.next()}
          onContentSizeChange={(ev) => {
            const h = ev.nativeEvent.contentSize.height
            // only while the box itself grows; past the cap it scrolls inside and the card stays put
            if (h > lastHeight.current && lastHeight.current > 0 && lastHeight.current < cap) actions.grew()
            lastHeight.current = h
          }}
          placeholder={writePlaceholder(store)}
          placeholderTextColor={placeholder}
          cursorColor={accent}
          selectionColor={accent}
          accessibilityLabel="Translation"
          className={`${isHeading ? 'font-serif-strong' : 'font-serif-text'} p-0 text-foreground`}
          style={[{ fontSize, lineHeight, maxHeight: cap, textAlignVertical: 'top' }, bible.font(e.text, isHeading ? 'strong' : 'text')]}
        />
        {e.rest ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Accept the suggested words" disabled={!e.canEdit} onPress={e.accept} className="py-1 active:opacity-60">
            <Text className="font-serif text-muted" style={[{ fontSize: fontSize * 0.9, lineHeight: bible.line(Math.round(fontSize * 0.9 * 1.5)) }, bible.font(e.rest, 'regular')]} numberOfLines={2}>
              {`…${e.rest.trimStart()}`}
            </Text>
          </Pressable>
        ) : null}
        {/* Saved / Validated by carol · expand · Done */}
        <View className="h-12 flex-row items-center gap-1">
          <View className="min-w-0 flex-1 flex-row">
            <EditorStatus e={e} store={store} storageKept={storageKept} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Expand to the full-screen editor" onPress={() => actions.expand()} hitSlop={4} className="h-11 w-11 items-center justify-center active:opacity-60">
            <Icon icon={Maximize2} size={20} tone="accent" />
          </Pressable>
          <Button variant="ghost" size="sm" onPress={() => actions.done()}>
            <Button.Label className="font-semibold text-accent">Done</Button.Label>
          </Button>
        </View>
      </View>
    </View>
  )
}
