'use no memo'
// The slim player above the dock (the NitroUI app's listenSheets MiniPlayer): what Listen is playing, Open Listen,
// play / pause, next and ×, with a thin progress line. Shows from a card's first Play until ×.

import { useRouter } from 'expo-router'
import { Pause, Play, SkipForward } from 'lucide-react-native'
import { useSyncExternalStore } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { listenKey } from '../../data/listen'
import { player } from '../../platform/audio'
import { useAudio, useListen, useProject } from '../../state/app'
import { CloseButton } from '../CloseButton'
import { Icon } from '../Icon'

export function MiniPlayer({ bottom }: { bottom: number }) {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const store = useProject()
  const audio = useAudio()
  const listen = useListen()
  const ls = listen?.get()
  const lineId = ls?.lineId
  const progress = useSyncExternalStore(player.subscribe, () => {
    const s = player.get()
    if (!lineId || s.key !== listenKey(lineId) || s.to <= s.from) return 0
    return Math.round(((s.position - s.from) / (s.to - s.from)) * 100) / 100
  })
  const isPlaying = useSyncExternalStore(player.subscribe, () => !!lineId && player.get().key === listenKey(lineId) && player.get().isPlaying)
  if (!listen || !ls?.active || !lineId) return null
  const line = store.line(lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const take = audio.playing(line.id)
  const who = take ? (take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)) : ''
  const ref = line.kind === 'heading' ? `${chapter.title}, heading` : `${chapter.title}:${line.verse}`
  const next = listen.neighbour(line.id, 1)
  return (
    <View className="absolute left-3 right-3 h-16 overflow-hidden rounded-2xl border border-border bg-surface shadow-md" style={{ bottom: insets.bottom + bottom }}>
      <View className="flex-1 flex-row items-center pl-4 pr-1">
        <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/listen', params: { lineId: line.id } })} className="h-14 min-w-0 flex-1 justify-center">
          <Text className="font-sans text-sm font-medium leading-5 text-foreground" numberOfLines={1}>
            {take ? `${ref} · ${take.name}, ${who}` : `${ref} · not recorded`}
          </Text>
          <Text className="font-sans text-xs font-semibold leading-4 text-accent">Open Listen</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={isPlaying ? 'Pause' : 'Play'} onPress={() => listen.toggle()} className="h-12 w-12 items-center justify-center">
          <Icon icon={isPlaying ? Pause : Play} size={24} tone="foreground" />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next line" disabled={!next} onPress={() => listen.next()} className={`h-12 w-12 items-center justify-center ${next ? '' : 'opacity-30'}`}>
          <Icon icon={SkipForward} size={22} tone="foreground" />
        </Pressable>
        <CloseButton onPress={() => listen.close()} />
      </View>
      <View className="absolute bottom-0 left-0 right-0 h-1 bg-accent/15">
        <View className="h-1 bg-accent" style={{ width: `${Math.max(0, Math.min(100, progress * 100))}%` }} />
      </View>
    </View>
  )
}
