'use no memo'
// The top of a chapter (Sam, Dec 12: "getting around, like the laptop"): ‹, the file and project, a right-hand slot,
// then the laptop's editor bar: History at the far left, and the view switcher with the laptop's four views in its
// order and icons (components/EditorModeToggle.tsx): Text (Pencil), Media (AudioWaveform, the squiggle, never a
// film), Transcribe (Captions) and Agent (Bot). The open view shows its icon and name; the others only their icon.

import type { ReactNode } from 'react'
import { View } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../design/aquilla'
import { useProject, useUi } from '../app/state'
import { useNav, type Nav } from '../app/routes'
import { Icon, type IconName } from '../ui/Icon'
import { Pressable, RoundButton } from '../ui/parts'
import { T } from '../ui/T'
import type { UiStore } from '../app/state'

export type ChapterView = 'text' | 'media' | 'transcribe' | 'agent'

export const VIEWS: { key: ChapterView; label: string; icon: IconName }[] = [
  { key: 'text', label: 'Text', icon: 'pencil' },
  { key: 'media', label: 'Media', icon: 'audio-waveform' },
  { key: 'transcribe', label: 'Transcribe', icon: 'captions' },
  { key: 'agent', label: 'Agent', icon: 'bot' },
]

/** The phone has no Transcribe view yet; the laptop does. */
const ON_PHONE: Record<ChapterView, boolean> = { text: true, media: true, transcribe: false, agent: true }

/**
 * Moves between the views of one chapter. Text is the chapter's work screen, which stays underneath: going to Text
 * pops back to it, and Media and Agent replace each other on top of it, so ‹ from either goes back to Text.
 */
export function goToView(nav: Nav, ui: UiStore, from: ChapterView, to: ChapterView, chapterId: string) {
  if (to === from) return
  if (!ON_PHONE[to]) return ui.toast('Transcribe is on the computer for now.')
  const hasWork = nav.getState().routes.some((r) => r.name === 'Work')
  if (to === 'text') return hasWork ? nav.popTo('Work') : nav.replace('Work')
  if (to === 'media') return from === 'text' ? nav.navigate('Media', { chapterId }) : nav.replace('Media', { chapterId })
  return from === 'text' ? nav.navigate('Agent', { inFile: true }) : nav.replace('Agent', { inFile: true })
}

/** The segmented switcher (laptop: bg-muted track, the open tab white with a small shadow). */
export function ViewSwitcher({ view }: { view: ChapterView }) {
  const p = usePalette()
  const shadows = useShadows()
  const nav = useNav()
  const [ui, uiStore] = useUi()
  return (
    <View style={{ background: p.chip, cornerRadius: 14 }} layout={{ flex: 1, minWidth: 0, height: 44, flexDirection: 'row', padding: 3, gap: 2 }}>
      {VIEWS.map((v) => {
        const on = v.key === view
        return (
          <Pressable
            key={v.key}
            onPress={() => goToView(nav, uiStore, view, v.key, ui.chapterId)}
            pressedScale={0.96}
            style={{ background: on ? p.paper : undefined, cornerRadius: 11, boxShadow: on ? shadows.card?.slice(0, 1) : undefined, opacity: on || ON_PHONE[v.key] ? 1 : 0.45 }}
            layout={{ flex: on ? 1.7 : 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 6 }}
          >
            <Icon name={v.icon} size={19} color={on ? p.ink : p.quiet} />
            {on ? <T t="switcher" color={p.ink} numberOfLines={1}>{v.label}</T> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

/** ‹ file / project · right slot, then History + the switcher. */
export function ChapterTop({ view, right, onBack }: { view: ChapterView; right?: ReactNode; onBack?: () => void }) {
  const p = usePalette()
  const store = useProject()
  const [ui] = useUi()
  const nav = useNav()
  const file = store.file(ui.fileId)
  const back = onBack ?? (() => (nav.canGoBack() ? nav.goBack() : nav.reset({ index: 0, routes: [{ name: 'Tabs' }] })))
  return (
    <View>
      <View layout={{ height: metrics.headerHeight, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 14 }}>
        <RoundButton icon="chevron-left" onPress={back} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          {/* The mock-up: "Mark 1" over "Gospel of Mark · Swahili" */}
          <T t="headerTitle" color={p.ink} numberOfLines={1}>{store.chapter(ui.chapterId).title}</T>
          <T t="headerSub" color={p.quiet} numberOfLines={1} layout={{ marginTop: 2 }}>{store.project.name.includes(file.targetLanguage) ? store.project.name : [store.project.name, file.targetLanguage].filter(Boolean).join(' · ')}</T>
        </View>
        {right}
      </View>
      <ChapterBar view={view} />
    </View>
  )
}

/**
 * The laptop's editor bar: History at the far left, then the switcher. History opens the app's undo history unless
 * the view keeps its own (Media: the timeline's Undo, Redo and recent changes, in a card under the bar).
 */
export function ChapterBar({ view, onHistory }: { view: ChapterView; onHistory?: () => void }) {
  const p = usePalette()
  const nav = useNav()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 8 }}>
      <Pressable onPress={onHistory ?? (() => nav.navigate('UndoHistory'))} pressedScale={0.92} style={{ background: p.chip, cornerRadius: 14 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <Icon name="history" size={20} color={p.ink} />
      </Pressable>
      <ViewSwitcher view={view} />
    </View>
  )
}
