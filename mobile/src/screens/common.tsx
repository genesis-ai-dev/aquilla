'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// Parts the work screen and the reading view share: the floating dock, the selection bar, the toast, and the
// chapter switching they both use.

import { useState } from 'react'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../design/aquilla'
import { isScriptureTitle, lineState, shortChapterName, type Line } from '../data/types'
import { passageText } from '../data/export'
import { copyText } from '../native/phone'
import type { ProjectStore } from '../data/store'
import { useApp, useProject, useSession, useUi, type UiStore } from '../app/state'
import { useNav } from '../app/routes'
import { Icon, type IconName } from '../ui/Icon'
import { Dot, Pressable } from '../ui/parts'
import { T } from '../ui/T'
import { usePan } from '../ui/gestures'

/** Moves to the chapter before or after, keeping the swipe and the ‹ › doing the same thing. */
export function useChapterStep() {
  const store = useProject()
  const [ui, uiStore] = useUi()
  const ids = store.file(ui.fileId).chapterIds
  const at = ids.indexOf(ui.chapterId)
  const go = (delta: number) => {
    const next = ids[at + delta]
    if (next) uiStore.set({ chapterId: next, swipedOpen: undefined, reveal: undefined })
  }
  return { prev: at > 0 ? () => go(-1) : undefined, next: at < ids.length - 1 ? () => go(1) : undefined, nextId: ids[at + 1] }
}

/** The words under the chapter name in the dock: the save state, then progress. */
export function statusWords(store: ProjectStore, chapterId: string, p: ReturnType<typeof usePalette>) {
  const s = store.status
  const stats = store.chapterStats(chapterId)
  const progress =
    stats.validated === stats.total
      ? 'all validated'
      : stats.validated + stats.translated + stats.ai === 0
        ? `0 of ${stats.total} translated`
        : `${stats.validated} of ${stats.total} validated`
  if (s.kind === 'synced') return { dot: p.leaf, words: `Synced, ${progress}` }
  if (s.kind === 'saving') return { dot: p.quiet, words: 'Saving…' }
  if (s.kind === 'offline') {
    // Short enough for the dock's one line: the Connection sheet says the rest
    return { dot: p.amber, words: s.waiting === 0 ? 'Offline, all saved' : `Offline, ${s.waiting} waiting` }
  }
  return { dot: p.red, words: "Couldn't send. Retry" }
}

/** The dock's chapter name: short ("Mark 1", "S1 · E7"); a long name the header already shows becomes its place. */
export function dockName(store: ProjectStore, chapterId: string): string {
  const chapter = store.chapter(chapterId)
  const short = shortChapterName(chapter.title)
  // A book and chapter stays whole ("1 Thessalonians 3"): the name shrinks to fit before it loses the book
  if (short.length <= 14 || short === chapter.title && isScriptureTitle(short)) return short
  const file = store.file(chapter.fileId)
  return file.chapterIds.length > 1 ? `Part ${file.chapterIds.indexOf(chapterId) + 1}` : `All ${store.chapterLines(chapterId).filter((l) => l.kind === 'verse').length} lines`
}

/**
 * .dock (Dec 12, Sam's note #9) — Search, ‹, the chapter's short name with its ⌄, ›, ⋯. Under the name a thin bar
 * instead of words: validated in the laptop's dark blue, translated in its light blue (the full numbers are in the
 * chapter list). Sync state lives in the Live and Synced chips; only a failed send shows here, as a red dot.
 */
export function Dock() {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const store = useProject()
  const [ui] = useUi()
  const nav = useNav()
  const step = useChapterStep()
  const stats = store.chapterStats(ui.chapterId)
  const validated = stats.total ? stats.validated / stats.total : 0
  const translated = stats.total ? (stats.translated + stats.ai) / stats.total : 0
  const failed = store.status.kind === 'failed'
  // Swipe on the chapter name: left = next chapter, right = previous
  const swipe = usePan('x', {
    onEnd(dx, _dy, vx, _vy, _v, cancelled) {
      if (cancelled) return
      if (dx < -40 || vx < -600) step.next?.()
      else if (dx > 40 || vx > 600) step.prev?.()
    },
  })
  return (
    <View
      style={{ background: p.dock, cornerRadius: metrics.dockRadius, boxShadow: shadows.float }}
      layout={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + metrics.dockBottom, height: metrics.dockHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 4 }}
    >
      <DockButton icon="search" onPress={() => nav.navigate('Search', {})} />
      <DockButton icon="chevron-left" narrow onPress={step.prev} />
      <View gestureRecognizers={[swipe]} layout={{ flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center' }}>
        <Pressable onPress={() => nav.navigate('Chapters')} layout={{ alignItems: 'center', paddingHorizontal: 6, paddingVertical: 6 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <T t="dockShort" color={p.ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{dockName(store, ui.chapterId)}</T>
            <Icon name="chevron-down" size={15} color={p.quiet} />
          </View>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 }}>
            <View style={{ background: p.track, cornerRadius: 2 }} layout={{ width: 86, height: 4, flexDirection: 'row', overflow: 'hidden' }}>
              <View style={{ background: p.progressValidated }} layout={{ width: `${validated * 100}%` }} />
              <View style={{ background: p.progressTranslated }} layout={{ width: `${translated * 100}%` }} />
            </View>
          </View>
        </Pressable>
        {failed ? (
          // Sending failed: a red dot on the bar; tapping it tries again (the Synced chip says what went wrong)
          <Pressable onPress={() => void store.syncNow()} layout={{ position: 'absolute', right: 0, top: 6, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }}>
            <Dot color={p.red} size={9} />
          </Pressable>
        ) : null}
      </View>
      <DockButton icon="chevron-right" narrow onPress={step.next} />
      <DockButton icon="ellipsis" onPress={() => nav.navigate('FileMenu')} />
    </View>
  )
}

function DockButton({ icon, onPress, narrow }: { icon: IconName; onPress?: () => void; narrow?: boolean }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} isDisabled={!onPress} pressedScale={0.9} style={{ cornerRadius: 18, opacity: onPress ? 1 : 0.35 }} layout={{ width: narrow ? 42 : 46, height: 48, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <Icon name={icon} size={narrow ? 22 : 23} color={narrow ? p.quiet : p.ink} />
    </Pressable>
  )
}

/** .selb — replaces the dock while lines are ticked: Validate (green), Copy, More; Translate when all are empty. */
export function SelectionBar({ onCopy }: { onCopy: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const ids = [...(ui.selection ?? [])]
  const lines = ids.map((id) => store.line(id)).filter((l) => l !== undefined)
  const allEmpty = lines.length > 0 && lines.every((l) => lineState(l) === 'empty')
  const none = lines.length === 0
  const canValidate = store.can('validate')
  const validate = () => {
    const r = store.validate(ids)
    if (r.ok) {
      uiStore.toast(`Validated ${r.count} ${r.count === 1 ? 'line' : 'lines'}`, { label: 'Undo', run: () => store.undo() })
      uiStore.stopSelecting()
    } else uiStore.toast(r.reason)
  }
  const translate = () => {
    const r = store.draftWithAI(ids, 'empty-only')
    if (r.ok) {
      uiStore.toast(`AI drafted ${r.count} ${r.count === 1 ? 'line' : 'lines'}`, { label: 'Undo', run: () => store.undo() })
      uiStore.stopSelecting()
    } else uiStore.toast(r.reason)
  }
  return (
    <View
      style={{ background: p.inverse, cornerRadius: metrics.dockRadius, boxShadow: shadows.float }}
      layout={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + metrics.dockBottom, height: metrics.dockHeight, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 }}
    >
      <SelButton icon="check-check" label="Validate" fill={p.leaf} ink="#FFFFFF" isDisabled={none || allEmpty || !canValidate} onPress={validate} />
      {allEmpty ? (
        <SelButton icon="sparkles" label="Translate" fill={p.violet} ink="#FFFFFF" onPress={translate} />
      ) : (
        <SelButton label="Copy" fill={p.inverseSoft} ink={p.onInverse} isDisabled={none} onPress={onCopy} />
      )}
      <SelButton label="More" fill={p.inverseSoft} ink={p.onInverse} onPress={() => nav.navigate('SelectionMore')} />
    </View>
  )
}

function SelButton({ icon, label, fill, ink, onPress, isDisabled }: { icon?: IconName; label: string; fill: string; ink: string; onPress: () => void; isDisabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      isDisabled={isDisabled}
      style={{ background: fill, cornerRadius: 16, opacity: isDisabled ? 0.4 : 1 }}
      layout={{ flex: 1, height: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 10 }}
    >
      {icon ? <Icon name={icon} size={19} color={ink} /> : null}
      <T t="bodyStrong" color={ink} numberOfLines={1}>{label}</T>
    </Pressable>
  )
}

/** .toast — a message above the dock, with Undo where a change can be undone. */
export function ToastView({ ui, uiStore, bottom }: { ui: ReturnType<typeof useUi>[0]; uiStore: UiStore; bottom?: number }) {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const t = ui.toast
  if (!t) return null
  return (
    <View
      style={{ background: p.inverse, cornerRadius: 20, boxShadow: shadows.float }}
      layout={{ position: 'absolute', left: 20, right: 20, bottom: bottom ?? insets.bottom + metrics.dockBottom + metrics.dockHeight + 14, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 8, paddingVertical: 8 }}
    >
      <T t="toast" color={p.onInverse} layout={{ flex: 1 }}>{t.text}</T>
      {t.action ? (
        <Pressable
          onPress={() => {
            t.action?.run()
            uiStore.hideToast()
          }}
          layout={{ height: 42, minWidth: 84, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
        >
          <T t="toastAction" color={p.inverseLink} numberOfLines={1} layout={{ flexShrink: 0 }}>{t.action.label}</T>
        </Pressable>
      ) : null}
    </View>
  )
}

/** A toast that floats where there is no dock (sheets, editor). */
export function useToast() {
  const { ui } = useApp()
  return ui
}

/** Copy (q270): puts the lines' source or translation on the clipboard and says so at the bottom. */
export function copyLines(ui: UiStore, lines: Line[], half: 'source' | 'target') {
  const text = passageText(lines, half)
  if (text === '') {
    ui.toast(half === 'target' ? (lines.length === 1 ? 'This line has no translation yet.' : 'These lines have no translation yet.') : 'Nothing to copy.')
    return
  }
  const copied = lines.filter((l) => l[half].trim() !== '').length
  if (!copyText(text)) ui.toast("Couldn't reach the phone's clipboard.")
  else ui.toast(copied === 1 ? 'Copied' : `Copied ${copied} lines`)
}

/**
 * Pull to refresh and Sync now, for real (Sam, Dec 12: "not just the animation"): session.refreshNow() asks the
 * server, sends what waits and reads every change; the spinner stays until that work is done and then says how it
 * went. A failure is shown, never swallowed.
 */
export function useRealRefresh() {
  const session = useSession()
  const { ui } = useApp()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const r = await session.refreshNow()
      ui.toast(r.ok ? 'Up to date.' : r.reason)
    } catch (e) {
      ui.toast(e instanceof Error ? `Couldn’t refresh: ${e.message}` : 'Couldn’t refresh.')
    } finally {
      setRefreshing(false)
    }
  }
  return { refreshing, refresh }
}
