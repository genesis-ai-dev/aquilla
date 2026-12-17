'use no memo'
// The recorder's sheets (the NitroUI app's screens/audio/sheets.tsx: m-record-takes, m-take-menu, m-record-settings,
// m-record-track), in the one bottom sheet: every take on a line (play, approve, ⋯), one take's menu as a nested step,
// Recording settings, and which track a new take goes on.

import type { BottomSheetRef } from 'heroui-native'
import { Button, Tabs, TextField, Input } from 'heroui-native'
import { AudioLines, BookMarked, Check, CheckCheck, CircleAlert, Headphones, Bell, ArrowRightToLine, Lock, Mic, Pause, Pencil, Play, Scissors, Sparkles, TextQuote, Timer, Trash2, TriangleAlert, Upload, UserCheck, WandSparkles } from 'lucide-react-native'
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { playEdits, playedLength, type Countdown, type Take } from '../../data/audio'
import { lineRef } from '../../data/types'
import { player, usePlayback } from '../../platform/audio'
import { useAudio, useProject, useSession } from '../../state/app'
import { Icon } from '../Icon'
import { Group, Hint, Row, SwitchRow } from '../rows'
import { Sheet, SheetText, useSteps } from '../Sheet'
import { notify } from '../toast'
import { useAudioColors } from './colors'
import { Wave } from './Wave'

export type TakeSheetsHandle = {
  takes(lineId: string): void
  take(takeId: string): void
  settings(locked: boolean): void
  track(lineId: string): void
}

type Step = 'takes' | 'take' | 'rename' | 'settings' | 'track'

export function shortDate(at: number) {
  return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/** Play / pause one take through the app's one player, with its trim and the Station's edits. */
export function usePlayTake(take: Take | undefined) {
  const audio = useAudio()
  const playback = usePlayback()
  const key = take ? `take|${take.id}` : ''
  const isPlaying = !!take && playback.key === key && playback.isPlaying
  const toggle = () => {
    if (!take) return
    const source = audio.source(take)
    if (isPlaying) player.pause()
    else if (source) void player.play({ key, source, from: take.trim[0], to: take.trim[1], label: take.name, edits: playEdits(take) })
    else notify('This take can’t play until the phone is back online.')
  }
  const progress = take && playback.key === key ? (playback.position - take.trim[0]) / Math.max(0.01, take.trim[1] - take.trim[0]) : -1
  return { isPlaying, toggle, progress }
}

export const TakeSheets = forwardRef<TakeSheetsHandle, { onNewTake?: () => void; onUpload?: () => void }>(function TakeSheets({ onNewTake, onUpload }, ref) {
  const sheet = useRef<BottomSheetRef>(null)
  const steps = useSteps<Step>('takes')
  const [lineId, setLineId] = useState('')
  const [takeId, setTakeId] = useState('')
  const [locked, setLocked] = useState(false)
  useImperativeHandle(ref, () => ({
    takes: (id) => {
      setLineId(id)
      steps.reset('takes')
      void sheet.current?.present()
    },
    take: (id) => {
      setTakeId(id)
      steps.reset('take')
      void sheet.current?.present()
    },
    settings: (l) => {
      setLocked(l)
      steps.reset('settings')
      void sheet.current?.present()
    },
    track: (id) => {
      setLineId(id)
      steps.reset('track')
      void sheet.current?.present()
    },
  }))
  const close = () => void sheet.current?.dismiss()
  const back = steps.isRoot ? undefined : steps.back
  switch (steps.step) {
    case 'takes':
      return <TakesStep sheetRef={sheet} lineId={lineId} onTake={(id) => { setTakeId(id); steps.go('take') }} onNewTake={() => { close(); onNewTake?.() }} onUpload={() => { close(); onUpload?.() }} />
    case 'take':
      return <TakeStep sheetRef={sheet} takeId={takeId} onBack={back} onRename={() => steps.go('rename')} close={close} />
    case 'rename':
      return <RenameStep sheetRef={sheet} takeId={takeId} onBack={steps.back} />
    case 'settings':
      return <SettingsStep sheetRef={sheet} locked={locked} />
    case 'track':
      return <TrackStep sheetRef={sheet} lineId={lineId} close={close} />
  }
})

type SheetRef = React.RefObject<BottomSheetRef | null>

function TakesStep({ sheetRef, lineId, onTake, onNewTake, onUpload }: { sheetRef: SheetRef; lineId: string; onTake: (id: string) => void; onNewTake: () => void; onUpload: () => void }) {
  const store = useProject()
  const audio = useAudio()
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const file = chapter ? store.file(chapter.fileId) : undefined
  const takes = line ? audio.takes(line.id) : []
  const plays = line ? audio.playing(line.id)?.id : undefined
  const tracks = audio.tracks.filter((t) => takes.some((x) => x.track === t.id))
  return (
    <Sheet
      sheetRef={sheetRef}
      detents={[0.7, 1]}
      title={line && chapter ? `Takes for ${lineRef(chapter, line)}` : 'Takes'}
      sub={takes.length ? `${takes.length} take${takes.length > 1 ? 's' : ''}; the one marked “plays” is heard` : 'No takes yet'}
      footer={
        audio.canRecord ? (
          <>
            <Button className="flex-[1.6] bg-audio" onPress={onNewTake}>
              <Icon icon={Mic} size={18} tone="audio-foreground" />
              <Button.Label>New take</Button.Label>
            </Button>
            <Button className="flex-1" variant="secondary" onPress={onUpload}>
              <Icon icon={Upload} size={18} tone="foreground" />
              <Button.Label>Upload</Button.Label>
            </Button>
          </>
        ) : undefined
      }
    >
      {tracks.map((t) => (
        <Group key={t.id} label={t.id === 'main' ? `Main track · ${file?.targetLanguage ?? ''} recordings` : t.name}>
          {takes.filter((x) => x.track === t.id).map((x) => <TakeCard key={x.id} take={x} plays={x.id === plays} onMenu={() => onTake(x.id)} />)}
        </Group>
      ))}
      {takes.length === 0 ? <Hint icon={Mic}>Record the line, or upload a recording, and it shows here.</Hint> : null}
    </Sheet>
  )
}

function TakeCard({ take, plays, onMenu }: { take: Take; plays: boolean; onMenu: () => void }) {
  const store = useProject()
  const audio = useAudio()
  const c = useAudioColors()
  const play = usePlayTake(take)
  const approved = audio.isApproved(take)
  const mine = audio.approvedByMe(take)
  const who = take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)
  const line = store.line(take.lineId)
  const textChanged = take.textWhenRecorded !== undefined && line && take.textWhenRecorded !== line.target
  const send = audio.sendState(take.id)
  return (
    <View className="gap-2 px-4 py-3">
      <View className="flex-row items-center gap-3">
        <Button isIconOnly variant="secondary" accessibilityLabel={play.isPlaying ? 'Pause' : 'Play'} onPress={play.toggle}>
          <Icon icon={play.isPlaying ? Pause : Play} size={18} tone="foreground" />
        </Button>
        <View className="min-w-0 flex-1" style={{ height: 40, justifyContent: 'center' }}>
          <Wave levels={audio.waveform(take)} height={32} progress={play.progress} color={take.by === 'ai' ? c.ai : c.takeInk} />
        </View>
      </View>
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <Text className="font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
            {take.name}
            {plays ? <Text className="text-success">{'  · plays'}</Text> : null}
          </Text>
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {`${who} · ${shortDate(take.at)} · ${playedLength(take).toFixed(1)} s${send === 'sent' ? '' : send === 'sending' ? ' · sending…' : send === 'refused' ? ' · not sent' : ' · saved on this phone'}`}
          </Text>
          <Text className={`font-sans text-sm font-medium leading-5 ${approved ? 'text-success' : 'text-warning'}`} numberOfLines={1}>
            {approved ? `Approved by ${take.approvals.map((a) => store.person(a.by)?.name ?? a.by).join(', ')}` : 'Not approved yet'}
          </Text>
        </View>
        {audio.canApprove ? (
          <Button
            size="sm"
            variant={mine ? 'primary' : 'outline'}
            onPress={() => {
              const why = mine ? undefined : audio.whyNotApprove(take)
              if (why) return notify(why)
              audio.setApproved(take.id, !mine)
              notify(mine ? 'Your approval is taken back.' : `${take.name} approved.`)
            }}
          >
            {mine ? 'Mine' : 'Approve'}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={onMenu}>
          More
        </Button>
      </View>
      {take.refused ? (
        <View className="flex-row items-center gap-2">
          <Icon icon={CircleAlert} size={16} tone="danger" />
          <Text className="flex-1 font-sans text-sm leading-5 text-danger">{`The server refused it: ${take.refused} It stays on this phone.`}</Text>
          <Button size="sm" variant="ghost" onPress={() => audio.sendAgain(take.id)}>
            Send again
          </Button>
        </View>
      ) : null}
      {textChanged ? (
        <View className="flex-row items-center gap-2">
          <Icon icon={TriangleAlert} size={16} tone="warning" />
          <Text className="font-sans text-sm leading-5 text-warning">Text changed since this was recorded</Text>
        </View>
      ) : null}
    </View>
  )
}

function TakeStep({ sheetRef, takeId, onBack, onRename, close }: { sheetRef: SheetRef; takeId: string; onBack?: () => void; onRename: () => void; close: () => void }) {
  const store = useProject()
  const audio = useAudio()
  const router = useRouter()
  const c = useAudioColors()
  const take = audio.take(takeId)
  const play = usePlayTake(take)
  if (!take) {
    return (
      <Sheet sheetRef={sheetRef} title="Take" onBack={onBack}>
        <SheetText>This take isn’t here any more.</SheetText>
      </Sheet>
    )
  }
  const who = take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)
  const plays = audio.playing(take.lineId)?.id === take.id
  const later = (what: string) => () => notify(`${what} runs on the server and comes with the AI and Voices work.`)
  const mine = audio.approvedByMe(take)
  return (
    <Sheet sheetRef={sheetRef} detents={[0.7, 1]} title={take.name} sub={`${who} · ${shortDate(take.at)} · ${playedLength(take).toFixed(1)} s`} onBack={onBack}>
      <View className="flex-row items-center gap-3 rounded-2xl bg-surface p-3">
        <Button isIconOnly variant="secondary" accessibilityLabel={play.isPlaying ? 'Pause' : 'Play'} onPress={play.toggle}>
          <Icon icon={play.isPlaying ? Pause : Play} size={18} tone="foreground" />
        </Button>
        <View className="flex-1">
          <Wave levels={audio.waveform(take)} height={40} progress={play.progress} color={take.by === 'ai' ? c.ai : c.takeInk} />
        </View>
      </View>
      <Group label="This take">
        {audio.canRecord ? (
          <Row
            icon={Check}
            title={plays ? 'This take plays' : 'Use this take'}
            sub={plays ? 'It is the one heard for the line' : 'Make it the one that plays'}
            onPress={
              plays
                ? undefined
                : () => {
                    const u = audio.choose(take.id)
                    close()
                    if (u) notify(`${take.name} plays for the line now.`, { label: 'Undo', run: u.run })
                  }
            }
          />
        ) : null}
        {audio.canApprove ? (
          <Row
            icon={CheckCheck}
            title={mine ? 'Take back my approval' : 'Approve'}
            onPress={() => {
              const why = mine ? undefined : audio.whyNotApprove(take)
              if (why) notify(why)
              else audio.setApproved(take.id, !mine)
              close()
            }}
          />
        ) : null}
        <Row
          icon={Scissors}
          title="Trim, cut and volume"
          sub={audio.canRecord ? 'Edit this take' : 'Listen only'}
          next
          onPress={() => {
            close()
            router.push({ pathname: '/station/[takeId]', params: { takeId: take.id } })
          }}
        />
        {audio.canRecord ? <Row icon={Pencil} title="Rename" next onPress={onRename} /> : null}
      </Group>
      <Group label="Does it say the text?">
        <Row icon={TextQuote} title="Not checked yet" sub="Each kept take is checked against the text once it reaches the server" />
      </Group>
      {audio.canRecord ? (
        <Group label="More">
          <Row icon={Sparkles} title="Make the AI voice again" onPress={later('Making the AI voice again')} />
          <Row icon={WandSparkles} title="Change into another voice" onPress={later('Changing the voice')} />
          <Row icon={AudioLines} title="Remove background noise" sub="Adds a cleaned copy; the original stays" onPress={later('Removing noise')} />
          <Row
            icon={BookMarked}
            title="Keep in the Library"
            sub="A copy anyone can place on a line later"
            onPress={() => {
              const r = audio.addToLibrary({ file: take.file, url: take.url, format: take.format, durationSec: take.durationSec, sizeBytes: take.sizeBytes, peaks: take.peaks }, take.name)
              if (r) {
                close()
                notify(`${take.name} kept in the Library.`, { label: 'Undo', run: r.undo.run })
              }
            }}
          />
          {take.by !== 'ai' ? <Row icon={UserCheck} title="Train a voice from this" onPress={later('Training a voice')} /> : null}
          <Row
            icon={Trash2}
            tone="danger"
            title="Delete take"
            onPress={() => {
              const u = audio.remove(take.id)
              close()
              if (u) notify(`${take.name} deleted.`, { label: 'Undo', run: u.run })
            }}
          />
        </Group>
      ) : null}
    </Sheet>
  )
}

function RenameStep({ sheetRef, takeId, onBack }: { sheetRef: SheetRef; takeId: string; onBack: () => void }) {
  const audio = useAudio()
  const take = audio.take(takeId)
  const [name, setName] = useState(take?.name ?? '')
  const save = () => {
    const n = name.trim()
    if (take && n) audio.rename(take.id, n)
    onBack()
  }
  return (
    <Sheet
      sheetRef={sheetRef}
      title="Rename take"
      onBack={onBack}
      footer={
        <Button className="flex-1" isDisabled={!name.trim()} onPress={save}>
          Save
        </Button>
      }
    >
      <TextField>
        <Input value={name} onChangeText={setName} autoFocus selectTextOnFocus returnKeyType="done" onSubmitEditing={save} />
      </TextField>
      <View className="flex-row flex-wrap gap-2">
        {['Slower', 'Clearer', 'Best so far'].map((n) => (
          <Button key={n} size="sm" variant="secondary" onPress={() => setName(n)}>
            {n}
          </Button>
        ))}
      </View>
    </Sheet>
  )
}

function SettingsStep({ sheetRef, locked }: { sheetRef: SheetRef; locked: boolean }) {
  const audio = useAudio()
  const session = useSession()
  const s = audio.settings
  const set = (p: Parameters<typeof audio.setSettings>[0]) => audio.setSettings(p)
  return (
    <Sheet sheetRef={sheetRef} title="Recording settings" sub={session.isSignedIn && session.server.kind === 'http' ? 'Yours, on every device' : 'Yours, on this phone'}>
      <View className="gap-2">
        <View className="flex-row items-center gap-2 px-1">
          <Icon icon={Timer} size={18} />
          <Text className="font-sans text-base leading-6 text-foreground">Countdown before it records</Text>
        </View>
        <Tabs value={s.countdown} onValueChange={(v) => set({ countdown: v as Countdown })}>
          <Tabs.List className="w-full">
            <Tabs.Indicator />
            {(['off', 'fast', 'normal', 'slow'] as const).map((k) => (
              <Tabs.Trigger key={k} value={k} className="flex-1">
                <Tabs.Label>{k === 'off' ? 'Off' : k[0]!.toUpperCase() + k.slice(1)}</Tabs.Label>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs>
      </View>
      <Group>
        <SwitchRow icon={Bell} title="Beep on each number" sub={s.countdown === 'off' ? 'Countdown is off' : 'A soft tick'} value={s.countBeep} onChange={(v) => set({ countBeep: v })} />
        <SwitchRow icon={ArrowRightToLine} title="Next line after Save" value={s.nextAfterKeep} onChange={(v) => set({ nextAfterKeep: v })} />
        <SwitchRow
          icon={Headphones}
          title="Full quality (WAV)"
          sub={s.wav ? '5.6 MB a minute, up to 15 min' : 'Off: 0.5 MB a minute, up to 30 min'}
          value={s.wav}
          disabledWhy={locked ? 'Save or retake the take first.' : undefined}
          onChange={(v) => set({ wav: v })}
        />
      </Group>
      <Group label="Project rules · a lead changes these">
        <Row icon={Lock} title="Approve your own recordings" right={audio.policy.allowSelf !== false ? 'Allowed' : 'No'} />
        <Row icon={Lock} title="Validate your own text" right={session.project?.project.policy?.allowSelfValidation !== false ? 'Allowed' : 'No'} />
      </Group>
    </Sheet>
  )
}

function TrackStep({ sheetRef, lineId, close }: { sheetRef: SheetRef; lineId: string; close: () => void }) {
  const audio = useAudio()
  const store = useProject()
  const line = store.line(lineId)
  const file = line ? store.file(store.chapter(line.chapterId).fileId) : undefined
  return (
    <Sheet sheetRef={sheetRef} title="Record onto" sub="Which track the new take goes on">
      <Group>
        {audio.tracks.map((t) => (
          <Row
            key={t.id}
            icon={AudioLines}
            title={t.id === 'main' ? `Main track (${file?.targetLanguage ?? ''})` : t.name}
            sub={t.id === 'main' ? 'The take that plays for the line' : 'An added track; it doesn’t replace the main take'}
            trailing={audio.recordTrack === t.id ? <Icon icon={Check} tone="accent" /> : undefined}
            onPress={() => {
              audio.setRecordTrack(t.id)
              close()
            }}
          />
        ))}
      </Group>
      <Hint>A project lead adds tracks in the Media view.</Hint>
    </Sheet>
  )
}
