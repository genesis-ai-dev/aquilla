'use no memo'
// Area 4's sheets and the slim player: Listening options (m-listen-opts), Speed (m-listen-speed), and the slim
// player that rides above the dock once Listen is left (m-work-mini).

import { useSyncExternalStore } from 'react'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../../design/aquilla'
import { listenKey } from '../../data/listen'
import { useApp, useAudio, useListen, useProject, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { Group, GroupLabel, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { Icon } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { player } from '../../native/audio'
import { personName } from './ListenScreen'

/** Listening (m-listen-opts): "Yours, on every device", then what runs on this chapter. */
export function ListenOptionsSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [ui] = useUi()
  const [ls] = useListen()
  const line = ls.lineId ? store.line(ls.lineId) : undefined
  const chapter = store.chapter(line?.chapterId ?? ui.chapterId)
  const file = store.file(chapter.fileId)
  const s = audio.settings
  const set = audio.setSettings.bind(audio)
  const unrecorded = store.chapterLines(chapter.id).filter((l) => !audio.playing(l.id)).length
  return (
    <SheetScreen title="Listening" sub={`${chapter.title} · ${file.book} · ${file.targetLanguage} Bible`} onClose={() => nav.goBack()}>
      <GroupLabel>Yours, on this phone</GroupLabel>
      <Group>
        <SwitchRow tint={p.plum} icon="list-ordered" label="Skip lines with nothing to play" sub={s.skipEmpty ? 'Goes straight to the next recorded line' : 'Off: playing stops there so you can record it'} value={s.skipEmpty} onChange={(v) => set({ skipEmpty: v })} />
        <SwitchRow tint={p.plum} icon="check-check" label="Approve, then play the next" sub="Checks a chapter in one go" value={s.approveThenNext} onChange={(v) => set({ approveThenNext: v })} />
        <SwitchRow tint={p.plum} icon="map-pin" label="Follow the line that plays" sub="Keeps it at the top" value={s.follow} onChange={(v) => set({ follow: v })} />
        <SwitchRow
          icon="gauge"
          label="Full-quality voices"
          sub={s.fullQuality ? 'On: original files' : 'Off: smaller files'}
          info="Off, takes stream as smaller compressed copies, which sound the same for speech and start faster on a weak connection or mobile data. Takes kept on this phone always play from the phone."
          value={s.fullQuality}
          onChange={(v) => set({ fullQuality: v })}
        />
      </Group>
      <GroupLabel>This chapter</GroupLabel>
      <Group>
        <Row tint={p.plum} icon="list-checks" label="Check every take against the text" sub="Takes a few minutes; keeps going" onPress={() => nav.navigate('Elsewhere', { title: 'Checking takes against the text', text: 'The check runs on the server (it hears each take and compares it with the line), with a banner here that shows progress and the hourly limit. It comes with the transcription work on the server; nothing is checked on the phone.' })} />
        <Row tint={p.plum} icon="sparkles" label="AI voice for lines with no recording" sub={unrecorded === 1 ? '1 line' : `${unrecorded} lines`} onPress={() => nav.navigate('Elsewhere', { title: 'AI voice for lines with no recording', text: 'Making AI voice takes (voice, cost and allowance, progress with Stop) belongs to the Voices and Library area. It opens here when that area is built.' })} />
        <Row tint={p.plum} icon="play" label="Play only some lines" sub="Tick them on the work screen, then More" />
      </Group>
    </SheetScreen>
  )
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]

/** Speed (m-listen-speed): takes, source and film together. */
export function ListenSpeedSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const { listen } = useApp()
  return (
    <SheetScreen title="Speed" sub="Takes, source and film together" onClose={() => nav.goBack()}>
      <Group>
        {SPEEDS.map((r) => {
          const on = audio.settings.speed === r
          return (
            <Row
              key={r}
              label={`${r}×`}
              sub={r === 1 ? 'Normal' : undefined}
              trailing={
                <View style={{ borderColor: on ? p.blue : p.quiet, cornerRadius: 12 }} layout={{ width: 24, height: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }}>
                  {on ? <View style={{ background: p.blue, cornerRadius: 6 }} layout={{ width: 12, height: 12 }} /> : null}
                </View>
              }
              onPress={() => {
                listen.setSpeed(r)
                nav.goBack()
              }}
            />
          )
        })}
      </Group>
    </SheetScreen>
  )
}

/** .mini — the slim player above the dock: the line and the take, Open Listen, pause, ⏭, × and a plum progress
 * line. It shows while Listen's queue is active (playing or paused), on any screen with a dock. */
export function MiniPlayer() {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const store = useProject()
  const audio = useAudio()
  const [ls, listen] = useListen()
  const progress = useSyncExternalStore(player.subscribe, () => {
    const s = player.get()
    if (!ls.lineId || s.key !== listenKey(ls.lineId) || s.to <= s.from) return 0
    return Math.round(((s.position - s.from) / (s.to - s.from)) * 100) / 100
  })
  const isPlaying = useSyncExternalStore(player.subscribe, () => !!ls.lineId && player.get().key === listenKey(ls.lineId) && player.get().isPlaying)
  if (!ls.active || !ls.lineId) return null
  const line = store.line(ls.lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const take = audio.playing(line.id)
  const who = take ? (take.by === 'ai' ? 'AI voice' : personName(store.person(take.by)?.name ?? take.by)) : ''
  const ref = line.kind === 'heading' ? `${chapter.title}, heading` : `${chapter.title}:${line.verse}`
  const next = listen.neighbour(line.id, 1)
  return (
    <View
      style={{ background: p.dock, cornerRadius: 20, boxShadow: shadows.float }}
      layout={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + metrics.dockBottom + metrics.dockHeight + 8, height: 58, overflow: 'hidden' }}
    >
      <View layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 4 }}>
        <Pressable onPress={() => nav.navigate('Listen', { lineId: line.id })} layout={{ flex: 1, minWidth: 0, justifyContent: 'center', height: 56 }}>
          <T t="miniTitle" color={p.ink} numberOfLines={1}>{take ? `${ref} · ${take.name}, ${who}` : `${ref} · not recorded`}</T>
          <T t="metaStrong" color={p.plum}>Open Listen</T>
        </Pressable>
        <Pressable onPress={() => listen.toggle()} layout={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={isPlaying ? 'pause' : 'play'} size={24} color={p.ink} />
        </Pressable>
        <Pressable onPress={() => listen.next()} isDisabled={!next} layout={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="skip-forward" size={24} color={next ? p.ink : p.track} />
        </Pressable>
        <Pressable onPress={() => listen.close()} layout={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="x" size={22} color={p.quiet} />
        </Pressable>
      </View>
      <View style={{ background: p.plumSoft }} layout={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 4 }}>
        <View style={{ background: p.plum }} layout={{ height: 4, width: `${Math.max(0, Math.min(100, progress * 100))}%` }} />
      </View>
    </View>
  )
}
