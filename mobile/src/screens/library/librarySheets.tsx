'use no memo'
// The Library's sheets (area 7): the filters (m-lib-filter), a recording's ⋯ (m-lib-clipmenu), Rename, Place on a
// line (m-lib-place), the question on a line that plays an approved take (m-lib-ask), a voice (m-lib-voice), Add
// (m-lib-add), Record into the Library (m-lib-record) and, from a line's Takes, From the Library (m-lib-picker).
// Making speech and making voices run on the server's voice service, which phones don't have yet: those rows keep
// their places and say so (Elsewhere notes), so nothing is hidden.

import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { clock as clockWords, lengthLimitSec, sizeWords } from '../../data/audio'
import { lineRef, type Line } from '../../data/types'
import { useAudio, useProject, useUi } from '../../app/state'
import { useNav, useParams, type Nav } from '../../app/routes'
import { Group, GroupLabel, Hint, Row, SheetScreen } from '../../ui/sheet'
import { Icon } from '../../ui/Icon'
import { Input } from '../../ui/Input'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { audio as nativeAudio, filePeaks, usePlayback } from '../../native/audio'
import { BigRecordButton, PlayCircle } from '../audio/parts'
import { useRecorder } from '../audio/useRecorder'
import { KIND_WORDS, libraryFilters, PLACED_WORDS, playLibrary, shortDate, usedWords, type KindFilter, type PlacedFilter } from './LibraryScreen'

const SERVER_VOICES = 'Making speech and making voices run on Aquilla’s voice service, which isn’t on phones yet. The Library keeps this row so its place doesn’t move.'

function Radio({ on }: { on: boolean }) {
  const p = usePalette()
  return <View style={{ borderColor: on ? p.blue : p.quiet, cornerRadius: 12 }} layout={{ width: 24, height: 24, borderWidth: on ? 7 : 2 }} />
}

export function LibFilterSheet() {
  const nav = useNav()
  const { which } = useParams('LibFilter')
  const f = useSyncExternalStore(libraryFilters.subscribe, libraryFilters.get)
  if (which === 'kind') {
    return (
      <SheetScreen title="Show" onClose={() => nav.goBack()}>
        <View layout={{ height: 6 }} />
        <Group>
          {(Object.keys(KIND_WORDS) as KindFilter[]).map((k) => (
            <Row key={k} label={KIND_WORDS[k]} trailing={<Radio on={f.kind === k} />} onPress={() => { libraryFilters.set({ kind: k }); nav.goBack() }} />
          ))}
        </Group>
      </SheetScreen>
    )
  }
  return (
    <SheetScreen title="Recordings" onClose={() => nav.goBack()}>
      <View layout={{ height: 6 }} />
      <Group>
        {(Object.keys(PLACED_WORDS) as PlacedFilter[]).map((k) => (
          <Row key={k} label={PLACED_WORDS[k]} trailing={<Radio on={f.placed === k} />} onPress={() => { libraryFilters.set({ placed: k }); nav.goBack() }} />
        ))}
      </Group>
    </SheetScreen>
  )
}

/** A recording's ⋯: Play, Place on a line, Rename, where it is used, Delete from the Library. */
export function LibClipSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [, uiStore] = useUi()
  const playback = usePlayback()
  const { id } = useParams('LibClip')
  const r = audio.libraryRecording(id)
  if (!r) return <SheetScreen title="Recording" onClose={() => nav.goBack()}><Hint>This recording isn’t in the Library any more.</Hint></SheetScreen>
  const playing = playback.key === `lib|${r.id}` && playback.isPlaying
  const uses = audio.usesOf(r.id)
  return (
    <SheetScreen title={r.name} sub={`${store.person(r.by)?.name ?? r.by}, ${shortDate(r.at)}`} onClose={() => nav.goBack()}>
      <View layout={{ height: 6 }} />
      <Group>
        <Row tint={p.plum} icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} right={`${r.durationSec.toFixed(1)} s`} onPress={() => playLibrary(audio, r, playing)} />
        {audio.canRecord ? <Row tint={p.plum} icon="map-pin" label="Place on a line" sub="A person approves it there" onPress={() => nav.navigate('LibPlace', { id: r.id })} /> : <Row icon="map-pin" label="Place on a line" disabledWhy="Placing a recording on a line is for Contributors and up." />}
        {audio.canRecord ? <Row tint={p.blue} icon="pencil" label="Rename" onPress={() => nav.navigate('LibRename', { id: r.id })} /> : null}
      </Group>
      <GroupLabel>Where it is used</GroupLabel>
      <Group>
        {uses.length === 0 ? (
          <Row label="Not on a line yet." />
        ) : (
          uses.map((t) => {
            const l = store.line(t.lineId)
            const ch = l ? store.chapter(l.chapterId) : undefined
            return <Row key={t.id} tint={p.plum} icon="audio-lines" label={l && ch ? lineRef(ch, l) : 'A line'} sub={`${audio.playing(t.lineId)?.id === t.id ? 'Plays there' : 'Another take there'}${audio.isApproved(t) ? ', approved' : ', needs approving'}`} onPress={() => { nav.goBack(); nav.navigate('Listen', { lineId: t.lineId }) }} />
          })
        )}
      </Group>
      <View layout={{ height: 10 }} />
      {audio.canRecord ? (
        <Group>
          <Row
            tone="danger"
            icon="trash-2"
            label="Delete from the Library"
            sub={uses.length ? 'Lines keep their takes' : undefined}
            onPress={() => {
              const undo = audio.deleteFromLibrary(r.id)
              nav.goBack()
              if (undo) uiStore.toast(`${r.name} deleted from the Library.`, undo)
            }}
          />
        </Group>
      ) : null}
    </SheetScreen>
  )
}

export function LibRenameSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const { id } = useParams('LibRename')
  const r = audio.libraryRecording(id)
  const [name, setName] = useState(r?.name ?? '')
  if (!r) return null
  const save = () => {
    audio.renameLibrary(r.id, name)
    nav.goBack()
  }
  return (
    <SheetScreen title="Rename" sub={r.name} onClose={() => nav.goBack()} pinned={<PinnedButton label="Save" onPress={save} isDisabled={!name.trim() || name.trim() === r.name} />}>
      <NameField value={r.name} onChange={setName} />
      <Hint>{`The name shows in the Library and on takes placed from now on.`}</Hint>
    </SheetScreen>
  )
}

function NameField({ value, onChange, label = 'Name' }: { value: string; onChange: (v: string) => void; label?: string }) {
  const p = usePalette()
  return (
    <View layout={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 6 }}>
      <T t="groupLabel" color={p.quiet} layout={{ paddingBottom: 7, paddingHorizontal: 6 }}>{label}</T>
      <View style={{ background: p.paper, cornerRadius: 16, borderColor: p.line }} layout={{ height: 54, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 14 }}>
        <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} defaultValue={value} placeholder="A name" onTextChanged={(c) => onChange(c.text)} layout={{ height: 48 }} />
      </View>
    </View>
  )
}

function PinnedButton({ label, onPress, isDisabled, tone = 'blue' }: { label: string; onPress: () => void; isDisabled?: boolean; tone?: 'blue' | 'plum' }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} isDisabled={isDisabled} style={{ background: tone === 'plum' ? p.plum : p.blue, cornerRadius: 18, opacity: isDisabled ? 0.45 : 1 }} layout={{ flex: 1, height: 56, alignItems: 'center', justifyContent: 'center' }}>
      <T t="button" color="#FFFFFF">{label}</T>
    </Pressable>
  )
}

/** What plays on a line now, in words: "Plays now: Take 1 by bob, approved". */
function playsNow(audio: ReturnType<typeof useAudio>, store: ReturnType<typeof useProject>, lineId: string): { words: string; approved: boolean } {
  const t = audio.playing(lineId)
  if (!t) return { words: 'Nothing recorded yet', approved: false }
  const ok = audio.isApproved(t)
  return { words: `Plays now: ${t.name} by ${t.by === 'ai' ? 'an AI voice' : store.person(t.by)?.name ?? t.by}${ok ? ', approved' : ''}`, approved: ok }
}

/** Places it, or asks first when the line plays an approved take (m-lib-ask). Shared by Place and the picker. */
function placeOrAsk(nav: Nav, audio: ReturnType<typeof useAudio>, store: ReturnType<typeof useProject>, ui: ReturnType<typeof useUi>[1], id: string, lineId: string) {
  const t = audio.playing(lineId)
  if (t && audio.isApproved(t)) {
    nav.goBack()
    nav.navigate('LibAsk', { id, lineId })
    return
  }
  const r = audio.placeFromLibrary(id, lineId, true)
  nav.goBack()
  if (r) placedToast(nav, store, ui, lineId)
}

/** "On Psalms 1:3. Approve it there to count. · Go to line" (the take's own ⋯ there can delete it again). */
function placedToast(nav: Nav, store: ReturnType<typeof useProject>, ui: ReturnType<typeof useUi>[1], lineId: string, added = false) {
  const l = store.line(lineId)
  const ch = l ? store.chapter(l.chapterId) : undefined
  const ref = l && ch ? lineRef(ch, l) : 'the line'
  ui.toast(added ? `Added to ${ref} as another take.` : `On ${ref}. Approve it there to count.`, { label: 'Go to line', run: () => nav.navigate('Listen', { lineId }) })
}

/** Place on a line (m-lib-place): find a verse or words, or jump to a chapter; each line says what plays now. */
export function LibPlaceSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const { id } = useParams('LibPlace')
  const r = audio.libraryRecording(id)
  const file = store.file(ui.fileId)
  const [chapterId, setChapterId] = useState(ui.chapterId)
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const chapter = store.chapter(chapterId)
  const lines: Line[] = useMemo(() => {
    if (!file) return []
    if (q) {
      // "1:3", "2:6" or words from either language, across the whole file (the first 40)
      const out: Line[] = []
      for (const cid of file.chapterIds) {
        const ch = store.chapter(cid)
        for (const l of store.chapterLines(cid)) {
          if (l.kind !== 'verse') continue
          const ref = ch ? `${ch.number}:${l.verse}` : ''
          if (ref === q || ref.startsWith(q + ' ') || `${l.source} ${l.target}`.toLowerCase().includes(q)) out.push(l)
          if (out.length >= 40) return out
        }
      }
      return out
    }
    return store.chapterLines(chapterId).filter((l) => l.kind === 'verse')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, chapterId, file])
  if (!r || !file) return null
  return (
    <SheetScreen title="Place on a line" sub={r.name} onClose={() => nav.goBack()}>
      <View style={{ background: p.paper, cornerRadius: 17 }} layout={{ marginHorizontal: 14, height: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
        <Icon name="search" size={20} color={p.quiet} />
        <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} placeholder="Find a verse or words" onTextChanged={(c) => setQuery(c.text)} layout={{ flex: 1, height: 46 }} />
      </View>
      {q ? null : (
        <Pressable onPress={() => setPicking((x) => !x)} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 44, paddingHorizontal: 20, marginTop: 4 }}>
          <T t="rowRightStrong" color={p.blue}>{`${file.book} · ${file.targetLanguage} Bible`}</T>
          <Icon name={picking ? 'chevron-up' : 'chevron-down'} size={17} color={p.blue} />
        </Pressable>
      )}
      {picking && !q ? (
        <Group>
          {file.chapterIds.map((cid) => {
            const ch = store.chapter(cid)
            return <Row key={cid} label={ch?.title ?? cid} rightIcon={cid === chapterId ? 'check' : undefined} onPress={() => { setChapterId(cid); setPicking(false) }} />
          })}
        </Group>
      ) : null}
      <GroupLabel>{q ? `${lines.length === 40 ? 'The first 40' : lines.length} ${lines.length === 1 ? 'line' : 'lines'}` : chapter?.title ?? ''}</GroupLabel>
      <Group>
        {lines.map((l) => {
          const ch = store.chapter(l.chapterId)
          const now = playsNow(audio, store, l.id)
          return (
            <Pressable key={l.id} onPress={() => placeOrAsk(nav, audio, store, uiStore, r.id, l.id)} pressedScale={0.99} layout={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10 }}>
              <Icon name="audio-lines" size={22} color={p.plum} />
              <View layout={{ flex: 1, minWidth: 0 }}>
                <T t="row" color={p.ink}>{ch ? lineRef(ch, l) : ''}</T>
                <T t="rowSub" color={p.slate} numberOfLines={2}>{l.target || l.source}</T>
                <T t="rowSub" color={now.words.startsWith('Nothing') ? p.quiet : p.plum} numberOfLines={1}>{now.words}</T>
              </View>
            </Pressable>
          )
        })}
      </Group>
      {lines.length === 0 ? <Hint>No line matches. Try a verse like 1:3, or a word.</Hint> : null}
    </SheetScreen>
  )
}

/** A line that already plays an approved take (m-lib-ask): add beside it first, or make it the one that plays. */
export function LibAskSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [, uiStore] = useUi()
  const { id, lineId } = useParams('LibAsk')
  const l = store.line(lineId)
  const ch = l ? store.chapter(l.chapterId) : undefined
  const ref = l && ch ? lineRef(ch, l) : 'This line'
  const place = (plays: boolean) => {
    const r = audio.placeFromLibrary(id, lineId, plays)
    nav.goBack()
    if (r) placedToast(nav, store, uiStore, lineId, !plays)
  }
  return (
    <SheetScreen title={`${ref} already has an approved take`} sub={playsNow(audio, store, lineId).words} onClose={() => nav.goBack()}>
      <View layout={{ height: 6 }} />
      <Group>
        <Row icon="plus" label="Add it as another take" sub="The approved take keeps playing; switch later in the line’s takes" onPress={() => place(false)} />
        <Row icon="play" label="Make it the one that plays" sub="It needs approving on the line before it counts" onPress={() => place(true)} />
      </Group>
      <InfoLine text="Nothing approved is removed." more="The approved take stays on the line either way. Approvals belong to a line, so a Library recording is approved where it is placed, never in the Library." />
    </SheetScreen>
  )
}

function InfoLine({ text, more }: { text: string; more: string }) {
  const p = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <View layout={{ paddingHorizontal: 22, paddingTop: 10 }}>
      <Pressable onPress={() => setOpen((o) => !o)} layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 }}>
        <T t="hint" color={p.quiet}>{text}</T>
        <Icon name="info" size={17} color={p.quiet} />
      </Pressable>
      {open ? <T t="hint" color={p.slate}>{more}</T> : null}
    </View>
  )
}

/** A voice (m-lib-voice): always named an AI voice, with whose recordings made it. */
export function LibVoiceSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [, uiStore] = useUi()
  const playback = usePlayback()
  const { id } = useParams('LibVoice')
  const v = audio.library.voices.find((x) => x.id === id)
  if (!v) return <SheetScreen title="Voice" onClose={() => nav.goBack()}><Hint>This voice isn’t in the Library any more.</Hint></SheetScreen>
  const from = v.from ? store.person(v.from)?.name ?? v.from : undefined
  const lines = audio.voiceLines(v.id)
  const playing = playback.key === `lib|${v.id}` && playback.isPlaying
  const later = (title: string) => () => nav.navigate('Elsewhere', { title, text: SERVER_VOICES })
  return (
    <SheetScreen title={v.name} sub={`${from ? `AI voice, from ${from}` : 'AI voice'}${v.role ? ` · ${v.role}` : ''}`} onClose={() => nav.goBack()}>
      <View layout={{ height: 6 }} />
      <Group>
        <Row tint={p.plum} icon={playing ? 'pause' : 'play'} label={playing ? 'Pause the sample' : 'Hear a sample'} onPress={() => v.sample && playLibrary(audio, { id: v.id, file: v.sample, durationSec: 0, name: `${v.name} sample` }, playing)} />
        <Row tint={p.blue} icon="audio-lines" label="Lines it speaks" right={lines.length ? `${lines.length}` : 'None yet'} />
        <Row tint={p.violet} icon="sparkles" label="Speak lines with this voice" rightIcon="chevron-right" onPress={later('Speak lines with this voice')} />
      </Group>
      <GroupLabel>How it sounds</GroupLabel>
      <Group>
        <Row label="Speed" right={v.speed} rightIcon="chevron-right" onPress={later('Speed')} />
        <Row label="Delivery" right={v.delivery} rightIcon="chevron-right" onPress={later('Delivery')} />
        <Row label="Audio quality" right={v.quality} rightIcon="chevron-right" onPress={later('Audio quality')} />
        <Row label="Language" right={v.language} />
        <Row label="Made with" sub={from ? `${from}’s recordings` : v.description} />
      </Group>
      <GroupLabel>Voice</GroupLabel>
      <Group>
        <Row tint={p.blue} icon="pencil" label="Edit the description" sub={v.description} rightIcon="chevron-right" onPress={later('Edit the description')} />
        {audio.canRecord ? (
          <Row
            tone="danger"
            icon="trash-2"
            label="Delete voice"
            sub="Lines keep the recordings it made"
            onPress={() => {
              const undo = audio.deleteVoice(v.id)
              nav.goBack()
              if (undo) uiStore.toast(`${v.name} deleted.`, undo)
            }}
          />
        ) : null}
      </Group>
    </SheetScreen>
  )
}

/** Add to the Library (m-lib-add): a recording (record now, or a file from this phone) or a voice. */
export function LibAddSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const [, uiStore] = useUi()
  const later = (title: string) => () => nav.navigate('Elsewhere', { title, text: SERVER_VOICES })
  const fromPhone = async () => {
    const a = nativeAudio()
    if (!a) return
    try {
      const path = await a.pickAudioFile()
      if (!path) return
      const durationSec = await a.duration(path)
      const peaks = (await filePeaks(path, 120)) ?? []
      const sizeBytes = a.fileSize(path)
      const name = path.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'Recording'
      const r = audio.addToLibrary({ file: path, format: path.endsWith('.wav') ? 'wav' : 'm4a', durationSec, sizeBytes, peaks }, name)
      nav.goBack()
      if (r) uiStore.toast(`Added to the Library · ${sizeWords(sizeBytes)}. It sends when online.`, r.undo)
    } catch {
      uiStore.toast('That file couldn’t be read as audio.')
    }
  }
  return (
    <SheetScreen title="Add to the Library" onClose={() => nav.goBack()}>
      <GroupLabel>A recording</GroupLabel>
      <Group>
        <Row tint={p.plum} icon="mic" label="Record now" sub="Place it on a line later" rightIcon="chevron-right" onPress={() => { nav.goBack(); nav.navigate('LibRecord') }} />
        <Row tint={p.plum} icon="upload" label="From this phone" sub="An audio file; it says its size" onPress={() => void fromPhone()} />
      </Group>
      <InfoLine text="Takes can come from a line too." more="A take’s ⋯ on a line has Keep in the Library." />
      <GroupLabel>A voice</GroupLabel>
      <Group>
        <Row tint={p.violet} icon="sparkles" label="New AI voice" sub="Describe it, or pick a ready-made one" rightIcon="chevron-right" onPress={later('New AI voice')} />
        <Row tint={p.violet} icon="sparkles" label="Copy a voice from a recording" rightIcon="chevron-right" onPress={later('Copy a voice from a recording')} />
        <Row tint={p.violet} icon="sparkles" label="Train from a speaker’s takes" rightIcon="chevron-right" onPress={later('Train from a speaker’s takes')} />
      </Group>
    </SheetScreen>
  )
}

/** Record into the Library (m-lib-record): a name, the time with a bar to the length limit, one big button. */
export function LibRecordSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const [, uiStore] = useUi()
  const now = new Date()
  const savedId = useRef<string | undefined>(undefined)
  const [name, setName] = useState(`Recording, ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`)
  const R = useRecorder(
    audio.settings,
    (rec) => {
      if (savedId.current) return // the second call: a sharper waveform, not needed in the Library list
      const r = audio.addToLibrary(rec, name)
      if (r) {
        savedId.current = r.recording.id
        nav.goBack()
        uiStore.toast(`${r.recording.name} kept in the Library · ${rec.durationSec.toFixed(1)} s.`, r.undo)
      }
    },
    (minutes) => uiStore.toast(`A recording stops by itself at ${minutes} minutes. This one was kept.`),
  )
  const limit = lengthLimitSec(audio.settings.wav)
  const words = R.problem ? 'The microphone didn’t start. Try again, or use the recorder from a line.' : R.phase === 'rec' ? 'Recording. Tap to stop.' : R.phase === 'count' ? 'Get ready…' : R.phase === 'saving' ? 'Keeping it…' : 'Tap to record.'
  return (
    <SheetScreen title="Record into the Library" sub="Kept in the organization’s Library" onClose={() => nav.goBack()}>
      <NameField value={name} onChange={(v) => setName(v)} />
      <View layout={{ alignItems: 'center', paddingTop: 14, gap: 12 }}>
        <T t="mediaTime" color={p.ink}>{clockWords(R.elapsed)}</T>
        <View style={{ background: p.track, cornerRadius: 4 }} layout={{ width: 220, height: 8 }}>
          <View style={{ background: p.plum, cornerRadius: 4 }} layout={{ width: Math.max(8, Math.min(1, R.phase === 'rec' ? Math.max(0.03, R.live.at(-1) ?? 0) : 0) * 220), height: 8 }} />
        </View>
        <BigRecordButton mode={R.phase === 'rec' ? 'stop' : R.phase === 'count' ? 'count' : 'record'} count={R.count} isDisabled={!audio.canRecord || R.phase === 'saving'} onPress={() => (R.phase === 'rec' ? void R.stop() : R.phase === 'count' ? R.cancelCount() : void R.start())} />
        <T t="hint" color={p.quiet} align="center" layout={{ paddingHorizontal: 30 }}>{words}</T>
        <T t="small" color={p.quiet} align="center" layout={{ paddingHorizontal: 24 }}>{`Up to ${limit / 60} minutes. Saved on this phone first; it sends when online.`}</T>
      </View>
    </SheetScreen>
  )
}

/** From the Library (m-lib-picker), opened from a line's Takes: pull a recording onto this line. */
export function LibPickerSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [, uiStore] = useUi()
  const playback = usePlayback()
  const { lineId } = useParams('LibPicker')
  const [query, setQuery] = useState('')
  const l = store.line(lineId)
  const ch = l ? store.chapter(l.chapterId) : undefined
  const q = query.trim().toLowerCase()
  const list = audio.library.recordings.filter((r) => !q || `${r.name} ${store.person(r.by)?.name ?? r.by}`.toLowerCase().includes(q))
  return (
    <SheetScreen title="From the Library" sub={l && ch ? `Onto ${lineRef(ch, l)}` : undefined} onClose={() => nav.goBack()}>
      <View style={{ background: p.paper, cornerRadius: 17 }} layout={{ marginHorizontal: 14, marginBottom: 10, height: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
        <Icon name="search" size={20} color={p.quiet} />
        <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} placeholder="Find a recording" onTextChanged={(c) => setQuery(c.text)} layout={{ flex: 1, height: 46 }} />
      </View>
      <Group>
        {list.map((r) => {
          const playing = playback.key === `lib|${r.id}` && playback.isPlaying
          const used = usedWords(audio, store, r.id)
          return (
            <View key={r.id} layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
              <PlayCircle soft size={42} isPlaying={playing} onPress={() => playLibrary(audio, r, playing)} />
              <View layout={{ flex: 1, minWidth: 0 }}>
                <T t="row" color={p.ink} numberOfLines={2}>{r.name}</T>
                <T t="rowSub" color={p.quiet} numberOfLines={1}>{`${store.person(r.by)?.name ?? r.by} · ${r.durationSec.toFixed(1)} s${used ? ` · on ${used}` : ''}`}</T>
              </View>
              <Pressable onPress={() => placeOrAsk(nav, audio, store, uiStore, r.id, lineId)} isDisabled={!audio.canRecord} layout={{ height: 44, paddingHorizontal: 8, justifyContent: 'center' }}>
                <T t="rowRightStrong" color={audio.canRecord ? p.blue : p.quiet}>Add</T>
              </Pressable>
            </View>
          )
        })}
      </Group>
      {list.length === 0 ? <Hint>{q ? 'No recording matches.' : 'The Library has no recordings yet.'}</Hint> : null}
    </SheetScreen>
  )
}

