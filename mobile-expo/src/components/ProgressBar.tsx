// A project's bar (q201): blue for text, plum for recordings (the website's progress palette, AQU-1764). The solid
// part is validated (or approved), the faint part is done and waiting for a check.

import { Skeleton } from 'heroui-native'
import { Text, View } from 'react-native'

export function ProgressBar({ done, waiting, total, audio }: { done: number; waiting: number; total: number; audio?: boolean }) {
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / Math.max(1, total)) * 100))}%` as const
  return (
    <View className="h-1.5 flex-row overflow-hidden rounded-full bg-surface-tertiary">
      <View className={audio ? 'bg-progress-audio-validated' : 'bg-progress-text-validated'} style={{ width: pct(done) }} />
      <View className={audio ? 'bg-progress-audio-recorded' : 'bg-progress-text-translated'} style={{ width: pct(waiting) }} />
    </View>
  )
}

export function projectNumbers(files: { lines: number; validated: number; translated: number; recorded?: number; approved?: number }[]) {
  const n = files.reduce((a, f) => a + f.lines, 0)
  const v = files.reduce((a, f) => a + f.validated, 0)
  const t = files.reduce((a, f) => a + f.translated, 0)
  const rec = files.reduce((a, f) => a + (f.recorded ?? 0), 0)
  const aok = files.reduce((a, f) => a + (f.approved ?? 0), 0)
  return { n, v, t, rec, aok }
}

/**
 * In place of a project's bars and percentages while its numbers aren't known (q308): a skeleton of each bar and its
 * words while the sync worker is asked, or one plain line when it can't be (offline, or asking failed). Never 0%.
 */
export function NumbersPending({ state, bars, offline }: { state: 'loading' | 'failed'; bars: number; offline?: boolean }) {
  if (state === 'failed' || offline)
    return <Text className="font-sans text-sm leading-5 text-muted">{offline ? 'Progress shows when you’re back online' : 'Progress didn’t load. It tries again next time this opens.'}</Text>
  return (
    <View className="gap-1.5" accessible accessibilityLabel="Getting the progress">
      {Array.from({ length: bars }, (_, i) => (
        <Skeleton key={i} className="h-1.5 rounded-full" />
      ))}
      <Skeleton className="mt-0.5 h-4 w-40 rounded-md" />
    </View>
  )
}
