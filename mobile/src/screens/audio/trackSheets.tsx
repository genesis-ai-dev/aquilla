'use no memo'
// Area 6's track sheets (spec phone-view-1127/spec/area-6-fresh): a track's sheet (m-tl-track), the hidden tracks
// (m-tl-hidden: "1 hidden track" beside the time opens Show one or Show all) and Even out loudness (m-tl-evenout).
// Tapping a track's floating name opens its sheet (q212). Mute, solo, volume and hidden are this phone's own;
// "Sets the timing" is the chapter's Timing choice (Follow the recordings / Follow the original), said per track.

import { useRef, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { type Take } from '../../data/audio'
import { type TLine } from '../../data/timeline'
import { useAudio, useProject, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Group, GroupLabel, Hint, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { Icon } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { usePan } from '../../ui/gestures'
import { T } from '../../ui/T'
import { AudioButton, useMeasuredWidth } from './parts'
import { mediaModes } from './MediaScreen'

export type TrackId = 'lines' | 'dub' | 'src' | 'film'

/** The language name without its version: "English (WEB)" → "English". */
export const languageName = (s: string) => s.replace(/\s*\(.*\)\s*$/, '')

export function trackNames(file: { targetLanguage: string; sourceLanguage: string }): Record<TrackId, string> {
  return { lines: 'Lines', dub: file.targetLanguage, src: languageName(file.sourceLanguage), film: 'Film pictures' }
}

function useChapter(chapterId: string) {
  const store = useProject()
  const chapter = store.chapter(chapterId)
  const file = chapter ? store.file(chapter.fileId) : undefined
  const lines: TLine[] = (chapter ? store.chapterLines(chapter.id) : []).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, label: String(l.verse ?? ''), text: l.target, source: l.source }))
  return { chapter, file, lines }
}

/** The takes a track's Even out works on: what plays on each line (with a cut take's other parts) and free clips. */
function trackTakes(audio: ReturnType<typeof useAudio>, lines: TLine[], mainOnly: boolean): Take[] {
  const out: Take[] = []
  for (const l of lines) {
    const t = audio.playing(l.id)
    if (t) out.push(t, ...audio.pieces(t))
    for (const x of audio.takes(l.id)) if (x.free || (!mainOnly && x.track !== 'main')) out.push(x)
  }
  return out
}

/** A track's sheet (m-tl-track). */
export function TrackSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const { chapterId, track } = useParams('TrackSheet')
  const { file, lines } = useChapter(chapterId)
  const timed = lines.some((l) => !!audio.window(l.id))
  const mode = mediaModes.get(chapterId)
  const [, force] = useState(0)
  if (!file) return null
  const names = trackNames(file)
  const id = track as TrackId
  const name = names[id] ?? track
  const mix = audio.mix(id)
  const set = (patch: Parameters<typeof audio.setMix>[1]) => audio.setMix(id, patch)
  const isAudio = id === 'dub' || id === 'src'
  const sub = id === 'dub' ? `${name} recordings` : id === 'src' ? `${name} recordings of the source` : id === 'lines' ? 'The words of each line' : 'Small pictures from the film'
  const setsTiming = id === 'dub' ? mode === 'recordings' : mode === 'original'
  return (
    <SheetScreen title={name} sub={sub} onClose={() => nav.goBack()}>
      <View layout={{ height: 6 }} />
      <Group>
        {isAudio ? <SwitchRow tint={p.plum} icon={mix.mute ? 'volume-x' : 'volume-2'} label="Mute" value={mix.mute} onChange={(v) => set({ mute: v, solo: v ? false : mix.solo })} /> : null}
        {isAudio ? <SwitchRow tint={p.plum} icon="headphones" label="Solo" sub="Hear only this track" value={mix.solo} onChange={(v) => { set({ solo: v, mute: v ? false : mix.mute }); if (v) audio.setMix(id === 'dub' ? 'src' : 'dub', { solo: false }) }} /> : null}
        {isAudio ? <VolumeRow value={mix.volume} onChange={(v) => set({ volume: v })} /> : null}
        {isAudio ? (
          timed ? (
            <SwitchRow
              icon="clock"
              label="Sets the timing"
              sub={id === 'dub' ? 'Lines last at least as long as this track' : 'Lines last what the original says'}
              info="One track sets how long each line lasts. With the recordings setting it, lines stretch to fit them and the film waits on its last picture; with the original setting it, a long recording runs over. Switching moves and deletes nothing."
              value={setsTiming}
              onChange={(v) => {
                mediaModes.set(chapterId, (id === 'dub') === v ? 'recordings' : 'original')
                force((n) => n + 1)
              }}
            />
          ) : (
            <Row icon="clock" label="Sets the timing" sub="Each line lasts as long as its recording" disabledWhy="This chapter has no film or timed original, so the recordings always set the timing." />
          )
        ) : null}
        {id === 'dub' ? <Row tint={p.plum} icon="gauge" label="Even out loudness" sub="Makes quiet and loud takes match" rightIcon="chevron-right" onPress={() => nav.navigate('EvenOut', { chapterId })} /> : null}
        <Row
          tint={p.plum}
          icon={mix.hidden ? 'eye' : 'eye-off'}
          label={mix.hidden ? 'Show this track' : 'Hide this track for me'}
          sub="Only on this phone"
          onPress={() => {
            set({ hidden: !mix.hidden })
            nav.goBack()
          }}
        />
      </Group>
      <GroupLabel>Tracks</GroupLabel>
      <Group>
        <Row icon="layers" label="Add, rename, colour or group tracks" sub="On a computer for now" disabledWhy="Track setup stays on a computer for now: open this file in Aquilla on a computer to add, rename, colour or group its tracks." />
      </Group>
      {id === 'src' ? <Hint>The source recordings play where a line has no recording of its own, or when this track is soloed. One recording plays at a time.</Hint> : null}
    </SheetScreen>
  )
}

/** Volume: a plum bar with a round thumb, 0–100 %. Drag anywhere on the bar; − and + step by 10 %. */
function VolumeRow({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const p = usePalette()
  const [ref, width] = useMeasuredWidth(240)
  const [live, setLive] = useState<number | undefined>()
  const from = useRef<number | undefined>(undefined)
  const latest = useRef({ value, width, onChange })
  latest.current = { value, width, onChange }
  const pan = usePan('x', {
    onMove: (dx) => {
      const l = latest.current
      if (from.current === undefined) from.current = l.value
      setLive(Math.max(0, Math.min(100, Math.round(from.current + (dx / Math.max(1, l.width - 28)) * 100))))
    },
    onEnd: (dx) => {
      const l = latest.current
      const v = Math.max(0, Math.min(100, Math.round((from.current ?? l.value) + (dx / Math.max(1, l.width - 28)) * 100)))
      from.current = undefined
      setLive(undefined)
      l.onChange(v)
    },
  })
  const v = live ?? value
  const x = (v / 100) * (width - 28)
  return (
    <View layout={{ minHeight: 76, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      <Icon name={v === 0 ? 'volume-x' : 'volume-2'} size={22} color={p.plum} />
      <View layout={{ flex: 1, minWidth: 0 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
          <T t="row" color={p.ink} layout={{ flex: 1 }}>Volume</T>
          <Pressable onPress={() => onChange(Math.max(0, value - 10))} layout={{ width: 36, height: 30, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="minus" size={18} color={p.quiet} />
          </Pressable>
          <Pressable onPress={() => onChange(Math.min(100, value + 10))} layout={{ width: 36, height: 30, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="plus" size={18} color={p.quiet} />
          </Pressable>
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6 }}>
          <View ref={ref} gestureRecognizers={[pan]} style={{ background: 'rgba(255,255,255,0.01)' }} layout={{ flex: 1, height: 34, justifyContent: 'center' }}>
            <View style={{ background: p.track, cornerRadius: 4 }} layout={{ height: 8 }} />
            <View style={{ background: p.plum, cornerRadius: 4 }} layout={{ position: 'absolute', left: 0, top: 13, height: 8, width: Math.max(8, x + 14) }} />
            <View style={{ background: '#FFFFFF', cornerRadius: 14, borderColor: p.line }} layout={{ position: 'absolute', left: x, top: 3, width: 28, height: 28, borderWidth: 1 }} />
          </View>
          <T t="rowRight" color={p.quiet} layout={{ width: 46 }} align="end">{`${v}%`}</T>
        </View>
      </View>
    </View>
  )
}

/** "1 hidden track": Show one, or Show all (m-tl-hidden). */
export function HiddenTracksSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const { chapterId } = useParams('HiddenTracks')
  const { file } = useChapter(chapterId)
  if (!file) return null
  const names = trackNames(file)
  const hidden = (Object.keys(names) as TrackId[]).filter((k) => audio.mix(k).hidden)
  return (
    <SheetScreen title="Hidden tracks" sub="Hidden only on this phone" onClose={() => nav.goBack()}>
      <View layout={{ height: 6 }} />
      <Group>
        {hidden.map((k) => (
          <Row
            key={k}
            tint={p.plum}
            icon="eye-off"
            label={names[k]}
            trailing={<T t="rowRightStrong" color={p.blue}>Show</T>}
            onPress={() => {
              audio.setMix(k, { hidden: false })
              if (hidden.length === 1) nav.goBack()
            }}
          />
        ))}
        {hidden.length > 1 ? (
          <Row
            icon="eye"
            tone="primary"
            label="Show all tracks"
            onPress={() => {
              for (const k of hidden) audio.setMix(k, { hidden: false })
              nav.goBack()
            }}
          />
        ) : null}
      </Group>
      {hidden.length === 0 ? <Hint>Every track is showing.</Hint> : null}
    </SheetScreen>
  )
}

const TARGETS = [
  { lufs: -14, words: '−14 LUFS, as loud as streaming services' },
  { lufs: -16, words: '−16 LUFS, good for phones and the web' },
  { lufs: -23, words: '−23 LUFS, the broadcast level' },
]

/** Even out loudness (m-tl-evenout): which takes, how loud, then Even out N; Clear takes it off again. */
export function EvenOutSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const [, uiStore] = useUi()
  const { chapterId } = useParams('EvenOut')
  const { file, lines } = useChapter(chapterId)
  const [scope, setScope] = useState<'file' | 'track'>('file')
  const [lufs, setLufs] = useState(-16)
  if (!file) return null
  const all = trackTakes(audio, lines, false)
  const main = trackTakes(audio, lines, true)
  const takes = scope === 'file' ? all : main
  const evened = all.filter((t) => t.evenedDb !== undefined)
  const radio = (on: boolean) => (
    <View style={{ borderColor: on ? p.blue : p.quiet, cornerRadius: 12 }} layout={{ width: 24, height: 24, borderWidth: on ? 7 : 2 }} />
  )
  return (
    <SheetScreen
      title="Even out loudness"
      sub="Makes quiet and loud takes match"
      onClose={() => nav.goBack()}
      pinned={
        <AudioButton
          tone="plum"
          label={`Even out ${takes.length}`}
          isDisabled={takes.length === 0 || !audio.canRecord}
          onPress={() => {
            const r = audio.evenOut(takes.map((t) => t.id), lufs)
            nav.goBack()
            if (r) uiStore.toast(`${r.changed} ${r.changed === 1 ? 'take' : 'takes'} evened out to ${lufs} LUFS. Approvals stay: the words didn’t change.`, r.undo)
          }}
        />
      }
    >
      <GroupLabel>Which takes</GroupLabel>
      <Group>
        <Row label="The whole file" sub={`${all.length} ${all.length === 1 ? 'take' : 'takes'}`} trailing={radio(scope === 'file')} onPress={() => setScope('file')} />
        <Row label={`Only the ${file.targetLanguage} track`} sub={`${main.length} ${main.length === 1 ? 'take' : 'takes'}`} trailing={radio(scope === 'track')} onPress={() => setScope('track')} />
      </Group>
      <GroupLabel>How loud</GroupLabel>
      <Group>
        <View layout={{ minHeight: 76, paddingVertical: 12, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1, minWidth: 0 }}>
            <TargetLabel />
            <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{TARGETS.find((x) => x.lufs === lufs)!.words}</T>
          </View>
          <View style={{ background: p.chip, cornerRadius: 16 }} layout={{ flexDirection: 'row', padding: 3 }}>
            {TARGETS.map((x) => (
              <Pressable key={x.lufs} onPress={() => setLufs(x.lufs)} style={{ background: x.lufs === lufs ? p.paper : undefined, cornerRadius: 13 }} layout={{ width: 50, height: 40, alignItems: 'center', justifyContent: 'center' }}>
                <T t={x.lufs === lufs ? 'rowRightStrong' : 'rowRight'} color={x.lufs === lufs ? p.ink : p.quiet}>{`−${-x.lufs}`}</T>
              </Pressable>
            ))}
          </View>
        </View>
      </Group>
      {evened.length > 0 ? (
        <>
          <GroupLabel>Evened out already</GroupLabel>
          <Group>
            <Row
              tone="danger"
              icon="x"
              label="Clear"
              sub={`Back to how ${evened.length === 1 ? 'it was' : `the ${evened.length} takes were`} recorded`}
              onPress={() => {
                const undo = audio.clearEvenOut(evened.map((t) => t.id))
                nav.goBack()
                if (undo) uiStore.toast('Evening out cleared.', undo)
              }}
            />
          </Group>
        </>
      ) : null}
      <Hint>Each take keeps its own volume from the Station; evening out adds to it. Nothing rewrites the recordings.</Hint>
    </SheetScreen>
  )
}

function TargetLabel() {
  const p = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <T t="row" color={p.ink}>Target loudness</T>
        <Pressable onPress={() => setOpen((o) => !o)} layout={{ padding: 4 }}>
          <Icon name="info" size={17} color={p.quiet} />
        </Pressable>
      </View>
      {open ? <T t="rowSub" color={p.slate} layout={{ marginTop: 4 }}>LUFS measure loudness the way people hear it. Smaller numbers are quieter. The phone estimates each take’s loudness from its waveform.</T> : null}
    </>
  )
}

