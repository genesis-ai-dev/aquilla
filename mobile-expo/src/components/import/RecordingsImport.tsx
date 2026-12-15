'use no memo'
// The React Compiler would cache what this reads from the project and audio stores, whose objects never change
// identity; it re-renders on every store change instead (useProject / useAudio subscribe).

// Area 9, recordings into a file (m-io-rec-match, m-io-rec-done), as the NitroUI app's screens/io/RecordingsImport:
// What → Pick → Check → Done, in plum. The phone's own picker (the audio module's pickAudioFiles) copies the chosen
// audio files into the takes folder; each finds its line by its name (data/importAudio.ts) and says how, with Change
// before anything is added; two on one line ask which one plays. Each becomes a new take on its line through the audio
// store, unapproved ("To approve"), and is sent like a recorded take (the outbox uploads it when online). One Undo
// takes them all back. Copies nothing ends up using (left out, or picked again) are deleted.

import { LegendList } from '@legendapp/list/react-native'
import { useRouter } from 'expo-router'
import { Button, Card, Spinner, Tabs } from 'heroui-native'
import { CircleAlert, FolderOpen, Pause, Play, Undo2 } from 'lucide-react-native'
import { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { sizeWords, type AudioUndo } from '../../data/audio'
import { clashes, howWords, matchRecordings, type RecLine, type RecMatch } from '../../data/importAudio'
import { audio as nativeAudio, deleteFile, filePeaks, player, usePlayback } from '../../platform/audio'
import { useApp, useAudio, useProject, useSession } from '../../state/app'
import { openFile } from '../../state/open'
import { Wave } from '../audio/Wave'
import { CloseButton } from '../CloseButton'
import { Icon } from '../Icon'
import { Group, GroupLabel, Hint, Row } from '../rows'
import { RadioCard, useChoice } from '../settings/parts'
import { notify } from '../toast'
import { keepOrder, playsAfter, plural } from './logic'
import { DoneMessage, Footer, ImportHeader, StepBar, StepTitle, useHardwareBack } from './StepBar'
import { fileTitle } from '../../data/types'

const STEPS = ['What', 'Pick', 'Check', 'Done'] as const

type Picked = { name: string; path: string; durationSec: number; sizeBytes: number; peaks: number[] }

const noExt = (name: string) => name.replace(/\.[a-z0-9]{2,5}$/i, '')

export function RecordingsImport({ projectId, fileId: startFile, onBack }: { projectId: string; fileId?: string; onBack: () => void }) {
  const session = useSession()
  const store = useProject()
  const audio = useAudio()
  const playback = usePlayback()
  const { ui } = useApp()
  const router = useRouter()
  const choice = useChoice()
  const files = Object.values(store.project.files)
  const [into, setInto] = useState<string | undefined>(startFile ?? (files.length === 1 ? files[0]!.id : undefined))
  const [step, setStep] = useState(1)
  const [picked, setPicked] = useState<Picked[]>([])
  const [matches, setMatches] = useState<RecMatch[]>([])
  const [plays, setPlays] = useState<Record<string, number>>({})
  const [reading, setReading] = useState(false)
  const [done, setDone] = useState<{ added: { lineId: string; takeId: string; index: number }[]; left: string[]; undo: AudioUndo[] } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? store.project.name
  const target = into ? store.project.files[into] : undefined

  const lines: RecLine[] = target
    ? target.chapterIds.flatMap((c) => {
        const ch = store.chapter(c)
        return store
          .chapterLines(c)
          .filter((l) => l.kind === 'verse')
          .map((l) => ({ id: l.id, chapter: ch.number, verse: Number(l.verse) || 0, label: `${fileTitle(target)} ${ch.number}:${l.verse}` }))
      })
    : []
  const labelOf = (lineId?: string) => lines.find((l) => l.id === lineId)?.label ?? ''

  const leave = () => {
    player.stop()
    // Picked but never added: their copies go
    if (!done) for (const f of picked) deleteFile(f.path)
    onBack()
  }
  const back = () => {
    if (step === 1 || step === 3) return leave()
    player.stop()
    setStep(step - 1)
  }
  useHardwareBack(step === 2, back)

  const pick = async () => {
    if (!target) return notify('Choose the file they go into first.')
    const a = nativeAudio()
    if (!a) return notify('This phone can’t open audio files in the app yet.')
    // A file that isn't on the phone yet is read first, so the recordings can find their lines
    if (store.fileState(target.id).kind !== 'ready') {
      notify('Getting this file’s lines…')
      const loaded = await store.loadFile(target.id)
      if (!loaded.ok) return notify(loaded.reason)
    }
    let got: { name: string; path: string }[]
    try {
      got = await a.pickAudioFiles()
    } catch {
      return notify('Those files couldn’t be opened.')
    }
    if (!got.length) return
    setReading(true)
    const out: Picked[] = []
    const unreadable: string[] = []
    for (const f of got) {
      try {
        const durationSec = await a.duration(f.path)
        out.push({ name: f.name, path: f.path, durationSec, sizeBytes: a.fileSize(f.path), peaks: (await filePeaks(f.path, 96)) ?? [] })
      } catch {
        unreadable.push(f.name)
        deleteFile(f.path)
      }
    }
    setReading(false)
    if (unreadable.length) notify(`${unreadable.length === 1 ? unreadable[0] : `${unreadable.length} files`} couldn’t be read as audio.`)
    if (!out.length) return
    // Picking again replaces the earlier picks: their copies go
    player.stop()
    for (const f of picked) deleteFile(f.path)
    const m = matchRecordings(
      out.map((f) => f.name),
      lines,
    )
    setPicked(out)
    setMatches(m)
    setPlays(playsAfter(m, {}))
    setStep(2)
  }

  const change = (i: number) =>
    choice.open(
      { title: 'Which line?', sub: picked[i]!.name, value: matches[i]!.lineId ?? 'none', options: [{ key: 'none', label: 'Leave it out' }, ...lines.map((l) => ({ key: l.id, label: l.label }))] },
      (k) => {
        const next = matches.map((m, j) => (j === i ? { ...m, lineId: k === 'none' ? undefined : k, how: (k === 'none' ? 'none' : 'chosen') as RecMatch['how'] } : m))
        setMatches(next)
        setPlays((now) => playsAfter(next, now))
      },
    )

  const toggle = (key: string, source: string, from: number, to: number, label: string) => {
    if (playback.key === key && playback.isPlaying) player.pause()
    else void player.play({ key, source, from, to, label })
  }

  const placed = matches.filter((m) => m.lineId)
  const clashList = clashes(matches)
  const totalBytes = picked.reduce((n, f) => n + f.sizeBytes, 0)

  const add = () => {
    player.stop()
    const undo: AudioUndo[] = []
    const added: { lineId: string; takeId: string; index: number }[] = []
    for (const i of keepOrder(matches, plays)) {
      const m = matches[i]!
      const f = picked[i]!
      const r = audio.keep(m.lineId!, { file: f.path, format: /\.wav$/i.test(f.path) ? 'wav' : 'm4a', durationSec: f.durationSec, sizeBytes: f.sizeBytes, peaks: f.peaks }, { unapproved: true, text: store.line(m.lineId!)?.target })
      undo.push(r.undo)
      added.push({ lineId: m.lineId!, takeId: r.take.id, index: i })
    }
    // Recordings left out aren't kept anywhere, so their copies go
    matches.forEach((m, i) => {
      if (!m.lineId) deleteFile(picked[i]!.path)
    })
    setDone({ added: added.sort((a, b) => a.index - b.index), left: matches.filter((m) => !m.lineId).map((m) => m.name), undo })
    setStep(3)
  }

  const undoAll = () => {
    if (!done) return
    player.stop()
    for (const u of [...done.undo].reverse()) u.run()
    notify('Taken back.')
    onBack()
  }
  const openIt = () => {
    if (!done || !target) return
    player.stop()
    router.back()
    const first = done.added[0]
    const line = first ? store.line(first.lineId) : undefined
    void openFile(session, ui, router, store, target.id, line?.chapterId ?? target.chapterIds[0])
  }

  const header = (
    <>
      <ImportHeader
        title="Add recordings"
        sub={target ? `${fileTitle(target)} · ${name}` : name}
        onBack={step === 3 ? undefined : back}
        right={
          step === 3 ? (
            <CloseButton
              onPress={() => {
                player.stop()
                router.back()
              }}
            />
          ) : undefined
        }
      />
      <StepBar steps={STEPS} at={step} audio />
    </>
  )

  // ---- Check: where each one goes, with Change; a list, so a whole chapter's files scroll smoothly
  if (step === 2 && target) {
    const top = (
      <View className="gap-3 px-4 pb-2 pt-1">
        <Card>
          <Text className="font-sans text-base leading-6 text-foreground">{`${plural(picked.length, 'recording')} · ${sizeWords(totalBytes)} · into ${fileTitle(target)}`}</Text>
        </Card>
        {clashList.map((c) => (
          <Card key={c.lineId} className="gap-2.5">
            <Text className="font-sans text-base font-semibold leading-6 text-foreground">{`${labelOf(c.lineId)} has ${c.items.length} recordings. Which one plays?`}</Text>
            <Tabs value={String(plays[c.lineId] ?? c.plays)} onValueChange={(k) => setPlays((now) => ({ ...now, [c.lineId]: Number(k) }))}>
              <Tabs.List className="w-full">
                <Tabs.Indicator />
                {c.items.map((i) => (
                  <Tabs.Trigger key={i} value={String(i)} className="flex-1">
                    <Tabs.Label numberOfLines={1}>{noExt(picked[i]!.name)}</Tabs.Label>
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
            </Tabs>
            <Text className="font-sans text-sm leading-5 text-muted">Both are added; the other stays as a take.</Text>
          </Card>
        ))}
        <View className="flex-row items-center">
          <View className="flex-1">
            <GroupLabel>Where each one goes</GroupLabel>
          </View>
          <Button variant="ghost" size="sm" isDisabled={reading} onPress={() => void pick()}>
            {reading ? 'Reading…' : 'Pick again'}
          </Button>
        </View>
      </View>
    )
    return (
      <View className="flex-1 bg-background">
        {header}
        <LegendList
          data={matches.map((m, i) => ({ m, i }))}
          keyExtractor={(x) => picked[x.i]!.path}
          estimatedItemSize={88}
          extraData={[matches, plays, playback.key, playback.isPlaying]}
          ListHeaderComponent={top}
          contentContainerStyle={{ paddingBottom: 16 }}
          renderItem={({ item: { m, i } }) => {
            const f = picked[i]!
            const key = `import|${f.path}`
            const clash = m.lineId ? clashList.find((c) => c.lineId === m.lineId) : undefined
            const note = m.lineId && clash ? ((plays[m.lineId] ?? clash.plays) === i ? 'Plays for this line' : 'Added as another take') : howWords(m)
            const on = playback.key === key && playback.isPlaying
            return (
              <View className="mx-4 mb-2 flex-row items-center gap-3 rounded-2xl bg-surface py-3 pl-3 pr-1">
                <Button isIconOnly variant="secondary" accessibilityLabel={on ? 'Pause' : 'Play'} onPress={() => toggle(key, f.path, 0, 0, f.name)}>
                  <Icon icon={on ? Pause : Play} size={18} tone="foreground" />
                </Button>
                <View className="min-w-0 flex-1">
                  <Text className="font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
                    {f.name}
                  </Text>
                  <Text className={`font-sans text-sm font-semibold leading-5 ${m.lineId ? 'text-progress-audio-validated' : 'text-warning'}`}>{m.lineId ? `→ ${labelOf(m.lineId)}` : 'No line'}</Text>
                  <Text className="font-sans text-sm leading-5 text-muted">{note}</Text>
                </View>
                <Button variant="ghost" size="sm" onPress={() => change(i)}>
                  Change
                </Button>
              </View>
            )
          }}
        />
        <Footer>
          <Button size="lg" className="flex-1" isDisabled={!placed.length} onPress={add}>
            {placed.length ? `Add ${plural(placed.length, 'recording')}` : 'Choose a line for each'}
          </Button>
        </Footer>
        {choice.sheet}
      </View>
    )
  }

  return (
    <View className="flex-1 bg-background">
      {header}
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-8 pt-1">
        {step === 1 ? (
          <>
            {files.length > 1 ? (
              <>
                <StepTitle>Into which file?</StepTitle>
                <RadioCard value={into ?? ''} options={files.map((f) => ({ key: f.id, label: fileTitle(f), sub: plural(f.chapterIds.length, 'chapter') }))} onChange={setInto} />
              </>
            ) : null}
            <StepTitle>Which recordings?</StepTitle>
            <Group>
              <Row
                icon={FolderOpen}
                title={reading ? 'Reading the files…' : 'Choose audio files on this phone'}
                sub="MP3, M4A, WAV and the rest; pick several at once"
                next
                disabledWhy={!target ? 'Choose the file they go into first.' : reading ? 'Reading the files you picked.' : undefined}
                onPress={() => void pick()}
              />
            </Group>
            {reading ? <Spinner size="sm" /> : null}
            <Hint>Each finds its line by its name: chapter and verse (“Ruth 1-9”), or a number. You can change any before they are added.</Hint>
          </>
        ) : null}

        {step === 3 && done ? (
          <>
            <DoneMessage audio title={`${plural(done.added.length, 'recording')} added`}>
              Each one is a new take that plays for its line and needs approving. They send when online.
            </DoneMessage>
            <View className="mt-2 overflow-hidden rounded-2xl bg-surface">
              {done.added.map((a, i) => {
                const take = audio.take(a.takeId)
                const key = `import-done|${a.takeId}`
                const playsHere = audio.playing(a.lineId)?.id === a.takeId
                const several = done.added.filter((x) => x.lineId === a.lineId).length > 1
                const on = playback.key === key && playback.isPlaying
                return (
                  <View key={a.takeId} className={`flex-row items-center gap-3 px-3 py-2.5 ${i ? 'border-t border-separator' : ''}`}>
                    <Button isIconOnly variant="secondary" accessibilityLabel={on ? 'Pause' : 'Play'} onPress={() => take && toggle(key, audio.source(take) ?? '', take.trim[0], take.trim[1], take.name)}>
                      <Icon icon={on ? Pause : Play} size={18} tone="foreground" />
                    </Button>
                    <View className="w-32">
                      <Text className="font-sans text-base leading-6 text-foreground" numberOfLines={1}>
                        {labelOf(a.lineId)}
                      </Text>
                      <Text className="font-sans text-sm font-semibold leading-5 text-progress-audio-validated" numberOfLines={1}>
                        {several ? `${take?.name ?? 'Take'}${playsHere ? ', plays' : ''}` : 'To approve'}
                      </Text>
                    </View>
                    <View className="flex-1">
                      <Wave levels={take ? audio.waveform(take) : []} height={36} />
                    </View>
                  </View>
                )
              })}
            </View>
            {done.left.length ? (
              <Group label="Left out">
                {done.left.map((n) => (
                  <Row key={n} icon={CircleAlert} title={`${n}: no line chosen, left out`} />
                ))}
              </Group>
            ) : null}
          </>
        ) : null}
      </ScrollView>
      {step === 3 && done ? (
        <Footer>
          <Button size="lg" variant="secondary" className="flex-[0.8]" onPress={undoAll}>
            <Icon icon={Undo2} size={18} tone="foreground" />
            <Button.Label>Undo</Button.Label>
          </Button>
          <Button size="lg" className="flex-[1.2]" onPress={openIt}>
            Open it
          </Button>
        </Footer>
      ) : null}
      {choice.sheet}
    </View>
  )
}
