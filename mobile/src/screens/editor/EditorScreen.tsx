'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// The full-screen line editor (mock-up "editor-keyboard"): Done, ‹ the reference ›, and a solid blue Validate that
// turns into a green "Validated"; the source in a rounded blue-washed panel; the translation large on white; the
// suggested next words in grey, accepted by swiping over them (q188, no Accept button); and the bar above the
// keyboard: Undo, Aa, Words that fit, Draft and Line break. Return goes to the next line.
//
// Everything saves on the phone as you type (and leaves in the background when there is a connection), so Done,
// the system back gesture and dragging the header down all just close it.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useKeyboardInset, useSafeAreaInsets, View, type TextInputChange, type TextInputEdit, type TextInputRef } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { lineState, shortRef, titleRef } from '../../data/types'
import { splitLineId } from '../../data/cells'
import { continuation, suggestNextWords } from '../../data/orrin'
import { useApp, useProject } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { Input } from '../../ui/Input'
import { ghostTextAvailable, setCaret } from '../../native/phone'
import { useLongPress, usePan, useTap } from '../../ui/gestures'
import { ToastView } from '../common'
import { useUi } from '../../app/state'

const SAVE_DELAY_MS = 400

export function EditorScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardInset()
  const { lineId, editSource } = useParams('Editor')
  const { ui, isOnDisk, session } = useApp()
  const [uiState] = useUi()
  const store = useProject()
  const nav = useNav()
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const file = chapter ? store.file(chapter.fileId) : undefined
  const lines = chapter ? store.chapterLines(chapter.id) : []
  const at = lines.findIndex((l) => l.id === lineId)
  const canEdit = store.can('editTranslation')
  const canValidate = store.can('validate')

  const input = useRef<TextInputRef>(null)
  const sourceInput = useRef<TextInputRef>(null)
  const [text, setText] = useState(line?.target ?? '')
  // What is typed but not saved yet, per field; saved together after a pause (one outbox write, not one per key)
  const pending = useRef<{ lineId: string; text: string } | undefined>(undefined)
  const pendingSource = useRef<{ lineId: string; text: string } | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // A replacement made while the keyboard was composing a word: NitroUI applies it once the word is confirmed, so
  // that is the value to save then (with the caret to put back), not the confirmed word's text
  const heldReplace = useRef<{ text: string; caret: number } | undefined>(undefined)
  const allowNewline = useRef(false)
  const [showFormat, setShowFormat] = useState(false)
  const [showWords, setShowWords] = useState(false)
  // The grey words continue the typed line inside the field (q188); without the native module they take a line of
  // their own under it, as before
  const [inlineGhost, setInlineGhost] = useState(ghostTextAvailable)

  const flush = () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
    const p2 = pending.current
    const src = pendingSource.current
    pending.current = undefined
    pendingSource.current = undefined
    if (src) store.editSource(src.lineId, src.text)
    if (p2) store.editTarget(p2.lineId, p2.text)
  }
  const scheduleSave = () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_DELAY_MS)
  }
  /** After the field was set from code: nothing typed is waiting any more (it would overwrite what was set). */
  const dropPending = () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
    pending.current = undefined
    heldReplace.current = undefined
  }

  // A new line: show its text, clear "someone else changed this", and save whatever was typed on the last one
  useLayoutEffect(() => {
    setText(store.line(lineId)?.target ?? '')
    store.markSeen(lineId)
  }, [lineId, store])
  useEffect(() => {
    const id = setTimeout(() => (editSource ? sourceInput.current?.focus() : input.current?.focus()), 250)
    return () => clearTimeout(id)
  }, [lineId, editSource])
  // Leaving by any route (Done, back gesture, drag down) saves
  useEffect(() => () => flush(), [])
  // Live: the others see this line as being edited from the phone (as the website holds a line while its editor is
  // open), and its file and line as where the phone is; let go on the next line or on leaving
  const cellId = splitLineId(lineId).cellId
  const fileOfLine = splitLineId(lineId).fileId
  useEffect(() => {
    const live = session.live
    live?.setPresence({ fileId: fileOfLine, cellId })
    if (canEdit) live?.claim(cellId)
    return () => {
      live?.release()
      live?.setPresence({ fileId: fileOfLine })
    }
  }, [session, cellId, fileOfLine, canEdit])
  const editingBy = store.othersEditing[cellId]

  const go = (delta: number) => {
    const next = lines[at + delta]
    if (!next) return
    flush()
    ui.reveal(next.id)
    nav.setParams({ lineId: next.id, editSource: false })
  }
  const done = () => {
    flush()
    ui.reveal(lineId)
    nav.goBack()
  }

  const onBeforeTextChange = (edit: TextInputEdit) => {
    if (!canEdit) return edit.text
    const added = edit.proposedText.length - edit.text.length
    if (added === 1 && edit.proposedText.split('\n').length > edit.text.split('\n').length && !allowNewline.current) {
      // Return means "next line" (q: Return says next); Line break in the bar adds a real break
      setTimeout(() => go(1), 0)
      return edit.text
    }
    allowNewline.current = false
    return edit.proposedText
  }

  const onTextChanged = (change: TextInputChange) => {
    // Mid-word on a composing keyboard: show it, but save once, when the word is confirmed
    if (change.markedTextRange) {
      setText(change.text)
      if (timer.current !== undefined) clearTimeout(timer.current)
      timer.current = undefined
      return
    }
    const held = heldReplace.current
    heldReplace.current = undefined
    const value = held ? held.text : change.text
    if (held && input.current) setCaret(input.current, held.caret)
    setText(value)
    pending.current = { lineId, text: value }
    scheduleSave()
  }

  /** Sets the field from code (a suggestion, a word, a line break) and puts the caret after what was inserted. */
  const replaceText = (value: string, caret = value.length) => {
    const field = input.current
    if (field?.markedTextRange) {
      // NitroUI holds setText back until the word being composed is confirmed; save and place the caret then
      field.setText(value)
      heldReplace.current = { text: value, caret }
      setText(value)
      return
    }
    field?.setText(value)
    if (field) setCaret(field, caret)
    setText(value)
    pending.current = { lineId, text: value }
    scheduleSave()
  }

  const suggestion = line && store.settings.suggestNextWords && canEdit ? suggestNextWords(line.source, text) : ''
  // What continues the typed text exactly (a space first, or none mid-word); the inline grey words show just this
  const rest = suggestion && line ? continuation(line.source, text) : ''
  const ghost = /\s$/.test(text) ? rest.replace(/^\s+/, '') : rest
  const acceptSuggestion = () => {
    if (!rest) return
    replaceText(`${text.replace(/\s+$/, '')}${rest}`)
  }
  const swipeAccept = usePan('x', {
    onEnd(dx, _dy, vx, _vy, _v, cancelled) {
      if (!cancelled && (Math.abs(dx) > 30 || Math.abs(vx) > 500)) acceptSuggestion()
    },
  })
  const tapAccept = useTap(acceptSuggestion)

  // Swipe on the source: previous or next line
  const swipeSource = usePan('x', {
    onEnd(dx, _dy, vx, _vy, _v, cancelled) {
      if (cancelled) return
      if (dx < -50 || vx < -700) go(1)
      else if (dx > 50 || vx > 700) go(-1)
    },
  })
  // Drag the header down: close (it saves)
  const dragHeader = usePan('y', {
    onEnd(_dx, dy, _vx, vy, _v, cancelled) {
      if (!cancelled && (dy > 80 || vy > 900)) done()
    },
  })

  const words = useMemo(() => {
    if (!suggestion) return []
    return [...new Set(suggestion.replace(/[.,;:!?”“"]/g, '').split(/\s+/).filter(Boolean))].slice(0, 4)
  }, [suggestion])

  if (!line || !chapter || !file) return null
  const state = lineState(line)
  const isValidated = state === 'validated'
  const ref = titleRef(chapter, line)

  const validate = () => {
    flush()
    const r = store.toggleValidation(line.id)
    if (!r.ok) ui.toast(r.reason)
  }
  const draft = () => {
    // Save what was typed first, so the AI draft replaces it (and a late save can't write it back over the draft)
    flush()
    const r = store.draftWithAI([line.id], text.trim() === '' ? 'empty-only' : 'replace')
    if (r.ok) {
      const value = store.line(line.id)?.target ?? ''
      input.current?.setText(value)
      dropPending()
      setText(value)
      ui.toast('AI draft in place. Your words are in Edit history.', { label: 'Undo', run: () => undo() })
    } else ui.toast(r.reason)
  }
  const undo = () => {
    flush()
    const hadAny = store.undoEntries.length > 0
    store.undo()
    const value = store.line(line.id)?.target ?? ''
    input.current?.setText(value)
    dropPending()
    setText(value)
    if (!hadAny) ui.toast('Nothing to undo.')
  }
  const lineBreak = () => {
    const value = input.current?.text ?? text
    const caret = input.current?.selectedTextRange?.end ?? value.length
    replaceText(`${value.slice(0, caret)}\n${value.slice(caret)}`, caret + 1)
  }
  const format = () => ui.toast("Bold, italic and the rest need rich text, which NitroUI's text field doesn't have yet.")

  return (
    <View style={{ background: p.paper }} layout={{ flex: 1, paddingTop: insets.top }}>
      {/* .edh */}
      <View gestureRecognizers={[dragHeader]} layout={{ height: 60, flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 12, gap: 6 }}>
        <Pressable onPress={done} layout={{ width: 58, height: 44, justifyContent: 'center', flexShrink: 0 }}>
          <T t="editorDone" color={p.blue}>Done</T>
        </Pressable>
        {/* Dec 12: just the line's reference, centred between its own ‹ and › (not "Season 1 · Ep…") */}
        <View layout={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
          <Pressable onPress={() => go(-1)} isDisabled={at <= 0} style={{ opacity: at <= 0 ? 0.35 : 1 }} layout={{ width: 40, height: 44, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Icon name="chevron-left" size={22} color={p.quiet} />
          </Pressable>
          <T t="editorRef" color={p.ink} numberOfLines={1} align="center" layout={{ flexShrink: 1 }}>{ref}</T>
          <Pressable onPress={() => go(1)} isDisabled={at >= lines.length - 1} style={{ opacity: at >= lines.length - 1 ? 0.35 : 1 }} layout={{ width: 40, height: 44, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Icon name="chevron-right" size={22} color={p.quiet} />
          </Pressable>
        </View>
        <ValidateRound isValidated={isValidated} isDisabled={!isValidated && (!canValidate || text.trim() === '')} onPress={validate} />
      </View>

      {/* .epane — the source */}
      <View gestureRecognizers={[swipeSource]} style={{ background: p.wash, cornerRadius: 22 }} layout={{ marginTop: 2, marginHorizontal: 12, paddingTop: 6, paddingRight: 6, paddingBottom: 16, paddingLeft: 18 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40 }}>
          <T t="editorHead" color={p.quiet} layout={{ flex: 1 }}>{line.kind === 'heading' ? `${file.sourceLanguage} heading` : `${file.sourceLanguage.replace(/ \(.*\)$/, '')} source`}</T>
          <HeadIcon icon="ellipsis" size={22} onPress={() => nav.navigate('LineMenu', { lineId: line.id, half: 'source' })} />
        </View>
        {editSource ? (
          <View style={{ background: p.inputFill, cornerRadius: 14 }} layout={{ marginRight: 12, paddingHorizontal: 10 }}>
            <Input
              key={`src-${line.id}`}
              ref={sourceInput}
              t="editorSource"
              scale={store.settings.textScale}
              color={p.ink}
              placeholderColor={p.inputPlaceholder}
              accentColor={p.blue}
              multiline
              defaultValue={line.source}
              onTextChanged={(c) => {
                pendingSource.current = { lineId: line.id, text: c.text }
                if (!c.markedTextRange) scheduleSave()
              }}
              layout={{ minHeight: 90 }}
            />
          </View>
        ) : (
          <T t="editorSource" color={p.slate} scale={store.settings.textScale} layout={{ paddingRight: 12 }}>{line.source}</T>
        )}
      </View>

      {/* .eta — the translation */}
      <View layout={{ flex: 1, paddingTop: 10, paddingRight: 12, paddingLeft: 30 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40 }}>
          <T t="editorHead" color={p.quiet}>{`${file.targetLanguage} translation`}</T>
          {editingBy ? (
            <T t="editorHead" color={p.amber} numberOfLines={1} layout={{ flexShrink: 1 }}>{`${editingBy} is editing this line`}</T>
          ) : (
            <T t="editorHead" color={canEdit && isOnDisk ? p.leaf : p.quiet}>{!canEdit ? 'Read only' : isOnDisk ? 'Saved' : 'Kept until the app closes'}</T>
          )}
          <View layout={{ flex: 1 }} />
          <HeadIcon icon="play" size={20} onPress={() => ui.toast('Playing a line is designed with listening (area 5).')} />
          <HeadIcon icon="mic" size={20} onPress={() => ui.toast('Recording is designed with listening (area 5).')} />
          <HeadIcon icon="ellipsis" size={22} onPress={() => nav.navigate('LineMenu', { lineId: line.id, half: 'target' })} />
        </View>
        {/* The translation field, in the mock-up's Literata (q268; font and colours set natively, ui/Input.tsx) */}
        {/* Grey words ahead, inline: a tap on them or Tab accepts (native), and so does a sideways swipe on the field (q188) */}
        <View gestureRecognizers={inlineGhost && suggestion ? [swipeAccept] : []} style={{ background: p.inputFill, cornerRadius: 14 }} layout={{ marginRight: 6, paddingHorizontal: 8, flexShrink: 1, minHeight: 64 }}>
          <Input
            key={line.id}
            ref={input}
            t="editorTarget"
            scale={store.settings.textScale}
            color={p.ink}
            placeholderColor={p.inputPlaceholder}
            accentColor={p.blue}
            multiline
            defaultValue={line.target}
            placeholder={canEdit ? 'Write the translation' : 'Viewers can read this line'}
            onBeforeTextChange={onBeforeTextChange}
            onTextChanged={onTextChanged}
            ghost={inlineGhost ? ghost : ''}
            ghostColor={p.quiet}
            onAcceptGhost={acceptSuggestion}
            onGhostUnavailable={() => setInlineGhost(false)}
            layout={{ flexShrink: 1, minHeight: 56, maxHeight: 260 }}
          />
        </View>
        {suggestion && !inlineGhost ? (
          // Without the native module: the grey words on their own line under the field; swipe or tap to accept
          <View gestureRecognizers={[swipeAccept, tapAccept]} layout={{ flexShrink: 0, paddingTop: 10, paddingBottom: 10, paddingHorizontal: 8, marginRight: 6 }}>
            <T t="editorTarget" scale={store.settings.textScale} color={p.quiet} style={{ opacity: 0.8 }}>{suggestion}</T>
          </View>
        ) : null}
      </View>

      {/* Words that fit, then the bar above the keyboard */}
      {showWords ? (
        <View style={{ background: p.keybar }} layout={{ flexDirection: 'row', gap: 6, paddingHorizontal: 8, paddingTop: 8 }}>
          {words.length === 0 ? <T t="hint" color={p.quiet} layout={{ padding: 8 }}>No words to suggest here.</T> : null}
          {words.map((w) => (
            <Pressable key={w} onPress={() => replaceText(`${text.replace(/\s+$/, '')} ${w}`)} style={{ background: p.key, cornerRadius: 13 }} layout={{ height: 40, paddingHorizontal: 12, justifyContent: 'center' }}>
              <T t="key" color={p.ink}>{w}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={{ background: p.keybar }} layout={{ height: 58, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 6 }}>
        <Key icon="undo-2" onPress={undo} />
        <Key icon="a-large-small" on={showFormat} onPress={() => setShowFormat((s) => !s)} />
        <Key label="Words that fit" on={showWords} onPress={() => setShowWords((s) => !s)} />
        <Key icon="sparkles" label="Draft" tone="ai" onPress={draft} />
        <View layout={{ flex: 1 }} />
        <Key
          icon="corner-down-left"
          onPress={() => {
            allowNewline.current = true
            lineBreak()
          }}
        />
      </View>
      {showFormat ? (
        <View style={{ background: p.keybar }} layout={{ flexDirection: 'row', gap: 6, paddingVertical: 8, paddingHorizontal: 10 }}>
          {['B', 'I', 'U', 'S', 'Code', 'Clear'].map((k) => (
            <Pressable key={k} onPress={format} style={{ background: p.key, cornerRadius: 13 }} layout={{ flex: 1, height: 46, alignItems: 'center', justifyContent: 'center' }}>
              <T t={k.length > 1 ? 'key' : 'button'} color={p.ink}>{k}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={{ background: p.keybar }} layout={{ height: keyboard + insets.bottom }} />
      <ToastView ui={uiState} uiStore={ui} />
    </View>
  )
}

function HeadIcon({ icon, size, onPress }: { icon: IconName; size: number; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} pressedScale={0.9} layout={{ width: 42, height: 40, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={size} color={p.quiet} />
    </Pressable>
  )
}

/** .acc .k — a key in the bar above the keyboard. */
function Key({ icon, label, onPress, on, tone }: { icon?: IconName; label?: string; onPress: () => void; on?: boolean; tone?: 'ai' }) {
  const p = usePalette()
  const ink = on ? p.onBlue : tone === 'ai' ? p.violet : p.ink
  return (
    <Pressable onPress={onPress} pressedScale={0.94} style={{ background: on ? p.blue : p.key, cornerRadius: 13 }} layout={{ height: 42, minWidth: 42, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, flexShrink: 0 }}>
      {icon ? <Icon name={icon} size={label ? 17 : 20} color={ink} /> : null}
      {label ? <T t="key" color={ink}>{label}</T> : null}
    </Pressable>
  )
}

/**
 * The round Validate (Dec 12): the laptop's double tick on blue to validate, on pale green once validated. No words
 * beside it; a long press says "Validate" or "Validated" beside it (inside the bar, which the panes below would cover).
 */
function ValidateRound({ isValidated, isDisabled, onPress }: { isValidated: boolean; isDisabled: boolean; onPress: () => void }) {
  const p = usePalette()
  const [isLabelShown, setLabelShown] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const tap = useTap(isDisabled ? undefined : onPress)
  const hold = useLongPress(() => {
    setLabelShown(true)
    if (hideTimer.current !== undefined) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setLabelShown(false), 1600)
  })
  useEffect(() => () => clearTimeout(hideTimer.current), [])
  // The label is the bar's own child (absolute, left of the button): a child of the 48-point button would be clipped
  return (
    <>
      {isLabelShown ? (
        <View style={{ background: p.inverse, cornerRadius: 10 }} layout={{ position: 'absolute', top: 10, right: 66, paddingHorizontal: 10, paddingVertical: 6 }}>
          <T t="label" color={p.onInverse} numberOfLines={1}>{isValidated ? 'Validated' : 'Validate'}</T>
        </View>
      ) : null}
      <View layout={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <View
          gestureRecognizers={[tap, hold]}
          style={{ background: isValidated ? p.leafWash : p.blue, cornerRadius: 22, opacity: isDisabled ? 0.45 : 1 }}
          layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <Icon name="check-check" size={21} color={isValidated ? p.leaf : p.onBlue} />
        </View>
      </View>
    </>
  )
}
