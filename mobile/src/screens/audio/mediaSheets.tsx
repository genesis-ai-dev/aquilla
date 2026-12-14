'use no memo'
// Area 6's sheets: the media menu with Timing (m-menu, m-tl-timing) and Move… (m-tl-move).
// Film and subtitle work stays on a computer for now (Sam, Nov 29): those rows are greyed with the reason.

import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { sizeWords } from '../../data/audio'
import { fmtClock, layout, type TLine } from '../../data/timeline'
import { useAudio, useDataSaver, useProject, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Group, GroupLabel, Hint, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { AudioButton } from './parts'
import { T } from '../../ui/T'
import { mediaModes } from './MediaScreen'

const COMPUTER = 'Film and subtitle work stays on a computer for now.'

export function MediaMenuSheet() {
  const p = usePalette()
  const nav = useNav()
  const { chapterId } = useParams('MediaMenu')
  const store = useProject()
  const saver = useDataSaver(store.settings.saveMobileData)
  const audio = useAudio()
  const chapter = store.chapter(chapterId)
  const film = audio.film(chapterId)
  const mode = mediaModes.get(chapterId)
  const lines: TLine[] = (chapter ? store.chapterLines(chapter.id) : []).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, label: String(l.verse ?? ''), text: l.target, source: l.source }))
  const total = (m: 'original' | 'recordings') => fmtClock(layout(lines, audio, m, film?.durationSec ?? 0).dur)
  const timed = lines.some((l) => !!audio.window(l.id))
  return (
    <SheetScreen title="Media" sub={chapter?.title} onClose={() => nav.goBack()}>
      <GroupLabel>Timing</GroupLabel>
      {timed ? (
        <>
          <Group>
            <Row tint={p.plum} icon="film" label="Follow the original" sub="Each line lasts what the film says; a long recording runs over" right={total('original')} rightIcon={mode === 'original' ? 'check' : undefined} onPress={() => mediaModes.set(chapterId, 'original')} />
            <Row tint={p.plum} icon="audio-lines" label="Follow the recordings" sub="Lines stretch to fit their recordings; the film waits on its last picture" right={total('recordings')} rightIcon={mode === 'recordings' ? 'check' : undefined} onPress={() => mediaModes.set(chapterId, 'recordings')} />
          </Group>
          <Hint>Switching moves and deletes nothing.</Hint>
        </>
      ) : (
        <Hint>{`This chapter has no film or timed original, so each line lasts as long as its recording (${total('recordings')} in all).`}</Hint>
      )}
      {/* Dec 12 (lane A): what the chapter ⋯ used to hold for audio lives in Media now, as on the laptop. Lane B may
          move these into the Media screen itself (the play bar, Panels → Library, recording). */}
      <GroupLabel>Listen and record</GroupLabel>
      <Group>
        <Row tint={p.plum} icon="headphones" label="Listen" sub="Play the chapter's recordings and approve them" onPress={() => { nav.goBack(); nav.navigate('Listen', { lineId: lines[0]?.id ?? '' }) }} />
        <Row tint={p.plum} icon="mic" label="Record the chapter" sub="Read it straight through in one take" disabledWhy={audio.canRecord ? undefined : 'Recording is for Contributors and up.'} onPress={() => { nav.goBack(); nav.navigate('ReadThrough', { chapterId }) }} />
        <Row tint={p.plum} icon="library" label="Library" sub="Voices and recordings for every project" onPress={() => { nav.goBack(); nav.navigate('Library') }} />
      </Group>
      <GroupLabel>Film and sources</GroupLabel>
      <Group>
        {film ? <Row icon="film" label={film.name} sub={`Playback only · ${sizeWords(film.sizeBytes)} · ${fmtClock(film.durationSec)}`} /> : <Row icon="film" label="No film" sub="This chapter has no film" />}
        <Row icon="link" label={film ? 'Change or remove the film' : 'Link a film'} disabledWhy={COMPUTER} />
        <Row icon="file-text" label="Source lines, captions, subtitles, characters" disabledWhy={COMPUTER} />
      </Group>
      <GroupLabel>Playing</GroupLabel>
      <Group>
        <SwitchRow tint={p.plum} icon="audio-lines" label="Source audio lane" sub="Shows the source recording under the takes" value={audio.settings.sourceLane} onChange={(v) => audio.setSettings({ sourceLane: v })} />
        <SwitchRow tint={p.plum} icon="volume-2" label="The film's sound" value={audio.settings.filmSound} onChange={(v) => audio.setSettings({ filmSound: v })} />
        <SwitchRow tint={p.plum} icon="arrow-left-right" label="Snap to edges" sub="A moved or trimmed clip snaps to line edges, the playhead and other clips" value={audio.settings.snap} onChange={(v) => audio.setSettings({ snap: v })} info="Snapping happens within a tenth of a second. Sliding your finger up while dragging makes the steps finer, and fine steps never snap." />
      </Group>
      <Hint>{saver.holdBack ? 'Data saver is on: the film shows a still until you load it.' : saver.on ? 'Data saver is on, but this is Wi-Fi: the film loads when the screen opens.' : 'Data saver is off: the film loads when the screen opens.'}</Hint>
    </SheetScreen>
  )
}

/** Move… (m-tl-move): steps of a tenth and half a second, or back to the line's start. */
export function MoveClipSheet() {
  const p = usePalette()
  const nav = useNav()
  const { takeId } = useParams('MoveClip')
  const audio = useAudio()
  const [, uiStore] = useUi()
  const take = audio.take(takeId)
  if (!take) {
    return (
      <SheetScreen title="Move" onClose={() => nav.goBack()}>
        <T t="body" color={p.quiet}>This recording isn’t here any more.</T>
      </SheetScreen>
    )
  }
  // a free clip has no line: it moves on the file's clock
  const free = take.free
  const off = free ? free.at : take.offset ?? 0
  const move = (to: number) => {
    const v = Math.max(free ? 0 : -5, Math.round(to * 10) / 10)
    const undo = free ? audio.setFreePlace(take.id, v) : audio.setPlacement(take.id, v)
    if (undo) uiStore.toast(free ? `Free clip moved to ${fmtClock(v)}.` : `Moved to ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} s in its line.`, undo)
  }
  return (
    <SheetScreen title={`Move ${take.name}`} sub={free ? `A free clip at ${fmtClock(off)}` : `Starts ${off >= 0 ? '+' : '−'}${Math.abs(off).toFixed(1)} s from its line’s start`} onClose={() => nav.goBack()}>
      <View layout={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
        <AudioButton label="−0.5 s" onPress={() => move(off - 0.5)} layout={{ flex: 1 }} />
        <AudioButton label="−0.1 s" onPress={() => move(off - 0.1)} layout={{ flex: 1 }} />
        <AudioButton label="+0.1 s" onPress={() => move(off + 0.1)} layout={{ flex: 1 }} />
        <AudioButton label="+0.5 s" onPress={() => move(off + 0.5)} layout={{ flex: 1 }} />
      </View>
      {free ? null : <AudioButton label="Back to the start of its line" icon="arrow-left" tone="plum" isDisabled={off === 0} onPress={() => move(0)} layout={{ marginTop: 12 }} />}
      <Hint>Moving keeps the recording’s sound, so its approvals stay.</Hint>
    </SheetScreen>
  )
}
