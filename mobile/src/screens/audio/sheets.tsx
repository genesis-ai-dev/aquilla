'use no memo'
// Area 5's sheets (mock-ups m-record-takes, m-take-menu, m-take-menu-more, m-record-settings, m-record-track):
// the takes on a line, one take's ⋯, Recording settings and which track a new take goes on. Native bottom sheets,
// built from the same rounded groups as area 3's sheets.

import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { playEdits, playedLength, type Countdown, type Take } from '../../data/audio'
import { lineRef } from '../../data/types'
import { useApp, useAudio, useProject } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Group, GroupLabel, Hint, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { Pressable, Segmented } from '../../ui/parts'
import { Icon } from '../../ui/Icon'
import { T } from '../../ui/T'
import { player, usePlayback } from '../../native/audio'
import { AudioButton, PlayCircle, Wave } from './parts'

function shortDate(at: number) {
  return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).replace(/(\d+) (\w+)/, '$2 $1')
}

function usePlayTake() {
  const audio = useAudio()
  const playback = usePlayback()
  return (take: Take) => {
    const key = `take|${take.id}`
    const isPlaying = playback.key === key && playback.isPlaying
    const toggle = () => {
      const source = audio.source(take)
      if (isPlaying) player.pause()
      else if (source) void player.play({ key, source, from: take.trim[0], to: take.trim[1], label: take.name, edits: playEdits(take) })
    }
    return { isPlaying, toggle, progress: playback.key === key ? (playback.position - take.trim[0]) / Math.max(0.01, take.trim[1] - take.trim[0]) : -1 }
  }
}

/** Approve / Mine / Approved on a take row: plum outline, the audio colour (q206). */
function ApproveButton({ take }: { take: Take }) {
  const p = usePalette()
  const audio = useAudio()
  const { ui } = useApp()
  const mine = audio.approvedByMe(take)
  if (!audio.canApprove) return null
  return (
    <Pressable
      onPress={() => {
        const why = mine ? undefined : audio.whyNotApprove(take)
        if (why) return ui.toast(why)
        audio.setApproved(take.id, !mine)
        ui.toast(mine ? 'Your approval is taken back.' : `${take.name} approved.`)
      }}
      style={{ background: mine ? p.plum : undefined, borderColor: p.plum, cornerRadius: 14 }}
      layout={{ borderWidth: 2, height: 42, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 }}
    >
      {mine ? <Icon name="check" size={16} color="#FFFFFF" /> : null}
      <T t="metaStrong" color={mine ? '#FFFFFF' : p.plum}>{mine ? 'Mine' : 'Approve'}</T>
    </Pressable>
  )
}

function TakeCard({ take, plays }: { take: Take; plays: boolean }) {
  const p = usePalette()
  const audio = useAudio()
  const store = useProject()
  const nav = useNav()
  const play = usePlayTake()(take)
  const approved = audio.isApproved(take)
  const who = take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)
  const line = store.line(take.lineId)
  const textChanged = take.textWhenRecorded !== undefined && line && take.textWhenRecorded !== line.target
  const send = audio.sendState(take.id)
  return (
    <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 10, padding: 14, gap: 8 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <PlayCircle soft size={46} isPlaying={play.isPlaying} onPress={play.toggle} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <T t="rowStrong" color={p.ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{take.name}</T>
            {plays ? <T t="metaStrong" color={p.plum} numberOfLines={1} layout={{ flexShrink: 0 }}>{"· plays\u200A"}</T> : null}
          </View>
          <T t="rowSub" color={p.quiet} numberOfLines={1}>
            {`${who} · ${shortDate(take.at)} · ${playedLength(take).toFixed(1)} s${send === 'sent' ? '' : send === 'sending' ? ' · sending…' : send === 'refused' ? ' · not sent' : ' · saved on this phone'}`}
          </T>
        </View>
        <Pressable onPress={() => nav.navigate('TakeMenu', { takeId: take.id })} layout={{ width: 44, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="ellipsis" size={22} color={p.quiet} />
        </Pressable>
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 58 }}>
        <T t="metaStrong" color={approved ? p.plum : p.amber} layout={{ flex: 1 }}>
          {approved ? `Approved by ${take.approvals.map((a) => store.person(a.by)?.name ?? a.by).join(', ')}` : 'Not approved yet'}
        </T>
        <ApproveButton take={take} />
      </View>
      {take.refused ? (
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 58 }}>
          <Icon name="circle-alert" size={15} color={p.red} />
          <T t="small" color={p.red} layout={{ flex: 1 }}>{`The server refused it: ${take.refused} It stays on this phone.`}</T>
          <Pressable onPress={() => audio.sendAgain(take.id)} layout={{ height: 36, justifyContent: 'center', paddingHorizontal: 6 }}>
            <T t="metaStrong" color={p.blue}>Send again</T>
          </Pressable>
        </View>
      ) : null}
      {textChanged ? (
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 58 }}>
          <Icon name="triangle-alert" size={15} color={p.amber} />
          <T t="small" color={p.amber}>Text changed since this was recorded</T>
        </View>
      ) : null}
    </View>
  )
}

/** "Takes for Psalms 1:3" (m-record-takes): every take, grouped by track, each with play, Approve and ⋯. */
export function TakesSheet() {
  const p = usePalette()
  const nav = useNav()
  const store = useProject()
  const audio = useAudio()
  const { lineId } = useParams('Takes')
  const line = store.line(lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const file = store.file(chapter.fileId)
  const takes = audio.takes(line.id)
  const plays = audio.playing(line.id)?.id
  const tracks = audio.tracks.filter((t) => takes.some((x) => x.track === t.id))
  return (
    <SheetScreen
      title={`Takes for ${lineRef(chapter, line)}`}
      sub={takes.length ? `${takes.length} take${takes.length > 1 ? 's' : ''}; the one marked “plays” is heard` : 'No takes yet'}
      onClose={() => nav.goBack()}
      pinned={
        audio.canRecord ? (
          <>
            <AudioButton tone="plum" icon="mic" label="New take" onPress={() => nav.goBack()} layout={{ flex: 1.6 }} />
            <AudioButton icon="upload" label="Upload" onPress={() => nav.goBack()} />
          </>
        ) : undefined
      }
    >
      {tracks.map((t) => (
        <View key={t.id}>
          <GroupLabel>{t.id === 'main' ? `Main track · ${file.targetLanguage} recordings` : t.name}</GroupLabel>
          {takes.filter((x) => x.track === t.id).map((x) => <TakeCard key={x.id} take={x} plays={x.id === plays} />)}
        </View>
      ))}
      {takes.length === 0 ? <Hint icon="mic">Record the line, or upload a recording, and it shows here.</Hint> : null}
      <Group>
        <Row tint={p.plum} icon="book-marked" label="From the Library" sub="Add a kept recording to this line" onPress={() => nav.navigate('LibPicker', { lineId })} />
      </Group>
    </SheetScreen>
  )
}

/** One take's ⋯ (m-take-menu, m-take-menu-more). */
export function TakeMenuSheet() {
  const p = usePalette()
  const nav = useNav()
  const store = useProject()
  const audio = useAudio()
  const { ui } = useApp()
  const { takeId } = useParams('TakeMenu')
  const take = audio.take(takeId)
  const [renaming, setRenaming] = useState(false)
  const play = usePlayTake()(take ?? ({ id: '', trim: [0, 0] } as unknown as Take))
  if (!take) return null
  const who = take.by === 'ai' ? 'AI voice' : (store.person(take.by)?.name ?? take.by)
  const plays = audio.playing(take.lineId)?.id === take.id
  const later = (title: string) => () => nav.navigate('Elsewhere', { title, text: `${title} runs on the server and comes with the AI and Voices work. It is listed here so its place doesn’t move.` })
  return (
    <SheetScreen title={take.name} sub={`${who} · ${shortDate(take.at)} · ${playedLength(take).toFixed(1)} s`} onClose={() => nav.goBack()}>
      <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 4, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <PlayCircle soft size={46} isPlaying={play.isPlaying} onPress={play.toggle} />
        <Wave levels={take.peaks} bars={44} height={38} progress={play.progress} layout={{ flex: 1 }} />
      </View>
      <Group>
        <Row tint={p.plum} icon="mic" label={`Recorded by ${who}`} sub={`${shortDate(take.at)} · version ${take.version ?? 1}`} />
      </Group>
      <GroupLabel>This take</GroupLabel>
      <Group>
        {audio.canRecord ? (
          <Row tint={p.plum} icon="check" label={plays ? 'This take plays' : 'Use this take'} sub={plays ? 'It is the one heard for the line' : 'Make it the one that plays'} onPress={plays ? undefined : () => { const u = audio.choose(take.id); nav.goBack(); if (u) ui.toast(`${take.name} plays for the line now.`, { label: 'Undo', run: u.run }) }} />
        ) : null}
        {audio.canApprove ? (
          <Row tint={p.plum} icon="check-check" label={audio.approvedByMe(take) ? 'Take back my approval' : 'Approve'} onPress={() => { const why = audio.approvedByMe(take) ? undefined : audio.whyNotApprove(take); if (why) ui.toast(why); else audio.setApproved(take.id, !audio.approvedByMe(take)); nav.goBack() }} />
        ) : null}
        <Row tint={p.plum} icon="scissors" label="Trim, cut and volume" sub={audio.canRecord ? 'Edit this take' : 'Listen only'} onPress={() => nav.navigate('Station', { takeId: take.id })} />
        {audio.canRecord ? <Row tint={p.plum} icon="pencil" label="Rename" onPress={() => setRenaming(!renaming)} /> : null}
      </Group>
      {renaming ? <RenameBox take={take} onDone={() => setRenaming(false)} /> : null}
      <GroupLabel>Does it say the text?</GroupLabel>
      <Group>
        <Row tint={p.plum} icon="text-quote" label="Not checked yet" sub="Each kept take is checked against the text once it reaches the server" />
      </Group>
      {audio.canRecord ? (
        <>
          <GroupLabel>More</GroupLabel>
          <Group>
            <Row tint={p.plum} icon="sparkles" label="Make the AI voice again" onPress={later('Making the AI voice again')} />
            <Row tint={p.plum} icon="wand-sparkles" label="Change into another voice" onPress={later('Changing the voice')} />
            <Row tint={p.plum} icon="audio-lines" label="Remove background noise" sub="Adds a cleaned copy; the original stays" onPress={later('Removing noise')} />
            <Row
              tint={p.plum}
              icon="book-marked"
              label="Keep in the Library"
              sub="A copy anyone can place on a line later"
              onPress={() => {
                const r = audio.addToLibrary({ file: take.file, url: take.url, format: take.format, durationSec: take.durationSec, sizeBytes: take.sizeBytes, peaks: take.peaks }, take.name)
                if (r) {
                  nav.goBack()
                  ui.toast(`${take.name} kept in the Library.`, { label: 'Undo', run: r.undo.run })
                }
              }}
            />
            {take.by !== 'ai' ? <Row tint={p.plum} icon="user-check" label="Train a voice from this" onPress={later('Training a voice')} /> : null}
            <Row tint={p.plum} icon="trash-2" tone="danger" label="Delete take" onPress={() => { const u = audio.remove(take.id); nav.goBack(); if (u) ui.toast(`${take.name} deleted.`, { label: 'Undo', run: u.run }) }} />
          </Group>
        </>
      ) : null}
    </SheetScreen>
  )
}

function RenameBox({ take, onDone }: { take: Take; onDone: () => void }) {
  const p = usePalette()
  const audio = useAudio()
  const names = ['Take ' + (audio.takes(take.lineId).length + 1), 'Slower', 'Clearer', 'Best so far']
  // Quick names: the phone's keyboard field lives in ui/Input; a free-text rename can reuse it later
  return (
    <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginTop: 8, padding: 12, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {names.map((n) => (
        <Pressable key={n} onPress={() => { audio.rename(take.id, n); onDone() }} style={{ background: p.chip, cornerRadius: 12 }} layout={{ height: 40, paddingHorizontal: 12, justifyContent: 'center' }}>
          <T t="metaStrong" color={p.ink}>{n}</T>
        </Pressable>
      ))}
    </View>
  )
}

/** Recording settings (m-record-settings). */
export function RecordSettingsSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const { ui, session } = useApp()
  const { locked } = useParams('RecordSettings')
  const s = audio.settings
  const set = audio.setSettings.bind(audio)
  return (
    <SheetScreen title="Recording settings" sub={session.isSignedIn && session.server.kind === 'http' ? 'Yours, on every device' : 'Yours, on this phone'} onClose={() => nav.goBack()}>
      <Group>
        <View>
          <Row tint={p.plum} icon="timer" label="Countdown" sub="3, 2, 1 before it records" />
          <Segmented<Countdown>
            options={[{ key: 'off', label: 'Off' }, { key: 'fast', label: 'Fast' }, { key: 'normal', label: 'Normal' }, { key: 'slow', label: 'Slow' }]}
            value={s.countdown}
            onChange={(v) => set({ countdown: v })}
            layout={{ marginLeft: 52, marginRight: 16, marginBottom: 12 }}
          />
        </View>
        <SwitchRow tint={p.plum} icon="bell" label="Beep on each number" sub={s.countdown === 'off' ? 'Countdown is off' : 'A soft tick'} value={s.countBeep} onChange={(v) => set({ countBeep: v })} />
        <SwitchRow tint={p.plum} icon="arrow-right-to-line" label="Next line after Keep" sub="Line by line through a chapter" value={s.nextAfterKeep} onChange={(v) => set({ nextAfterKeep: v })} />
        <SwitchRow
          icon="headphones"
          label="Full quality (WAV)"
          sub={locked ? 'Locked while a take waits to be kept' : s.wav ? '5.6 MB a minute, up to 15 min' : 'Off: 0.5 MB a minute, up to 30 min'}
          info="Compressed recordings sound the same for speech and send faster on a weak connection. Turn this on if your team needs WAV files (16-bit, 48 kHz, mono)."
          value={s.wav}
          onChange={(v) => (locked ? ui.toast('Keep or retake the take first.') : set({ wav: v }))}
        />
      </Group>
      {/* Dec 12 (Sam's note #7): one line each, worded like the laptop, under a heading that says why it's locked.
          Absent means allowed, as on the server (allowSelf, not selfApprove: that one is the auto-approve on keep). */}
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 14, paddingBottom: 7, paddingHorizontal: 22 }}>
        <Icon name="lock" size={14} color={p.quiet} />
        <T t="groupLabel" color={p.quiet} layout={{ flexShrink: 1 }}>Project rules · a lead changes these</T>
      </View>
      <Group>
        <RuleRow tint={p.plum} label="Approve your own recordings" on={audio.policy.allowSelf !== false} />
        <RuleRow tint={p.blue} label="Validate your own text" on={session.project?.project.policy?.allowSelfValidation !== false} />
      </Group>
    </SheetScreen>
  )
}

/** A locked project rule on one line: the laptop's words, and Allowed or No on the right. */
function RuleRow({ tint, label, on }: { tint: string; label: string; on: boolean }) {
  const p = usePalette()
  return (
    <View layout={{ minHeight: 52, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Icon name="check-check" size={20} color={tint} />
      <T t="menuItem" color={p.ink} numberOfLines={1} layout={{ flex: 1, minWidth: 0 }}>{label}</T>
      <T t="menuRight" color={p.quiet} numberOfLines={1}>{on ? 'Allowed' : 'No'}</T>
    </View>
  )
}

/** "Record onto" (m-record-track): the main track or an added one. */
export function RecordTrackSheet() {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const { lineId } = useParams('RecordTrack')
  const line = store.line(lineId)
  const file = line ? store.file(store.chapter(line.chapterId).fileId) : undefined
  return (
    <SheetScreen title="Record onto" sub="Which track the new take goes on" onClose={() => nav.goBack()}>
      <Group>
        {audio.tracks.map((t) => (
          <Row
            key={t.id}
            tint={p.plum}
            icon="audio-lines"
            label={t.id === 'main' ? `Main track (${file?.targetLanguage ?? ''})` : t.name}
            sub={t.id === 'main' ? 'The take that plays for the line' : 'An added track; it doesn’t replace the main take'}
            trailing={<View style={{ borderColor: audio.recordTrack === t.id ? p.blue : p.quiet, background: audio.recordTrack === t.id ? p.blue : undefined, cornerRadius: 11 }} layout={{ width: 22, height: 22, borderWidth: 2 }} />}
            onPress={() => {
              audio.setRecordTrack(t.id)
              nav.goBack()
            }}
          />
        ))}
      </Group>
      <Hint>A project lead adds tracks in the Media view.</Hint>
    </SheetScreen>
  )
}
