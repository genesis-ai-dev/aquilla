'use no memo'
// The Station (the NitroUI app's screens/audio/StationScreen.tsx): one take, big. Keep a part (trim) or delete a
// part, tap the wave for the playhead, zoom, loop and speed, volume in 3 dB steps, fades, even out, approve, and its
// history. Edits never rewrite the file: they are kept on the take and applied as it plays (the native player's
// setEdits), so a long take costs nothing to edit on a weak phone. The handles are HeroUI's range Slider laid over the
// wave (the same as the recorder's trim). Save and Done sit at the bottom.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Dialog, Tabs, type BottomSheetRef } from 'heroui-native'
import { RecordOverSheet } from '../../components/audio/RecordOver'
import { AudioLines, BookMarked, CheckCheck, ChevronLeft, ChevronRight, Circle, Eye, History, Mic, Minus, Pause, Play, Plus, Repeat, RotateCcw, Scissors, Trash2, Undo2 } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { BackHandler, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Slider } from 'heroui-native'
import { useAudioColors } from '../../components/audio/colors'
import { Wave } from '../../components/audio/Wave'
import { CloseButton } from '../../components/CloseButton'
import { Icon } from '../../components/Icon'
import { Group, Row, SwitchRow } from '../../components/rows'
import { notify } from '../../components/toast'
import { describeEdits, loudness, playEdits, playedLength, type Take, type TakeEdits } from '../../data/audio'
import { lineRef } from '../../data/types'
import { player, usePlayback } from '../../platform/audio'
import { useAudio, useSession } from '../../state/app'

type Mode = 'keep' | 'delete'
type Zoom = 1 | 2 | 4

const norm = (e: TakeEdits) => ({ trim: e.trim, cut: e.cut ?? null, gainDb: e.gainDb ?? 0, fadeIn: !!e.fadeIn, fadeOut: !!e.fadeOut })
const same = (a: TakeEdits, b: TakeEdits) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))
const r2 = (n: number) => Math.round(n * 100) / 100
const GRIP = 22

export default function StationPage() {
  const session = useSession()
  if (!session.project || !session.audio) return null
  return <Station />
}

function Station() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const c = useAudioColors()
  const session = useSession()
  const store = session.project!
  const audio = useAudio()
  const { takeId } = useLocalSearchParams<{ takeId: string }>()
  const take = audio.take(takeId)
  const playback = usePlayback()
  const [mode, setMode] = useState<Mode>('keep')
  const [start] = useState<TakeEdits>(() => (take ? { trim: take.trim, cut: take.cut, gainDb: take.gainDb ?? 0, fadeIn: !!take.fadeIn, fadeOut: !!take.fadeOut } : { trim: [0, 0] }))
  const [edits, setEditsRaw] = useState<TakeEdits>(start)
  const past = useRef<TakeEdits[]>([])
  const [sel, setSel] = useState<[number, number]>(() => (take ? [r2(take.trim[0] + (take.trim[1] - take.trim[0]) * 0.4), r2(take.trim[0] + (take.trim[1] - take.trim[0]) * 0.55)] : [0, 0]))
  const [head, setHead] = useState(take?.trim[0] ?? 0)
  const [zoom, setZoom] = useState<Zoom>(1)
  const [loop, setLoop] = useState(false)
  const [rate, setRate] = useState(1)
  const [width, setWidth] = useState(320)
  const [asking, setAsking] = useState(false)
  const overSheet = useRef<BottomSheetRef>(null)
  const [over, setOver] = useState<{ from: number; until?: number }>({ from: 0 })

  const dirty = !!take && !same(edits, start)
  const close = () => {
    if (dirty) setAsking(true)
    else {
      player.stop()
      router.back()
    }
  }
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close()
      return true
    })
    return () => sub.remove()
  })

  if (!take) {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-background px-8">
        <Stack.Screen options={{ headerShown: false }} />
        <Text className="text-center font-sans text-base leading-6 text-foreground">This take isn’t here any more.</Text>
        <Button onPress={() => router.back()}>Back</Button>
      </View>
    )
  }
  const line = store.line(take.lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const who = take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)
  const canEdit = audio.canRecord
  const dur = take.durationSec

  const setEdits = (next: TakeEdits) => {
    past.current.push(edits)
    setEditsRaw(next)
  }
  const undo = () => {
    const prev = past.current.pop()
    if (prev) setEditsRaw(prev)
  }

  // Zoom shows a window around the playhead
  const span = dur / zoom
  const w0 = Math.max(0, Math.min(dur - span, head - span / 2))
  const inner = Math.max(1, width - GRIP)
  const toX = (s: number) => GRIP / 2 + ((s - w0) / span) * inner
  const full = audio.waveform(take)
  const perLevel = full.length / Math.max(0.01, dur)
  const levels = zoom === 1 ? full : full.slice(Math.floor(w0 * perLevel), Math.ceil((w0 + span) * perLevel))

  const key = `station|${take.id}`
  const isPlaying = playback.key === key && playback.isPlaying
  const play = () => {
    if (isPlaying) return player.pause()
    const from = head >= edits.trim[0] && head < edits.trim[1] - 0.1 ? head : edits.trim[0]
    const go = () => void player.play({ key, source: audio.source(take) ?? '', from, to: edits.trim[1], rate, label: take.name, edits: playEdits({ ...edits, evenedDb: take.evenedDb }) }, loop ? go : undefined)
    go()
  }
  const pos = playback.key === key ? playback.position : head

  const pair: [number, number] = mode === 'keep' ? edits.trim : sel
  const setPair = (v: [number, number], record = true) => {
    const a = r2(Math.max(0, Math.min(v[0], dur)))
    const b = r2(Math.max(a + 0.1, Math.min(v[1], dur)))
    if (mode === 'keep') {
      const next = { ...edits, trim: [a, b] as [number, number], cut: edits.cut && edits.cut[0] >= a && edits.cut[1] <= b ? edits.cut : undefined }
      if (record) setEdits(next)
      else setEditsRaw(next)
    } else setSel([a, b])
  }
  const handleColor = mode === 'keep' ? c.takeInk : c.red

  const evenOut = () => {
    const others = (line ? store.chapterLines(line.chapterId) : []).map((l) => audio.playing(l.id)).filter((t): t is Take => !!t && t.id !== take.id)
    if (others.length === 0) return notify('There are no other takes in this chapter to match.')
    const target = others.reduce((s, t) => s + loudness(t), 0) / others.length
    const db = Math.max(-9, Math.min(9, Math.round(20 * Math.log10(target / Math.max(0.01, loudness(take))))))
    setEdits({ ...edits, gainDb: db })
    notify(db === 0 ? 'Already as loud as the other takes.' : `Evened out by ${db > 0 ? '+' : ''}${db} dB to match the other takes.`)
  }
  const save = (asNew: boolean) => {
    player.stop()
    const r = audio.saveEdits(take.id, edits, asNew)
    setAsking(false)
    router.back()
    if (r) notify(asNew ? `Saved as ${r.take.name}; it plays for the line now.` : `${take.name} saved as version ${r.take.version}. It needs approving again.`, { label: 'Undo', run: r.undo.run })
  }
  const approved = take.approvals.length > 0
  const mine = audio.approvedByMe(take)
  const cutShown = mode === 'delete' ? sel : edits.cut
  // the handles within the zoomed window
  const lo = w0
  const hi = w0 + span
  const clampV = (v: number) => Math.max(lo, Math.min(hi, v))

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Stack.Screen options={{ headerShown: false }} />
      <View className="flex-row items-center gap-2 px-4 pb-2 pt-1">
        <View className="min-w-0 flex-1">
          <Text className="font-sans text-lg font-semibold leading-7 text-foreground">Edit take</Text>
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {`${take.name} · ${line && chapter ? lineRef(chapter, line) : ''} · version ${take.version ?? 1} · ${who}`}
          </Text>
        </View>
        <CloseButton onPress={close} />
      </View>

      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-6">
        {canEdit ? (
          <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
            <Tabs.List className="w-full">
              <Tabs.Indicator />
              <Tabs.Trigger value="keep" className="flex-1">
                <Tabs.Label>Keep a part</Tabs.Label>
              </Tabs.Trigger>
              <Tabs.Trigger value="delete" className="flex-1">
                <Tabs.Label>Delete a part</Tabs.Label>
              </Tabs.Trigger>
            </Tabs.List>
          </Tabs>
        ) : null}

        {/* The wave: tap for the playhead; drag the handles */}
        <View className="rounded-2xl bg-surface px-2 pb-3 pt-3">
          <View style={{ height: 128 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            <Pressable
              accessibilityLabel="Move the playhead"
              onPress={(e) => {
                const s = r2(Math.max(0, Math.min(dur, w0 + ((e.nativeEvent.locationX - GRIP / 2) / inner) * span)))
                setHead(s)
                if (playback.key === key) player.seek(s)
              }}
              style={{ position: 'absolute', left: GRIP / 2, right: GRIP / 2, top: 0, height: 100, justifyContent: 'center' }}
            >
              <Wave levels={levels} height={96} color={c.takeInk} dim={mode === 'keep' ? [(edits.trim[0] - w0) / span, (edits.trim[1] - w0) / span] : undefined} />
            </Pressable>
            {cutShown ? (
              <View pointerEvents="none" style={{ position: 'absolute', top: 0, height: 100, left: toX(cutShown[0]), width: Math.max(2, toX(cutShown[1]) - toX(cutShown[0])), backgroundColor: c.red, opacity: 0.16 }} />
            ) : null}
            <View pointerEvents="none" style={{ position: 'absolute', left: toX(pos) - 1, top: 0, height: 100, width: 2, backgroundColor: c.head }} />
            {canEdit ? (
              <Slider
                value={[clampV(pair[0]), clampV(pair[1])]}
                minValue={lo}
                maxValue={hi}
                step={0.01}
                aria-label={mode === 'keep' ? 'Part to keep' : 'Part to delete'}
                onChange={(v) => Array.isArray(v) && setPair(v as [number, number], false)}
                onChangeEnd={(v) => {
                  // one Undo step per drag
                  if (mode === 'keep' && Array.isArray(v)) past.current.push(edits)
                }}
                style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 28 }}
              >
                <Slider.Track className="h-1.5 bg-surface-tertiary">
                  {({ state }) => (
                    <>
                      <Slider.Fill style={{ backgroundColor: handleColor }} />
                      {state.values.map((_, i) => (
                        <Slider.Thumb key={i} index={i} aria-label={i === 0 ? (mode === 'keep' ? 'Start' : 'From') : mode === 'keep' ? 'End' : 'To'} styles={{ thumbContainer: { width: GRIP, height: GRIP, backgroundColor: handleColor } }} />
                      ))}
                    </>
                  )}
                </Slider.Track>
              </Slider>
            ) : null}
          </View>
          <Text className="mt-1 px-2 font-sans text-sm leading-5 text-muted">
            {mode === 'keep'
              ? `Keeps ${edits.trim[0].toFixed(2)}–${edits.trim[1].toFixed(2)} s (${playedLength(edits).toFixed(1)} s)${edits.cut ? `, without ${edits.cut[0].toFixed(2)}–${edits.cut[1].toFixed(2)} s` : ''}`
              : `Deletes ${sel[0].toFixed(2)}–${sel[1].toFixed(2)} s (${(sel[1] - sel[0]).toFixed(1)} s)`}
          </Text>
        </View>

        {/* Zoom out · Zoom in · Play · Undo · Loop · Speed */}
        <View className="flex-row items-center justify-between">
          <Ctl icon={Minus} label="Zoom out" off={zoom === 1} onPress={() => setZoom(zoom === 4 ? 2 : 1)} />
          <Ctl icon={Plus} label="Zoom in" off={zoom === 4} onPress={() => setZoom(zoom === 1 ? 2 : 4)} />
          <Button size="lg" isIconOnly className="rounded-full bg-audio" accessibilityLabel={isPlaying ? 'Pause' : 'Play'} onPress={play}>
            <Icon icon={isPlaying ? Pause : Play} size={24} tone="audio-foreground" />
          </Button>
          <Ctl icon={Undo2} label="Undo" off={past.current.length === 0} onPress={undo} />
          <Ctl icon={Repeat} label="Loop" on={loop} onPress={() => setLoop(!loop)} />
          <Ctl text={`${rate}×`} label="Speed" onPress={() => setRate(rate === 1 ? 0.75 : rate === 0.75 ? 0.5 : 1)} />
        </View>

        {canEdit ? (
          <>
            <Group label={mode === 'keep' ? 'Start and end' : 'The part to delete'}>
              <EdgeRow label={mode === 'keep' ? 'Start' : 'From'} value={pair[0]} onStep={(d) => setPair([pair[0] + d, pair[1]])} onHead={() => setPair([pos, pair[1]])} />
              <EdgeRow label={mode === 'keep' ? 'End' : 'To'} value={pair[1]} onStep={(d) => setPair([pair[0], pair[1] + d])} onHead={() => setPair([pair[0], pos])} />
              <Row icon={RotateCcw} title="Clear: back to the whole take" onPress={() => setEdits({ ...edits, trim: [0, dur], cut: undefined })} />
            </Group>
            <Group label="Cut">
              <Row icon={Scissors} title="Cut in two at the playhead" sub="Both parts stay on this line, each approved on its own" disabledWhy="Cutting a take into pieces approved one by one isn’t on the phone yet. Delete a part works now." />
              <Row
                icon={Mic}
                tone="audio"
                title={mode === 'delete' ? 'Record over the chosen part' : 'Record over from the playhead'}
                sub={mode === 'delete' ? `${sel[0].toFixed(2)}–${sel[1].toFixed(2)} s` : `From ${Math.max(edits.trim[0], pos).toFixed(2)} s to the end`}
                next
                disabledWhy={dirty ? 'Save or undo your changes first: recording over makes a new version of the take.' : undefined}
                onPress={() => {
                  player.stop()
                  setOver(mode === 'delete' ? { from: sel[0], until: sel[1] } : { from: Math.max(edits.trim[0], pos) })
                  void overSheet.current?.present()
                }}
              />
            </Group>
            <Group label="Volume and fades">
              <Row
                title={`Volume ${(edits.gainDb ?? 0) > 0 ? '+' : ''}${edits.gainDb ?? 0} dB`}
                trailing={
                  <View className="flex-row gap-2">
                    <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Quieter" onPress={() => setEdits({ ...edits, gainDb: Math.max(-12, (edits.gainDb ?? 0) - 3) })}>
                      <Icon icon={Minus} size={18} tone="foreground" />
                    </Button>
                    <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Louder" onPress={() => setEdits({ ...edits, gainDb: Math.min(12, (edits.gainDb ?? 0) + 3) })}>
                      <Icon icon={Plus} size={18} tone="foreground" />
                    </Button>
                  </View>
                }
              />
              <SwitchRow title="Fade in" value={!!edits.fadeIn} onChange={(v) => setEdits({ ...edits, fadeIn: v })} />
              <SwitchRow title="Fade out" value={!!edits.fadeOut} onChange={(v) => setEdits({ ...edits, fadeOut: v })} />
              <Row icon={AudioLines} title="Even out the loudness" sub="To match the other takes" onPress={evenOut} />
            </Group>
            <Group>
              <Row
                icon={BookMarked}
                title="Keep in the Library"
                sub="Use it again anywhere"
                onPress={() => {
                  const r = audio.addToLibrary({ file: take.file, url: take.url, format: take.format, durationSec: take.durationSec, sizeBytes: take.sizeBytes, peaks: take.peaks }, take.name)
                  if (r) notify(`${take.name} kept in the Library.`, { label: 'Undo', run: r.undo.run })
                }}
              />
            </Group>
          </>
        ) : (
          <Group>
            <Row icon={Eye} title="Listen only" sub="Editing takes is for Contributors and up" />
          </Group>
        )}

        <Group label="Approval">
          <Row
            icon={approved ? CheckCheck : Circle}
            title={approved ? `Approved by ${take.approvals.map((a) => (a.by === audio.me ? 'you' : (store.person(a.by)?.name ?? a.by))).join(' and ')}` : 'Not approved yet'}
            sub={dirty ? 'Saving a change clears approvals' : undefined}
            right={audio.canApprove ? (mine ? 'Remove mine' : 'Approve') : undefined}
            onPress={
              audio.canApprove
                ? () => {
                    const why = mine ? undefined : audio.whyNotApprove(take)
                    if (why) notify(why)
                    else audio.setApproved(take.id, !mine)
                  }
                : undefined
            }
          />
        </Group>

        <Group label="History of this take">
          {(dirty ? [{ what: `Not saved yet: ${describeEdits(start, edits)}`, by: audio.me, at: Date.now() }, ...take.history] : take.history).map((h, i) => (
            <Row key={i} icon={History} title={h.what} sub={`${store.person(h.by)?.name ?? h.by}, ${new Date(h.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`} />
          ))}
        </Group>
      </ScrollView>

      <View className="flex-row gap-3 border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        {!canEdit ? (
          <Button size="lg" className="flex-1" variant="secondary" onPress={close}>
            Done
          </Button>
        ) : mode === 'delete' ? (
          <>
            <Button size="lg" className="flex-1" variant="secondary" onPress={() => setMode('keep')}>
              Cancel
            </Button>
            <Button
              size="lg"
              className="flex-1"
              variant="danger"
              onPress={() => {
                setEdits({ ...edits, cut: sel })
                setMode('keep')
                notify('The part is taken out; the two sides play one after the other. Save to keep it.')
              }}
            >
              <Icon icon={Trash2} size={18} tone="danger-foreground" />
              <Button.Label>Delete the part</Button.Label>
            </Button>
          </>
        ) : dirty ? (
          <>
            <Button size="lg" className="flex-1" variant="secondary" onPress={() => save(true)}>
              Save as new
            </Button>
            <Button size="lg" className="flex-1" onPress={() => save(false)}>
              Save
            </Button>
          </>
        ) : (
          <Button size="lg" className="flex-1" variant="secondary" onPress={close}>
            Done
          </Button>
        )}
      </View>

      <RecordOverSheet sheetRef={overSheet} take={take} fromSec={over.from} untilSec={over.until} onMade={(id) => router.replace({ pathname: '/station/[takeId]', params: { takeId: id } })} />

      <Dialog isOpen={asking} onOpenChange={setAsking}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content>
            <Dialog.Title>Save your changes?</Dialog.Title>
            <Dialog.Description>The take keeps its old version if you don’t.</Dialog.Description>
            <View className="mt-4 flex-row gap-3">
              <Button
                className="flex-1"
                variant="secondary"
                onPress={() => {
                  player.stop()
                  setAsking(false)
                  router.back()
                }}
              >
                Don’t save
              </Button>
              <Button className="flex-1" onPress={() => save(false)}>
                Save
              </Button>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
    </View>
  )
}

function Ctl({ icon, text, label, onPress, off, on }: { icon?: typeof Play; text?: string; label: string; onPress: () => void; off?: boolean; on?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={off} onPress={onPress} className={`h-14 w-14 items-center justify-center gap-0.5 rounded-xl ${on ? 'bg-audio/15' : 'bg-default'} ${off ? 'opacity-40' : ''}`}>
      {icon ? <Icon icon={icon} size={19} tone={on ? 'audio' : 'foreground'} /> : <Text className="font-sans text-sm font-semibold leading-5 text-foreground">{text ?? ''}</Text>}
      <Text className={`font-sans text-[10px] leading-3 ${on ? 'text-audio' : 'text-muted'}`} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  )
}

/** Start / End (or From / To): the time, ‹ › for 0.1 s, and To playhead. */
function EdgeRow({ label, value, onStep, onHead }: { label: string; value: number; onStep: (d: number) => void; onHead: () => void }) {
  return (
    <View className="min-h-16 flex-row items-center gap-2 px-4">
      <View className="flex-1">
        <Text className="font-sans text-base leading-6 text-foreground">{label}</Text>
        <Text className="font-sans text-sm font-semibold leading-5 text-accent">{`${value.toFixed(2)} s`}</Text>
      </View>
      <Button size="sm" variant="secondary" isIconOnly accessibilityLabel={`${label} 0.1 s earlier`} onPress={() => onStep(-0.1)}>
        <Icon icon={ChevronLeft} size={18} tone="foreground" />
      </Button>
      <Button size="sm" variant="secondary" isIconOnly accessibilityLabel={`${label} 0.1 s later`} onPress={() => onStep(0.1)}>
        <Icon icon={ChevronRight} size={18} tone="foreground" />
      </Button>
      <Button size="sm" variant="secondary" onPress={onHead}>
        To playhead
      </Button>
    </View>
  )
}
