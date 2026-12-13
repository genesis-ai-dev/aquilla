'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// Parts the work screen and the reading view share: the floating dock, the selection bar, the toast, and the
// chapter switching they both use.

import { useState } from 'react'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../design/aquilla'
import { lineState, type Line } from '../data/types'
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

/** .dock — Search, ‹ the chapter ›, More, floating at the bottom. The chapter name also says the save state. */
export function Dock() {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const store = useProject()
  const [ui] = useUi()
  const nav = useNav()
  const step = useChapterStep()
  const chapter = store.chapter(ui.chapterId)
  const status = statusWords(store, ui.chapterId, p)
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
      layout={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + metrics.dockBottom, height: metrics.dockHeight, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, gap: 2 }}
    >
      <DockButton icon="search" onPress={() => nav.navigate('Search', {})} />
      <DockButton icon="chevron-left" narrow onPress={step.prev} />
      <View gestureRecognizers={[swipe]} layout={{ flex: 1, minWidth: 0, alignItems: 'center' }}>
        <Pressable onPress={() => nav.navigate('Chapters')} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <T t="dockChapter" color={p.ink} numberOfLines={1}>{chapter.title}</T>
          <Icon name="chevron-down" size={17} color={p.quiet} />
        </Pressable>
        <Pressable
          onPress={() => (store.status.kind === 'failed' ? void store.syncNow() : nav.navigate('Connection'))}
          layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 }}
        >
          <Dot color={status.dot} />
          <T t="dockSub" color={p.quiet} numberOfLines={1}>{status.words}</T>
        </Pressable>
      </View>
      <DockButton icon="chevron-right" narrow onPress={step.next} />
      <DockButton icon="ellipsis" onPress={() => nav.navigate('FileMenu')} />
    </View>
  )
}

function DockButton({ icon, onPress, narrow }: { icon: IconName; onPress?: () => void; narrow?: boolean }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} isDisabled={!onPress} pressedScale={0.9} style={{ cornerRadius: 18, opacity: onPress ? 1 : 0.35 }} layout={{ width: narrow ? 40 : 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={24} color={narrow ? p.quiet : p.ink} />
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
