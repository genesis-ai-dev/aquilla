'use no memo'
// The React Compiler would cache what this reads from the project and audio stores, whose objects never change
// identity; it re-renders on every store change instead (useProject and useAudio subscribe).

// The Library's sheets (the NitroUI app's screens/library/librarySheets.tsx, area 7), as nested steps in the one
// bottom sheet: a recording's menu (Play, Place on a line, Rename, Where it is used, Delete from the Library), Rename,
// Place on a line (find a verse or words, or pick a chapter; each line says what plays now), the question on a line
// that already plays an approved take, a voice, Add to the Library, and Record into the Library.
// Making speech and making voices run on the server's voice service, which phones don't have yet: those rows keep
// their places and say so when tapped, so nothing is hidden.
// q218: a placed recording becomes a take on the line and is approved there, never in the Library.

import { useRouter } from 'expo-router'
import { Button, Input, Label, ListGroup, TextField, type BottomSheetRef } from 'heroui-native'
import { BookOpen, Check, ChevronDown, ChevronUp, FileText, Gauge, Languages, MapPin, Mic, Pause, Pencil, Play, Plus, RotateCcw, Sparkles, Square, Trash2, Upload, AudioLines, Wand2 } from 'lucide-react-native'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react'
import { Text, View } from 'react-native'
import { clock, lengthLimitSec, sizeWords } from '../../data/audio'
import { fileTitle, type Line } from '../../data/types'
import { audio as nativeAudio, filePeaks, player, usePlayback } from '../../platform/audio'
import { useAudio, useProject, useUi } from '../../state/app'
import { LiveWave } from '../audio/Wave'
import { shortDate } from '../audio/TakeSheets'
import { useRecorder, type RecProblem } from '../audio/useRecorder'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { SearchBox } from '../settings/parts'
import { Sheet, SheetText, StepSheets, useSteps } from '../Sheet'
import { notify } from '../toast'
import { findLines, foundLabel, libKey, librarySource, newRecordingName, ONLY_CONTRIBUTORS, playsNowWords, refOf, SERVER_VOICES, usedWords } from './libraryWords'

export type LibrarySheetsHandle = {
  /** A recording's menu. */
  clip(id: string): void
  /** Place on a line, straight away. */
  place(id: string): void
  /** Puts a recording on a line, or asks first when the line already plays an approved take. */
  placeOrAsk(id: string, lineId: string): void
  voice(id: string): void
  add(): void
}

type Step = 'clip' | 'rename' | 'place' | 'ask' | 'voice' | 'add' | 'record'
type SheetRef = RefObject<BottomSheetRef | null>

/** Plays or stops a Library recording (or a voice's sample) through the app's one player. */
export function playLibrary(r: { id: string; file?: string; url?: string; durationSec: number; name: string }, playing: boolean) {
  if (playing) {
    player.stop()
    return
  }
  const source = librarySource(r)
  if (source) void player.play({ key: libKey(r.id), source, from: 0, to: r.durationSec, label: r.name })
  else notify('This recording isn’t on this phone, and it can’t be streamed from the Library yet.')
}

/** "Psalms 1:1 and 2 more" for a Library recording, or undefined when it is on no line. */
export function useUsedWords() {
  const audio = useAudio()
  const store = useProject()
  return (id: string) =>
    usedWords(
      audio.usesOf(id).map((t) => {
        const l = store.line(t.lineId)
        return refOf(l ? store.project.chapters[l.chapterId] : undefined, l)
      }),
    )
}

export const LibrarySheets = forwardRef<LibrarySheetsHandle, { startChapterId?: string }>(function LibrarySheets({ startChapterId }, ref) {
  const sheet = useRef<BottomSheetRef>(null)
  const router = useRouter()
  const audio = useAudio()
  const store = useProject()
  const steps = useSteps<Step>('clip')
  const [recId, setRecId] = useState('')
  const [voiceId, setVoiceId] = useState('')
  const [lineId, setLineId] = useState('')
  const open = (step: Step) => {
    steps.reset(step)
    void sheet.current?.present()
  }
  const close = () => void sheet.current?.dismiss()

  /** "On Psalms 1:3. Approve it there to count. · Go to line" (the take's own menu there can delete it again). */
  const placedToast = (onLine: string, added: boolean) => {
    const l = store.line(onLine)
    const ref = refOf(l ? store.project.chapters[l.chapterId] : undefined, l, 'the line')
    notify(added ? `Added to ${ref} as another take.` : `On ${ref}. Approve it there to count.`, { label: 'Go to line', run: () => router.push({ pathname: '/listen', params: { lineId: onLine } }) })
  }
  /** Places it, or asks first when the line plays an approved take. `inSheet`: the ask is the next step, not a new sheet. */
  const placeOrAsk = (id: string, onLine: string, inSheet: boolean) => {
    if (!audio.canRecord) return notify(ONLY_CONTRIBUTORS)
    const t = audio.playing(onLine)
    if (t && audio.isApproved(t)) {
      setRecId(id)
      setLineId(onLine)
      if (inSheet) steps.go('ask')
      else open('ask')
      return
    }
    const r = audio.placeFromLibrary(id, onLine, true)
    close()
    if (r) placedToast(onLine, false)
  }

  useImperativeHandle(ref, () => ({
    clip: (id) => {
      setRecId(id)
      open('clip')
    },
    place: (id) => {
      setRecId(id)
      open('place')
    },
    placeOrAsk: (id, onLine) => placeOrAsk(id, onLine, false),
    voice: (id) => {
      setVoiceId(id)
      open('voice')
    },
    add: () => open('add'),
  }))

  const back = steps.isRoot ? undefined : steps.back
  const render = (step: Step, ref: SheetRef) => {
  switch (step) {
    case 'clip':
      return <ClipStep sheetRef={ref} id={recId} onBack={back} onPlace={() => steps.go('place')} onRename={() => steps.go('rename')} close={close} />
    case 'rename':
      return <RenameStep key={recId} sheetRef={ref} id={recId} onBack={back} done={steps.isRoot ? close : steps.back} />
    case 'place':
      return <PlaceStep key={recId} sheetRef={ref} id={recId} onBack={back} startChapterId={startChapterId} onLine={(l) => placeOrAsk(recId, l, true)} />
    case 'ask':
      return (
        <AskStep
          sheetRef={ref}
          id={recId}
          lineId={lineId}
          onBack={back}
          onPlace={(plays) => {
            const r = audio.placeFromLibrary(recId, lineId, plays)
            close()
            if (r) placedToast(lineId, !plays)
          }}
        />
      )
    case 'voice':
      return <VoiceStep sheetRef={ref} id={voiceId} close={close} />
    case 'add':
      return <AddStep sheetRef={ref} onRecord={() => steps.go('record')} close={close} />
    case 'record':
      return <RecordStep sheetRef={ref} onBack={back} close={close} />
  }
  }
  return <StepSheets steps={steps} sheetRef={sheet} render={render} />
})

/** A recording's menu: Play, Place on a line, Rename, where it is used, Delete from the Library. */
function ClipStep({ sheetRef, id, onBack, onPlace, onRename, close }: { sheetRef: SheetRef; id: string; onBack?: () => void; onPlace: () => void; onRename: () => void; close: () => void }) {
  const audio = useAudio()
  const store = useProject()
  const router = useRouter()
  const playback = usePlayback()
  const r = audio.libraryRecording(id)
  if (!r) {
    return (
      <Sheet sheetRef={sheetRef} title="Recording" onBack={onBack}>
        <SheetText>This recording isn’t in the Library any more.</SheetText>
      </Sheet>
    )
  }
  const playing = playback.key === libKey(r.id) && playback.isPlaying
  const uses = audio.usesOf(r.id)
  return (
    <Sheet sheetRef={sheetRef} detents={[0.7, 1]} title={r.name} sub={`${store.person(r.by)?.name ?? r.by}, ${shortDate(r.at)}`} onBack={onBack}>
      <Group>
        <Row icon={playing ? Pause : Play} title={playing ? 'Pause' : 'Play'} right={`${r.durationSec.toFixed(1)} s`} onPress={() => playLibrary(r, playing)} />
        <Row icon={MapPin} title="Place on a line" sub="A person approves it there" next disabledWhy={audio.canRecord ? undefined : ONLY_CONTRIBUTORS} onPress={onPlace} />
        {audio.canRecord ? <Row icon={Pencil} title="Rename" next onPress={onRename} /> : null}
      </Group>
      <Group label="Where it is used">
        {uses.length === 0 ? (
          <Row title="Not on a line yet." />
        ) : (
          uses.map((t) => {
            const l = store.line(t.lineId)
            return (
              <Row
                key={t.id}
                icon={AudioLines}
                title={refOf(l ? store.project.chapters[l.chapterId] : undefined, l, 'A line')}
                sub={`${audio.playing(t.lineId)?.id === t.id ? 'Plays there' : 'Another take there'}${audio.isApproved(t) ? ', approved' : ', needs approving'}`}
                next
                onPress={() => {
                  close()
                  router.push({ pathname: '/listen', params: { lineId: t.lineId } })
                }}
              />
            )
          })
        )}
      </Group>
      {audio.canRecord ? (
        <Group>
          <Row
            tone="danger"
            icon={Trash2}
            title="Delete from the Library"
            sub={uses.length ? 'Lines keep their takes' : undefined}
            onPress={() => {
              if (playing) player.stop()
              const undo = audio.deleteFromLibrary(r.id)
              close()
              if (undo) notify(`${r.name} deleted from the Library.`, { label: 'Undo', run: undo.run })
            }}
          />
        </Group>
      ) : null}
    </Sheet>
  )
}

function RenameStep({ sheetRef, id, onBack, done }: { sheetRef: SheetRef; id: string; onBack?: () => void; done: () => void }) {
  const audio = useAudio()
  const r = audio.libraryRecording(id)
  const [name, setName] = useState(r?.name ?? '')
  if (!r) {
    return (
      <Sheet sheetRef={sheetRef} title="Rename" onBack={onBack}>
        <SheetText>This recording isn’t in the Library any more.</SheetText>
      </Sheet>
    )
  }
  const unchanged = !name.trim() || name.trim() === r.name
  const save = () => {
    if (unchanged) return
    audio.renameLibrary(r.id, name)
    done()
  }
  return (
    <Sheet
      sheetRef={sheetRef}
      title="Rename"
      sub={r.name}
      onBack={onBack}
      footer={
        <Button className="flex-1" isDisabled={unchanged} onPress={save}>
          Save
        </Button>
      }
    >
      <TextField>
        <Label>Name</Label>
        <Input value={name} onChangeText={setName} placeholder="A name" autoFocus selectTextOnFocus returnKeyType="done" onSubmitEditing={save} />
      </TextField>
      <Hint>The name shows in the Library and on takes placed from now on.</Hint>
    </Sheet>
  )
}

/** Place on a line: find a verse or words in the file, or pick a chapter; each line says what plays there now. */
function PlaceStep({ sheetRef, id, onBack, startChapterId, onLine }: { sheetRef: SheetRef; id: string; onBack?: () => void; startChapterId?: string; onLine: (lineId: string) => void }) {
  const audio = useAudio()
  const store = useProject()
  const [ui] = useUi()
  const r = audio.libraryRecording(id)
  const chapters = store.project.chapters
  const files = Object.values(store.project.files)
  const firstChapter = (startChapterId && chapters[startChapterId] ? startChapterId : undefined) ?? (chapters[ui.chapterId] ? ui.chapterId : undefined) ?? files[0]?.chapterIds[0] ?? ''
  const [chapterId, setChapterId] = useState(firstChapter)
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const chapter = chapters[chapterId]
  const file = chapter ? store.project.files[chapter.fileId] : undefined
  const waiting = !!file && store.fileState(file.id).kind === 'waiting'
  // A file whose lines haven't come down yet: ask for them; the list fills in when they land
  useEffect(() => {
    if (file && waiting) void store.loadFile(file.id)
  }, [file, waiting, store])
  if (!r || !chapter || !file) {
    return (
      <Sheet sheetRef={sheetRef} title="Place on a line" onBack={onBack}>
        <SheetText>{!r ? 'This recording isn’t in the Library any more.' : 'This project has no lines on this phone yet.'}</SheetText>
      </Sheet>
    )
  }
  const q = query.trim()
  const lines: Line[] = findLines(
    file.chapterIds.flatMap((cid) => (chapters[cid] ? [{ chapter: chapters[cid], lines: store.chapterLines(cid) }] : [])),
    chapterId,
    q,
  )
  const choose = (cid: string) => {
    setChapterId(cid)
    setPicking(false)
  }
  return (
    <Sheet sheetRef={sheetRef} detents={[0.85, 1]} title="Place on a line" sub={r.name} onBack={onBack}>
      <SearchBox value={query} onChange={setQuery} placeholder="Find a verse or words" />
      {q ? null : (
        <Button variant="ghost" size="sm" className="self-start" onPress={() => setPicking((x) => !x)}>
          <Button.Label>{files.length > 1 ? chapter.title : `${fileTitle(file)} · ${file.targetLanguage}`}</Button.Label>
          <Icon icon={picking ? ChevronUp : ChevronDown} size={17} tone="accent" />
        </Button>
      )}
      {picking && !q ? (
        files.map((f) => (
          <Group key={f.id} label={files.length > 1 ? fileTitle(f) : undefined}>
            {f.chapterIds.map((cid) => (
              <Row key={cid} title={chapters[cid]?.title ?? cid} trailing={cid === chapterId ? <Icon icon={Check} tone="accent" /> : undefined} onPress={() => choose(cid)} />
            ))}
          </Group>
        ))
      ) : (
        <>
          <Group label={foundLabel(lines.length, q, chapter.title)}>
            {lines.map((l) => {
              const t = audio.playing(l.id)
              const ok = !!t && audio.isApproved(t)
              const now = playsNowWords(t, ok, (p) => store.person(p)?.name ?? p)
              return (
                <ListGroup.Item key={l.id} onPress={() => onLine(l.id)}>
                  <ListGroup.ItemPrefix>
                    <Icon icon={AudioLines} />
                  </ListGroup.ItemPrefix>
                  <ListGroup.ItemContent>
                    <ListGroup.ItemTitle>{refOf(chapters[l.chapterId], l, '')}</ListGroup.ItemTitle>
                    <ListGroup.ItemDescription numberOfLines={2}>{l.target || l.source}</ListGroup.ItemDescription>
                    <Text className={`font-sans text-sm leading-5 ${t ? 'text-accent' : 'text-muted'}`} numberOfLines={1}>
                      {now}
                    </Text>
                  </ListGroup.ItemContent>
                </ListGroup.Item>
              )
            })}
          </Group>
          {lines.length === 0 ? <Hint>{store.fileState(file.id).kind === 'ready' ? 'No line matches. Try a verse like 1:3, or a word.' : 'Getting this file’s lines…'}</Hint> : null}
        </>
      )}
    </Sheet>
  )
}

/** A line that already plays an approved take: add beside it first, or make it the one that plays. */
function AskStep({ sheetRef, id, lineId, onBack, onPlace }: { sheetRef: SheetRef; id: string; lineId: string; onBack?: () => void; onPlace: (plays: boolean) => void }) {
  const audio = useAudio()
  const store = useProject()
  const l = store.line(lineId)
  const ref = refOf(l ? store.project.chapters[l.chapterId] : undefined, l, 'This line')
  const t = audio.playing(lineId)
  const r = audio.libraryRecording(id)
  return (
    <Sheet sheetRef={sheetRef} title={`${ref} already has an approved take`} sub={playsNowWords(t, !!t && audio.isApproved(t), (p) => store.person(p)?.name ?? p)} onBack={onBack}>
      {r ? null : <SheetText>This recording isn’t in the Library any more.</SheetText>}
      <Group>
        <Row icon={Plus} title="Add it as another take" sub="The approved take keeps playing; switch later in the line’s takes" onPress={r ? () => onPlace(false) : undefined} />
        <Row icon={Play} title="Make it the one that plays" sub="It needs approving on the line before it counts" onPress={r ? () => onPlace(true) : undefined} />
      </Group>
      <Hint>Nothing approved is removed. Approvals belong to a line, so a Library recording is approved where it is placed, never in the Library.</Hint>
    </Sheet>
  )
}

/** A voice: always named an AI voice, with whose recordings made it. */
function VoiceStep({ sheetRef, id, close }: { sheetRef: SheetRef; id: string; close: () => void }) {
  const audio = useAudio()
  const store = useProject()
  const playback = usePlayback()
  const v = audio.library.voices.find((x) => x.id === id)
  if (!v) {
    return (
      <Sheet sheetRef={sheetRef} title="Voice">
        <SheetText>This voice isn’t in the Library any more.</SheetText>
      </Sheet>
    )
  }
  const from = v.from ? (store.person(v.from)?.name ?? v.from) : undefined
  const lines = audio.voiceLines(v.id)
  const playing = playback.key === libKey(v.id) && playback.isPlaying
  const later = () => notify(SERVER_VOICES)
  return (
    <Sheet sheetRef={sheetRef} detents={[0.7, 1]} title={v.name} sub={`${from ? `AI voice, from ${from}` : 'AI voice'}${v.role ? ` · ${v.role}` : ''}`}>
      <Group>
        <Row
          icon={playing ? Pause : Play}
          title={playing ? 'Pause the sample' : 'Hear a sample'}
          disabledWhy={v.sample ? undefined : 'This voice has no sample on this phone.'}
          onPress={() => v.sample && playLibrary({ id: v.id, file: v.sample, durationSec: 0, name: `${v.name} sample` }, playing)}
        />
        <Row icon={AudioLines} title="Lines it speaks" right={lines.length ? `${lines.length}` : 'None yet'} />
        <Row icon={Sparkles} title="Speak lines with this voice" next onPress={later} />
      </Group>
      <Group label="How it sounds">
        <Row icon={Gauge} title="Speed" right={v.speed} next onPress={later} />
        <Row icon={Wand2} title="Delivery" right={v.delivery} next onPress={later} />
        <Row icon={AudioLines} title="Audio quality" right={v.quality} next onPress={later} />
        <Row icon={Languages} title="Language" right={v.language} />
        <Row icon={BookOpen} title="Made with" sub={from ? `${from}’s recordings` : v.description} />
      </Group>
      <Group label="Voice">
        <Row icon={FileText} title="Edit the description" sub={v.description} next onPress={later} />
        {audio.canRecord ? (
          <Row
            tone="danger"
            icon={Trash2}
            title="Delete voice"
            sub="Lines keep the recordings it made"
            onPress={() => {
              if (playing) player.stop()
              const undo = audio.deleteVoice(v.id)
              close()
              if (undo) notify(`${v.name} deleted.`, { label: 'Undo', run: undo.run })
            }}
          />
        ) : null}
      </Group>
    </Sheet>
  )
}

/** Add to the Library: a recording (record now, or a file from this phone) or a voice. */
function AddStep({ sheetRef, onRecord, close }: { sheetRef: SheetRef; onRecord: () => void; close: () => void }) {
  const audio = useAudio()
  const later = () => notify(SERVER_VOICES)
  const fromPhone = async () => {
    const a = nativeAudio()
    if (!a) return notify('This phone can’t open audio files in the app yet.')
    try {
      const path = await a.pickAudioFile()
      if (!path) return
      const durationSec = await a.duration(path)
      const peaks = (await filePeaks(path, 120)) ?? []
      const sizeBytes = a.fileSize(path)
      const name = path.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'Recording'
      const r = audio.addToLibrary({ file: path, format: path.endsWith('.wav') ? 'wav' : 'm4a', durationSec, sizeBytes, peaks }, name)
      close()
      if (r) notify(`Added to the Library · ${sizeWords(sizeBytes)}.`, { label: 'Undo', run: r.undo.run })
    } catch {
      notify('That file couldn’t be read as audio.')
    }
  }
  return (
    <Sheet sheetRef={sheetRef} detents={[0.7, 1]} title="Add to the Library">
      <Group label="A recording">
        <Row icon={Mic} title="Record now" sub="Place it on a line later" next onPress={onRecord} />
        <Row icon={Upload} title="From this phone" sub="An audio file; it says its size" onPress={() => void fromPhone()} />
      </Group>
      <Hint>Takes can come from a line too: a take’s More menu has Keep in the Library.</Hint>
      <Group label="A voice">
        <Row icon={Sparkles} title="New AI voice" sub="Describe it, or pick a ready-made one" next onPress={later} />
        <Row icon={Sparkles} title="Copy a voice from a recording" next onPress={later} />
        <Row icon={Sparkles} title="Train from a speaker’s takes" next onPress={later} />
      </Group>
    </Sheet>
  )
}

const PROBLEM_WORDS: Record<RecProblem, string> = {
  blocked: 'The microphone is blocked for Aquilla. Allow it in the phone’s settings, then try again.',
  denied: 'Aquilla needs the microphone to record. Try again and allow it.',
  unsupported: 'This phone can’t record in the app yet.',
  failed: 'The microphone didn’t start. Try again, or use the recorder from a line.',
  space: 'This phone is nearly out of space. Free some up, then try again.',
}

/** Record into the Library: a name, the time and the live waveform, and one big button at the bottom. */
function RecordStep({ sheetRef, onBack, close }: { sheetRef: SheetRef; onBack?: () => void; close: () => void }) {
  const audio = useAudio()
  const savedId = useRef<string | undefined>(undefined)
  const [name, setName] = useState(() => newRecordingName(new Date()))
  const R = useRecorder(
    audio.settings,
    (rec) => {
      if (savedId.current) return // the second call: a sharper waveform, not needed in the Library list
      const r = audio.addToLibrary(rec, name)
      if (r) {
        savedId.current = r.recording.id
        close()
        notify(`${r.recording.name} kept in the Library · ${rec.durationSec.toFixed(1)} s.`, { label: 'Undo', run: r.undo.run })
      }
    },
    (minutes) => notify(`A recording stops by itself at ${minutes} minutes. This one was kept.`),
  )
  const limit = lengthLimitSec(audio.settings.wav)
  const busy = R.phase === 'rec' || R.phase === 'count'
  const words = R.problem ? PROBLEM_WORDS[R.problem] : R.phase === 'rec' ? 'Recording. Tap Stop to keep it.' : R.phase === 'count' ? `Get ready… ${R.count}` : R.phase === 'saving' ? 'Keeping it…' : 'Tap Record.'
  return (
    <Sheet
      sheetRef={sheetRef}
      title="Record into the Library"
      sub="Kept in the organization’s Library"
      onBack={busy ? undefined : onBack}
      // Closed mid-take (dragged down, or Back): the take so far is kept, never thrown away
      onDismissed={() => {
        if (R.phase === 'rec') void R.stop()
        else if (R.phase === 'count') R.cancelCount()
      }}
      footer={
        R.phase === 'rec' ? (
          <Button size="lg" variant="danger" className="flex-1" onPress={() => void R.stop()}>
            <Icon icon={Square} size={18} tone="danger-foreground" />
            <Button.Label>Stop</Button.Label>
          </Button>
        ) : R.phase === 'count' ? (
          <Button size="lg" variant="secondary" className="flex-1" onPress={R.cancelCount}>
            Cancel
          </Button>
        ) : (
          <Button
            size="lg"
            className="flex-1"
            isDisabled={!audio.canRecord || R.phase === 'saving'}
            onPress={() => {
              R.setProblem(undefined)
              void R.start()
            }}
          >
            <Icon icon={R.problem ? RotateCcw : Mic} size={18} tone="accent-foreground" />
            <Button.Label>{R.problem ? 'Try again' : 'Record'}</Button.Label>
          </Button>
        )
      }
    >
      <TextField isDisabled={busy}>
        <Label>Name</Label>
        <Input value={name} onChangeText={setName} placeholder="A name" />
      </TextField>
      <View className="items-center gap-3 pt-3">
        <Text className="font-sans text-4xl font-semibold leading-[48px] text-foreground" style={{ fontVariant: ['tabular-nums'] }}>
          {clock(R.elapsed)}
        </Text>
        <View className="w-full">
          <LiveWave levels={R.phase === 'rec' ? R.levels.current : []} elapsed={R.elapsed} height={56} />
        </View>
        <Text className={`px-6 text-center font-sans text-sm leading-5 ${R.problem ? 'text-danger' : 'text-muted'}`}>{words}</Text>
        <Text className="px-6 text-center font-sans text-xs leading-4 text-muted">{`Up to ${limit / 60} minutes. Kept on this phone first.`}</Text>
      </View>
    </Sheet>
  )
}
