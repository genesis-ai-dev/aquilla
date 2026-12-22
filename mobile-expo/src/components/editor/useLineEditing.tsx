'use no memo'
// Writing a line's translation, as React state, for both places that write it: the full-screen editor
// (src/app/editor/[lineId].tsx) and a line card written in place (q324, Sam Dec 17: tap the translation on a card and
// write it right there; an expand button opens the full-screen editor with the same words). Both use this one hook and
// the one bar above the keyboard, so saving, the offline queue, conflicts, the lock and Undo work the same in both.
// The rules themselves are in lineEditor.ts (no React, tested there).

import { Button } from 'heroui-native'
import { CornerDownLeft, Sparkles, Undo2 } from 'lucide-react-native'
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react'
import { Keyboard, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { continuation, suggestNextWords } from '../../data/orrin'
import type { ProjectStore } from '../../data/store'
import { Icon } from '../Icon'
import { notify } from '../toast'
import { LineEditor } from './lineEditor'

export type LineEditing = ReturnType<typeof useLineEditingFor>

/**
 * The line being written, or undefined while nothing is (a file screen with no card open). Moving to another line
 * saves the one left and holds the next; going to undefined saves and lets go.
 */
export function useLineEditing(store: ProjectStore, lineId: string | undefined, isSource = false): LineEditing | undefined {
  const e = useLineEditingFor(store, lineId, isSource)
  return lineId ? e : undefined
}

function useLineEditingFor(store: ProjectStore, lineId: string | undefined, isSource: boolean) {
  const model = useRef<LineEditor | null>(null)
  if (lineId && !model.current) model.current = new LineEditor(store, lineId, isSource)
  // Nothing written any more: drop the model; its effect's cleanup below saves and lets the line go
  if (!lineId && model.current) model.current = null
  const ed = model.current
  const [, bump] = useReducer((x: number) => x + 1, 0)
  const revision = useSyncExternalStore(store.subscribe, store.getRevision)
  const input = useRef<ComponentRef<typeof TextInput>>(null)
  const selection = useRef({ start: 0, end: 0 })
  const [showWords, setShowWords] = useState(false)
  /**
   * This line's own undo steps, a word at a time (Dec 14: Undo "stepped back oddly"). The store's undo is the whole
   * project's: typing within a few seconds is one step, so Undo took away a whole sentence, or reached a different
   * line. Here each finished word, deletion, paste or AI draft is a step, and Undo stays on this line.
   */
  const steps = useRef<{ lineId: string; owner: LineEditor | null; texts: string[] }>({ lineId: lineId ?? '', owner: ed, texts: [] })
  // A new line, or a new time writing (Done, then the same line again): Undo starts fresh, as the editor always did
  if (lineId && (steps.current.lineId !== lineId || steps.current.owner !== ed)) steps.current = { lineId, owner: ed, texts: [] }
  const lastText = useRef(ed?.text ?? '')

  // Live: hold the line while it is written (store.beginEdit: presence, the hold, and the words it opened on). Leaving
  // by any route (Done, Back, the gesture, expand) saves and lets go.
  useEffect(() => {
    if (!ed) return
    ed.open()
    return () => {
      ed.close()
      setShowWords(false)
    }
  }, [ed])
  // Another line (‹ ›, Return, another card): save the one left, hold this one, show its words, clear "someone else
  // changed this"
  useLayoutEffect(() => {
    if (!ed || !lineId) return
    if (ed.lineId !== lineId) ed.moveTo(lineId, isSource)
    lastText.current = ed.text
    store.markSeen(lineId)
    bump()
  }, [ed, lineId, isSource, store])
  // The store changed: words changed from outside (a restore, a live change), or the lock lifted
  useLayoutEffect(() => {
    if (ed?.refresh()) {
      lastText.current = ed.text
      bump()
    }
  }, [ed, revision])

  const text = ed?.text ?? ''
  const line = lineId ? store.line(lineId) : undefined
  const canEdit = !!ed?.canEdit
  // Who validated these words, while the words are still the validated ones
  const validatedBy =
    !isSource && line && line.validations.length > 0 && text === line.target
      ? (() => {
          const names = line.validations.map((v) => (v.by === store.me.id ? 'you' : (store.person(v.by)?.name ?? v.by)))
          return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
        })()
      : undefined

  const change = (value: string, isUndo = false) => {
    if (!ed) return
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
  const changeSource = (value: string) => {
    ed?.changeSource(value)
    bump()
  }
  /** The store's words, read again (after a conflict is settled). */
  const reload = () => {
    if (!ed) return
    ed.refresh()
    lastText.current = ed.text
    bump()
  }
  const suggestion = line && store.settings.suggestNextWords && canEdit ? suggestNextWords(line.source, text) : ''
  const rest = suggestion && line ? continuation(line.source, text) : ''
  const accept = () => {
    if (rest) change(`${text.replace(/\s+$/, '')}${rest}`)
  }
  const words = useMemo(() => (suggestion ? [...new Set(suggestion.replace(/[.,;:!?”“"]/g, '').split(/\s+/).filter(Boolean))].slice(0, 4) : []), [suggestion])

  const undo = () => {
    if (!ed || !canEdit || !line) return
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
      reload()
    } else notify('Nothing more to undo on this line.')
  }
  const draft = () => {
    if (!ed || !ed.canDraft || !line) return
    ed.flush()
    steps.current.texts.push(text)
    const r = store.draftWithAI([line.id], text.trim() === '' ? 'empty-only' : 'replace')
    if (r.ok) {
      reload()
      notify('AI draft in place. Your words are in Edit history.', { label: 'Undo', run: () => undo() })
    } else notify(r.reason)
  }
  const lineBreak = () => {
    if (!canEdit) return
    const { start, end } = selection.current
    change(`${text.slice(0, start)}\n${text.slice(end)}`)
    const caret = start + 1
    requestAnimationFrame(() => input.current?.setSelection(caret, caret))
  }

  return {
    ed,
    // the line the model holds now: a card takes over only once the words shown are its own (after moveTo)
    lineId: ed?.lineId ?? '',
    text,
    sourceText: ed?.sourceText ?? '',
    canEdit,
    canEditSource: !!ed?.canEditSource,
    canDraft: !!ed?.canDraft,
    locked: !!ed?.locked,
    editingBy: ed?.lockedBy,
    validatedBy,
    input,
    selection,
    showWords,
    setShowWords,
    words,
    rest,
    change,
    changeSource,
    reload,
    accept,
    undo,
    draft,
    lineBreak,
    /** Saves what is held now. */
    flush: () => ed?.flush(),
    /** Saves and lets the line go now (before the full-screen editor takes it). */
    release: () => ed?.close(),
  }
}

/** The words beside the translation's label: who holds the line, who validated it, or whether it is saved. */
export function EditorStatus({ e, store, storageKept }: { e: LineEditing; store: ProjectStore; storageKept: boolean }) {
  if (e.editingBy) return <Text className="shrink font-sans text-sm leading-5 text-warning" numberOfLines={1}>{`${e.editingBy} is editing this line`}</Text>
  // q316 (Sam Dec 17): a quiet "Validated by Carol" while the words are as validated; changing them takes the
  // validation off (the store clears it with the change), so this goes as soon as they type
  if (e.validatedBy) return <Text className="shrink font-sans text-sm leading-5 text-success" numberOfLines={1}>{`Validated by ${e.validatedBy}`}</Text>
  const can = store.can('editTranslation')
  return <Text className={`shrink font-sans text-sm leading-5 ${can && storageKept ? 'text-success' : 'text-muted'}`} numberOfLines={1}>{!can ? 'Read only' : storageKept ? 'Saved' : 'Kept until the app closes'}</Text>
}

/** The placeholder of an empty translation box. */
export const writePlaceholder = (store: ProjectStore) => (store.can('editTranslation') ? 'Write the translation' : 'Viewers can read this line')

/** Words that fit, then the bar above the keyboard: Undo, Words that fit, Draft, Line break. */
export function EditorBar({ e }: { e: LineEditing }) {
  const insets = useSafeAreaInsets()
  // With the keyboard up, the bar sits on the keyboard, so it needs no room for the gesture bar
  const [keyboardUp, setKeyboardUp] = useState(Keyboard.isVisible())
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardUp(false))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  const { canEdit, showWords, words, text } = e
  return (
    <>
      {showWords && canEdit ? (
        <View className="flex-row flex-wrap gap-2 border-t border-border bg-surface px-2 pt-2">
          {words.length === 0 ? <Text className="p-2 font-sans text-sm leading-5 text-muted">No words to suggest here.</Text> : null}
          {words.map((w) => (
            <Button key={w} size="sm" variant="secondary" isDisabled={!canEdit} onPress={() => e.change(`${text.replace(/\s+$/, '')} ${w}`)}>
              {w}
            </Button>
          ))}
        </View>
      ) : null}
      <View className={`flex-row items-center gap-2 bg-surface px-2 py-2 ${showWords && canEdit ? '' : 'border-t border-border'}`} style={{ paddingBottom: 8 + (keyboardUp ? 0 : insets.bottom) }}>
        <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Undo" isDisabled={!canEdit} onPress={e.undo}>
          <Icon icon={Undo2} size={18} tone="foreground" />
        </Button>
        <Button size="sm" variant={showWords ? 'primary' : 'secondary'} isDisabled={!canEdit} onPress={() => e.setShowWords((s) => !s)}>
          Words that fit
        </Button>
        <Button size="sm" variant="secondary" isDisabled={!e.canDraft} onPress={e.draft}>
          <Icon icon={Sparkles} size={16} tone="accent" />
          <Button.Label>Draft</Button.Label>
        </Button>
        <View className="flex-1" />
        <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Line break" isDisabled={!canEdit} onPress={e.lineBreak}>
          <Icon icon={CornerDownLeft} size={18} tone="foreground" />
        </Button>
      </View>
    </>
  )
}
