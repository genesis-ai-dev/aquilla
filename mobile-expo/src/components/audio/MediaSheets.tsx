'use no memo'
// Media's sheets (the NitroUI app's mediaSheets.tsx and trackSheets.tsx), in the one bottom sheet: the media menu with
// Timing, Move…, a track's sheet (mute, solo, volume, sets the timing, even out, hide), the hidden tracks, and Even
// out loudness. The file's tracks (add, rename, colour, folders) and its film (link, change, remove) are steps in
// the same sheet (SetupSheets.tsx), with the website's events.

import { useRouter } from 'expo-router'
import type { BottomSheetRef } from 'heroui-native'
import { Button, Slider, Tabs } from 'heroui-native'
import { ArrowLeftRight, AudioLines, Check, Clock, Eye, EyeOff, FileText, Film, Gauge, Headphones, Layers, Library, Link as LinkIcon, Mic, Plus, Volume2, VolumeX, X } from 'lucide-react-native'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react'
import { Text, View } from 'react-native'
import { sizeWords, type Take } from '../../data/audio'
import { fmtClock, layout, type TimingMode, type TLine } from '../../data/timeline'
import { useAudio, useDataSaver, useFileMedia, useProject } from '../../state/app'
import { filmLabel, isYouTube } from '../../data/mediaSetup'
import { AddTrackStep, SourcesStep, FilmStep, TrackEditStep, TracksStep, useSetupRights } from './SetupSheets'
import { Group, Hint, Row, SwitchRow } from '../rows'
import { Sheet, SheetText, useSteps } from '../Sheet'
import { notify } from '../toast'
import { Icon } from '../Icon'


export type TrackId = 'lines' | 'dub' | 'src' | 'film'

export const languageName = (s: string) => s.replace(/\s*\(.*\)\s*$/, '')

/** The timeline's row names; a name given on a computer or in Tracks (the file's track overrides) wins. */
export function trackNames(file: { targetLanguage: string; sourceLanguage: string }, overrides?: Record<string, { name?: string }>): Record<TrackId, string> {
  const named = (id: string) => (overrides?.[id]?.name?.trim() ? overrides[id]!.name! : undefined)
  return { lines: 'Lines', dub: named('target-audio') ?? file.targetLanguage, src: named('source-audio') ?? languageName(file.sourceLanguage), film: 'Film pictures' }
}

/** The Timing choice per chapter, for this session (switching moves and deletes nothing). */
export const mediaModes = (() => {
  const modes = new Map<string, TimingMode>()
  const subs = new Set<() => void>()
  return {
    get: (id: string): TimingMode => modes.get(id) ?? 'original',
    set: (id: string, m: TimingMode) => {
      modes.set(id, m)
      for (const s of subs) s()
    },
    subscribe: (f: () => void) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
  }
})()

export function useMediaMode(chapterId: string): TimingMode {
  return useSyncExternalStore(mediaModes.subscribe, () => mediaModes.get(chapterId))
}

export type MediaSheetsHandle = { menu(): void; move(takeId: string): void; track(id: TrackId): void; hidden(): void }

type Step = 'menu' | 'move' | 'track' | 'hidden' | 'evenout' | 'tracks' | 'trackEdit' | 'addTrack' | 'film' | 'sources'

function useLines(chapterId: string) {
  const store = useProject()
  const chapter = store.chapter(chapterId)
  const file = store.file(chapter.fileId)
  const lines: TLine[] = store
    .chapterLines(chapter.id)
    .filter((l) => l.kind === 'verse')
    .map((l) => ({ id: l.id, label: String(l.verse ?? ''), text: l.target, source: l.source }))
  return { chapter, file, lines }
}

export const MediaSheets = forwardRef<MediaSheetsHandle, { chapterId: string }>(function MediaSheets({ chapterId }, ref) {
  const sheet = useRef<BottomSheetRef>(null)
  const steps = useSteps<Step>('menu')
  const [takeId, setTakeId] = useState('')
  const [track, setTrack] = useState<TrackId>('dub')
  const [setupTrack, setSetupTrack] = useState('')
  const store = useProject()
  const fileId = store.chapter(chapterId).fileId
  const timed = store.chapterLines(chapterId, true).some((l) => l.startMs !== undefined)
  // Each step is its own sheet, so moving to a step of another kind (Media → Tracks, Add a track, the film, Sources)
  // mounts a new one that starts closed: present it while the sheet is in use
  const inUse = useRef(false)
  useEffect(() => {
    if (inUse.current) void sheet.current?.present()
  }, [steps.step])
  const open = (s: Step) => {
    inUse.current = true
    steps.reset(s)
    void sheet.current?.present()
  }
  useImperativeHandle(ref, () => ({
    menu: () => open('menu'),
    move: (id) => {
      setTakeId(id)
      open('move')
    },
    track: (id) => {
      setTrack(id)
      open('track')
    },
    hidden: () => open('hidden'),
  }))
  const close = () => {
    inUse.current = false
    void sheet.current?.dismiss()
  }
  const back = steps.isRoot ? undefined : steps.back
  switch (steps.step) {
    case 'menu':
      return <MenuStep sheetRef={sheet} chapterId={chapterId} close={close} go={steps.go} />
    case 'move':
      return <MoveStep sheetRef={sheet} takeId={takeId} />
    case 'track':
      return <TrackStep sheetRef={sheet} chapterId={chapterId} track={track} close={close} onEvenOut={() => steps.go('evenout')} onSetup={() => steps.go('tracks')} />
    case 'hidden':
      return <HiddenStep sheetRef={sheet} chapterId={chapterId} close={close} />
    case 'evenout':
      return <EvenOutStep sheetRef={sheet} chapterId={chapterId} onBack={back} close={close} />
    case 'tracks':
      return (
        <TracksStep
          sheetRef={sheet}
          fileId={fileId}
          timed={timed}
          onBack={back}
          onTrack={(id) => {
            setSetupTrack(id)
            steps.go('trackEdit')
          }}
          onAdd={() => steps.go('addTrack')}
        />
      )
    case 'trackEdit':
      return <TrackEditStep key={setupTrack} sheetRef={sheet} fileId={fileId} timed={timed} trackId={setupTrack} onBack={back} />
    case 'addTrack':
      return <AddTrackStep sheetRef={sheet} fileId={fileId} timed={timed} onBack={back} />
    case 'film':
      return <FilmStep sheetRef={sheet} fileId={fileId} onBack={back} />
    case 'sources':
      return <SourcesStep sheetRef={sheet} fileId={fileId} onBack={back} />
  }
})

type SheetRef = React.RefObject<BottomSheetRef | null>

function MenuStep({ sheetRef, chapterId, close, go: goStep }: { sheetRef: SheetRef; chapterId: string; close: () => void; go: (s: Step) => void }) {
  const router = useRouter()
  const store = useProject()
  const saver = useDataSaver(store.settings.saveMobileData)
  const audio = useAudio()
  const { chapter, lines } = useLines(chapterId)
  const film = audio.film(chapterId)
  const mode = useMediaMode(chapterId)
  const total = (m: TimingMode) => fmtClock(layout(lines, audio, m, film?.durationSec ?? 0).dur)
  const timed = lines.some((l) => !!audio.window(l.id))
  const rights = useSetupRights(chapter.fileId)
  const linked = useFileMedia(chapter.fileId)?.peek(chapter.fileId)?.film ?? null
  const go = (f: () => void) => () => {
    close()
    f()
  }
  return (
    <Sheet sheetRef={sheetRef} detents={[0.7, 1]} title="Media" sub={chapter.title}>
      {timed ? (
        <>
          <Group label="Timing">
            <Row icon={Film} title="Follow the original" sub="Each line lasts what the film says; a long recording runs over" right={total('original')} trailing={mode === 'original' ? <Icon icon={Check} tone="accent" /> : undefined} onPress={() => mediaModes.set(chapterId, 'original')} />
            <Row icon={AudioLines} title="Follow the recordings" sub="Lines stretch to fit their recordings; the film waits on its last picture" right={total('recordings')} trailing={mode === 'recordings' ? <Icon icon={Check} tone="accent" /> : undefined} onPress={() => mediaModes.set(chapterId, 'recordings')} />
          </Group>
          <Hint>Switching moves and deletes nothing.</Hint>
        </>
      ) : (
        <Group label="Timing">
          <Row icon={Clock} title="Follows the recordings" sub={`No film or timed original here, so each line lasts as long as its recording (${total('recordings')} in all).`} />
        </Group>
      )}
      <Group label="Listen and record">
        <Row icon={Headphones} tone="audio" title="Listen" sub="Play the chapter's recordings and approve them" next onPress={go(() => router.push({ pathname: '/listen', params: { lineId: lines[0]?.id ?? '' } }))} />
        <Row icon={Mic} tone="audio" title="Record the chapter" sub="Read it straight through in one take" next disabledWhy={audio.canRecord ? undefined : 'Recording is for Contributors and up.'} onPress={go(() => router.push({ pathname: '/read-through/[chapterId]', params: { chapterId } }))} />
        <Row icon={Library} tone="audio" title="Library" sub="Voices and recordings for every project" next onPress={go(() => router.push({ pathname: '/library', params: { chapterId } }))} />
      </Group>
      <Group label="Tracks">
        <Row icon={Layers} title="Tracks" sub="Add, rename, colour or group them" next onPress={() => goStep('tracks')} />
        <Row icon={Plus} title="Add a new track" next disabledWhy={rights.structure} onPress={() => goStep('addTrack')} />
      </Group>
      <Group label="Film and sources">
        {film ? (
          <Row icon={Film} title={film.name} sub={film.sizeBytes ? `Playback only · ${sizeWords(film.sizeBytes)} · ${fmtClock(film.durationSec)}` : 'Playback only'} />
        ) : linked ? (
          <Row icon={Film} title={filmLabel(linked)} sub={isYouTube(linked) ? 'Plays on a computer' : 'Playback only'} />
        ) : (
          <Row icon={Film} title="No film" sub="This chapter has no film" />
        )}
        <Row icon={LinkIcon} title={film || linked ? 'Change or remove the film' : 'Add a film'} next disabledWhy={rights.film} onPress={() => goStep('film')} />
        <Row icon={FileText} title="Source lines, captions, subtitles, characters" next onPress={() => goStep('sources')} />
      </Group>
      <Group label="Playing">
        <SwitchRow icon={AudioLines} title="Source audio lane" sub="Shows the source recording under the takes" value={audio.settings.sourceLane} onChange={(v) => audio.setSettings({ sourceLane: v })} />
        <SwitchRow icon={Volume2} title="The film's sound" value={audio.settings.filmSound} onChange={(v) => audio.setSettings({ filmSound: v })} />
        <SwitchRow icon={ArrowLeftRight} title="Snap to edges" sub="A moved or trimmed clip snaps to line edges, the playhead and other clips" value={audio.settings.snap} onChange={(v) => audio.setSettings({ snap: v })} />
      </Group>
      <Hint>{saver.holdBack ? 'Data saver is on: the film shows a still until you load it.' : saver.on ? 'Data saver is on, but this is Wi-Fi: the film loads when the view opens.' : 'Data saver is off: the film loads when the view opens.'}</Hint>
    </Sheet>
  )
}

function MoveStep({ sheetRef, takeId }: { sheetRef: SheetRef; takeId: string }) {
  const audio = useAudio()
  const take = audio.take(takeId)
  if (!take) {
    return (
      <Sheet sheetRef={sheetRef} title="Move">
        <SheetText>This recording isn’t here any more.</SheetText>
      </Sheet>
    )
  }
  const free = take.free
  const off = free ? free.at : (take.offset ?? 0)
  const move = (to: number) => {
    const v = Math.max(free ? 0 : -5, Math.round(to * 10) / 10)
    const undo = free ? audio.setFreePlace(take.id, v) : audio.setPlacement(take.id, v)
    if (undo) notify(free ? `Free clip moved to ${fmtClock(v)}.` : `Moved to ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} s in its line.`, { label: 'Undo', run: undo.run })
  }
  return (
    <Sheet
      sheetRef={sheetRef}
      title={`Move ${take.name}`}
      sub={free ? `A free clip at ${fmtClock(off)}` : `Starts ${off >= 0 ? '+' : '−'}${Math.abs(off).toFixed(1)} s from its line’s start`}
      footer={
        free ? undefined : (
          <Button className="flex-1" isDisabled={off === 0} onPress={() => move(0)}>
            Back to the start of its line
          </Button>
        )
      }
    >
      <View className="flex-row gap-2">
        {[-0.5, -0.1, 0.1, 0.5].map((d) => (
          <Button key={d} variant="secondary" className="flex-1" onPress={() => move(off + d)}>
            {`${d > 0 ? '+' : '−'}${Math.abs(d)} s`}
          </Button>
        ))}
      </View>
      <Hint>Moving keeps the recording’s sound, so its approvals stay.</Hint>
    </Sheet>
  )
}

function TrackStep({ sheetRef, chapterId, track, close, onEvenOut, onSetup }: { sheetRef: SheetRef; chapterId: string; track: TrackId; close: () => void; onEvenOut: () => void; onSetup: () => void }) {
  const audio = useAudio()
  const { file, lines } = useLines(chapterId)
  const timed = lines.some((l) => !!audio.window(l.id))
  const mode = useMediaMode(chapterId)
  const names = trackNames(file, useFileMedia(file.id)?.peek(file.id)?.tracks)
  const id = track
  const name = names[id] ?? track
  const mix = audio.mix(id)
  const [volume, setVolume] = useState(mix.volume)
  const set = (patch: Parameters<typeof audio.setMix>[1]) => audio.setMix(id, patch)
  const isAudio = id === 'dub' || id === 'src'
  const sub = id === 'dub' ? `${name} recordings` : id === 'src' ? `${name} recordings of the source` : id === 'lines' ? 'The words of each line' : 'Small pictures from the film'
  const setsTiming = id === 'dub' ? mode === 'recordings' : mode === 'original'
  return (
    <Sheet sheetRef={sheetRef} title={name} sub={sub}>
      <Group>
        {isAudio ? <SwitchRow icon={mix.mute ? VolumeX : Volume2} title="Mute" value={mix.mute} onChange={(v) => set({ mute: v, solo: v ? false : mix.solo })} /> : null}
        {isAudio ? (
          <SwitchRow
            icon={Headphones}
            title="Solo"
            sub="Hear only this track"
            value={mix.solo}
            onChange={(v) => {
              set({ solo: v, mute: v ? false : mix.mute })
              if (v) audio.setMix(id === 'dub' ? 'src' : 'dub', { solo: false })
            }}
          />
        ) : null}
        {isAudio ? (
          timed ? (
            <SwitchRow icon={Clock} title="Sets the timing" sub={id === 'dub' ? 'Lines last at least as long as this track' : 'Lines last what the original says'} value={setsTiming} onChange={(v) => mediaModes.set(chapterId, (id === 'dub') === v ? 'recordings' : 'original')} />
          ) : (
            <Row icon={Clock} title="Sets the timing" sub="Each line lasts as long as its recording" disabledWhy="This chapter has no film or timed original, so the recordings always set the timing." />
          )
        ) : null}
        {id === 'dub' ? <Row icon={Gauge} title="Even out loudness" sub="Makes quiet and loud takes match" next onPress={onEvenOut} /> : null}
        <Row
          icon={mix.hidden ? Eye : EyeOff}
          title={mix.hidden ? 'Show this track' : 'Hide this track for me'}
          sub="Only on this phone"
          onPress={() => {
            set({ hidden: !mix.hidden })
            close()
          }}
        />
      </Group>
      {isAudio ? (
        <View className="gap-2 rounded-2xl bg-surface px-4 py-3">
          <View className="flex-row items-center">
            <Text className="flex-1 font-sans text-base leading-6 text-foreground">Volume</Text>
            <Text className="font-sans text-sm leading-5 text-muted">{`${volume}%`}</Text>
          </View>
          <Slider value={volume} minValue={0} maxValue={100} step={5} aria-label="Volume" onChange={(v) => typeof v === 'number' && setVolume(v)} onChangeEnd={(v) => typeof v === 'number' && set({ volume: v })}>
            <Slider.Track>
              <Slider.Fill />
              <Slider.Thumb />
            </Slider.Track>
          </Slider>
        </View>
      ) : null}
      <Group label="Tracks">
        <Row icon={Layers} title="Add, rename, colour or group tracks" next onPress={onSetup} />
      </Group>
      {id === 'src' ? <Hint>The source recordings play where a line has no recording of its own, or when this track is soloed. One recording plays at a time.</Hint> : null}
    </Sheet>
  )
}

function HiddenStep({ sheetRef, chapterId, close }: { sheetRef: SheetRef; chapterId: string; close: () => void }) {
  const audio = useAudio()
  const { file } = useLines(chapterId)
  const names = trackNames(file)
  const hidden = (Object.keys(names) as TrackId[]).filter((k) => audio.mix(k).hidden)
  return (
    <Sheet sheetRef={sheetRef} title="Hidden tracks" sub="Hidden only on this phone">
      <Group>
        {hidden.map((k) => (
          <Row
            key={k}
            icon={EyeOff}
            title={names[k]}
            right="Show"
            onPress={() => {
              audio.setMix(k, { hidden: false })
              if (hidden.length === 1) close()
            }}
          />
        ))}
        {hidden.length > 1 ? (
          <Row
            icon={Eye}
            tone="accent"
            title="Show all tracks"
            onPress={() => {
              for (const k of hidden) audio.setMix(k, { hidden: false })
              close()
            }}
          />
        ) : null}
      </Group>
      {hidden.length === 0 ? <Hint>Every track is showing.</Hint> : null}
    </Sheet>
  )
}

function trackTakes(audio: ReturnType<typeof useAudio>, lines: TLine[], mainOnly: boolean): Take[] {
  const out: Take[] = []
  for (const l of lines) {
    const t = audio.playing(l.id)
    if (t) out.push(t, ...audio.pieces(t))
    for (const x of audio.takes(l.id)) if (x.free || (!mainOnly && x.track !== 'main')) out.push(x)
  }
  return out
}

const TARGETS = [
  { lufs: -14, words: '−14 LUFS, as loud as streaming services' },
  { lufs: -16, words: '−16 LUFS, good for phones and the web' },
  { lufs: -23, words: '−23 LUFS, the broadcast level' },
]

function EvenOutStep({ sheetRef, chapterId, onBack, close }: { sheetRef: SheetRef; chapterId: string; onBack?: () => void; close: () => void }) {
  const audio = useAudio()
  const { file, lines } = useLines(chapterId)
  const [scope, setScope] = useState<'file' | 'track'>('file')
  const [lufs, setLufs] = useState(-16)
  const all = trackTakes(audio, lines, false)
  const main = trackTakes(audio, lines, true)
  const takes = scope === 'file' ? all : main
  const evened = all.filter((t) => t.evenedDb !== undefined)
  return (
    <Sheet
      sheetRef={sheetRef}
      title="Even out loudness"
      sub="Makes quiet and loud takes match"
      onBack={onBack}
      footer={
        <Button
          className="flex-1"
          isDisabled={takes.length === 0 || !audio.canRecord}
          onPress={() => {
            const r = audio.evenOut(
              takes.map((t) => t.id),
              lufs,
            )
            close()
            if (r) notify(`${r.changed} ${r.changed === 1 ? 'take' : 'takes'} evened out to ${lufs} LUFS. Approvals stay: the words didn’t change.`, { label: 'Undo', run: r.undo.run })
          }}
        >
          {`Even out ${takes.length}`}
        </Button>
      }
    >
      <Group label="Which takes">
        <Row title="The whole file" sub={`${all.length} ${all.length === 1 ? 'take' : 'takes'}`} trailing={scope === 'file' ? <Icon icon={Check} tone="accent" /> : undefined} onPress={() => setScope('file')} />
        <Row title={`Only the ${file.targetLanguage} track`} sub={`${main.length} ${main.length === 1 ? 'take' : 'takes'}`} trailing={scope === 'track' ? <Icon icon={Check} tone="accent" /> : undefined} onPress={() => setScope('track')} />
      </Group>
      <View className="gap-2">
        <Text className="px-1 pt-2 font-sans text-sm font-medium leading-5 text-muted">How loud</Text>
        <Tabs value={String(lufs)} onValueChange={(v) => setLufs(Number(v))}>
          <Tabs.List className="w-full">
            <Tabs.Indicator />
            {TARGETS.map((x) => (
              <Tabs.Trigger key={x.lufs} value={String(x.lufs)} className="flex-1">
                <Tabs.Label>{`−${-x.lufs}`}</Tabs.Label>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </Tabs>
        <Text className="px-1 font-sans text-sm leading-5 text-muted">{TARGETS.find((x) => x.lufs === lufs)!.words}</Text>
      </View>
      {evened.length > 0 ? (
        <Group label="Evened out already">
          <Row
            tone="danger"
            icon={X}
            title="Clear"
            sub={`Back to how ${evened.length === 1 ? 'it was' : `the ${evened.length} takes were`} recorded`}
            onPress={() => {
              const undo = audio.clearEvenOut(evened.map((t) => t.id))
              close()
              if (undo) notify('Evening out cleared.', { label: 'Undo', run: undo.run })
            }}
          />
        </Group>
      ) : null}
      <Hint>Each take keeps its own volume from the Station; evening out adds to it. Nothing rewrites the recordings.</Hint>
    </Sheet>
  )
}
