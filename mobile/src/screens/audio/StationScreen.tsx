'use no memo'
// Area 5: the phone's Station (mock-ups m-station, -cut, -more, -bottom, -type, -evened, -history, -listen, -ask).
// One take, big: keep a part (trim) or delete a part, tap the wave for the playhead, zoom, loop and speed, volume
// in 3 dB steps, fades, even out, approve, and its history. Edits never rewrite the file: they are kept on the take
// and applied as it plays (Modules/AudioNative setEdits), so a long take costs nothing to edit on a weak phone.

import { useRef, useState } from 'react'
import { useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { describeEdits, playEdits, playedLength, resample, type Take, type TakeEdits } from '../../data/audio'
import { lineRef } from '../../data/types'
import { useApp, useAudio, useProject } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Group, GroupLabel, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { usePan } from '../../ui/gestures'
import { player, usePlayback } from '../../native/audio'
import { AudioButton, useMeasuredWidth, Wave } from './parts'
import { personName } from './ListenScreen'

type Mode = 'keep' | 'delete'
type Zoom = 1 | 2 | 4

const same = (a: TakeEdits, b: TakeEdits) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))
const norm = (e: TakeEdits) => ({ trim: e.trim, cut: e.cut ?? null, gainDb: e.gainDb ?? 0, fadeIn: !!e.fadeIn, fadeOut: !!e.fadeOut })
const r2 = (n: number) => Math.round(n * 100) / 100

/** Loudness from a take's levels (the mean of its louder half), to even takes out against each other. */
function loudness(t: Take) {
  const v = [...t.peaks].sort((a, b) => b - a).slice(0, Math.max(1, Math.floor(t.peaks.length / 2)))
  return v.reduce((s, x) => s + x, 0) / v.length
}

export function StationSheet() {
  const p = usePalette()
  const nav = useNav()
  const store = useProject()
  const audio = useAudio()
  const { ui } = useApp()
  const { takeId } = useParams('Station')
  const take = audio.take(takeId)
  const playback = usePlayback()
  const [mode, setMode] = useState<Mode>('keep')
  const start: TakeEdits = take ? { trim: take.trim, cut: take.cut, gainDb: take.gainDb ?? 0, fadeIn: !!take.fadeIn, fadeOut: !!take.fadeOut } : { trim: [0, 0] }
  const [edits, setEditsRaw] = useState<TakeEdits>(start)
  const past = useRef<TakeEdits[]>([])
  const [sel, setSel] = useState<[number, number]>(() => (take ? [r2(take.trim[0] + (take.trim[1] - take.trim[0]) * 0.4), r2(take.trim[0] + (take.trim[1] - take.trim[0]) * 0.55)] : [0, 0]))
  const [head, setHead] = useState(take?.trim[0] ?? 0)
  const [zoom, setZoom] = useState<Zoom>(1)
  const [loop, setLoop] = useState(false)
  const [rate, setRate] = useState(1)
  const [historyOpen, setHistoryOpen] = useState(true)
  const [helpOpen, setHelpOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [saveWhere, setSaveWhere] = useState<'here' | 'everywhere'>('here')
  const [box, width] = useMeasuredWidth(320)
  const latest = useRef<{ pair: [number, number]; setPair: (v: [number, number]) => void; width: number; span: number }>({ pair: [0, 0], setPair: () => {}, width: 320, span: 1 })
  const fromDrag = useRef<number | undefined>(undefined)
  const drag = (which: 0 | 1) => ({
    onMove: (dx: number) => {
      const l = latest.current
      if (fromDrag.current === undefined) fromDrag.current = l.pair[which]
      const s = fromDrag.current + (dx / l.width) * l.span
      l.setPair(which === 0 ? [s, l.pair[1]] : [l.pair[0], s])
    },
    onEnd: () => {
      fromDrag.current = undefined
    },
  })
  const leftPan = usePan('x', drag(0))
  const rightPan = usePan('x', drag(1))
  if (!take) return null
  const line = store.line(take.lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const who = take.by === 'ai' ? 'AI voice' : personName(store.person(take.by)?.name ?? take.by)
  const canEdit = audio.canRecord
  const dirty = !same(edits, start)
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
  const toX = (s: number) => ((s - w0) / span) * width
  const perLevel = take.peaks.length / Math.max(0.01, dur)
  const levels = zoom === 1 ? take.peaks : resample(take.peaks.slice(Math.floor(w0 * perLevel), Math.ceil((w0 + span) * perLevel)), 60)

  const key = `station|${take.id}`
  const isPlaying = playback.key === key && playback.isPlaying
  const play = () => {
    if (isPlaying) {
      player.pause()
      return
    }
    const from = head >= edits.trim[0] && head < edits.trim[1] - 0.1 ? head : edits.trim[0]
    const go = () =>
      void player.play({ key, source: audio.source(take) ?? '', from, to: edits.trim[1], rate, label: take.name, edits: playEdits(edits) }, loop ? go : undefined)
    go()
  }
  const pos = playback.key === key ? playback.position : head

  // Handles: Start/End in Keep a part, From/To in Delete a part
  const pair: [number, number] = mode === 'keep' ? edits.trim : sel
  const setPair = (v: [number, number]) => {
    const a = r2(Math.max(0, Math.min(v[0], dur)))
    const b = r2(Math.max(a + 0.1, Math.min(v[1], dur)))
    if (mode === 'keep') setEdits({ ...edits, trim: [a, b], cut: edits.cut && edits.cut[0] >= a && edits.cut[1] <= b ? edits.cut : undefined })
    else setSel([a, b])
  }
  latest.current = { pair, setPair, width, span }
  const handleColor = mode === 'keep' ? p.plum : p.red

  const evenOut = () => {
    const others = (line ? store.chapterLines(line.chapterId) : []).map((l) => audio.playing(l.id)).filter((t): t is Take => !!t && t.id !== take.id)
    if (others.length === 0) {
      ui.toast('There are no other takes in this chapter to match.')
      return
    }
    const target = others.reduce((s, t) => s + loudness(t), 0) / others.length
    const db = Math.max(-9, Math.min(9, Math.round(20 * Math.log10(target / Math.max(0.01, loudness(take))))))
    setEdits({ ...edits, gainDb: db })
    ui.toast(db === 0 ? 'Already as loud as the other takes.' : `Evened out by ${db > 0 ? '+' : ''}${db} dB to match the other takes.`)
  }
  const save = (asNew: boolean) => {
    player.stop()
    const r = audio.saveEdits(take.id, edits, asNew)
    nav.goBack()
    if (r) ui.toast(asNew ? `Saved as ${r.take.name}; it plays for the line now.` : `${take.name} saved as version ${r.take.version}. It needs approving again.`, { label: 'Undo', run: r.undo.run })
  }
  const close = () => {
    if (dirty) setAsking(true)
    else {
      player.stop()
      nav.goBack()
    }
  }
  const approved = take.approvals.length > 0
  const mine = audio.approvedByMe(take)

  return (
    <View layout={{ flex: 1 }}>
      <SheetScreen
        title="Edit take"
        sub={`${take.name} · on ${line && chapter ? lineRef(chapter, line) : ''} · version ${take.version ?? 1} · ${who}`}
        onClose={close}
        pinned={
          !canEdit ? (
            <AudioButton label="Done" onPress={close} />
          ) : mode === 'delete' ? (
            <>
              <AudioButton label="Cancel" onPress={() => setMode('keep')} />
              <AudioButton tone="danger" icon="trash-2" label="Delete the part" onPress={() => { setEdits({ ...edits, cut: sel }); setMode('keep'); ui.toast('The part is taken out; the two sides play one after the other. Save to keep it.') }} />
            </>
          ) : dirty ? (
            <>
              <AudioButton label="Save as new" onPress={() => save(true)} />
              <AudioButton tone="plum" label="Save" onPress={() => save(false)} />
            </>
          ) : (
            <AudioButton label="Done" onPress={close} />
          )
        }
      >
        {canEdit ? <Segmented<Mode> options={[{ key: 'keep', label: 'Keep a part' }, { key: 'delete', label: 'Delete a part' }]} value={mode} onChange={setMode} layout={{ marginHorizontal: 14, marginBottom: 10 }} /> : null}

        {/* The wave: tap for the playhead; drag on its left or right half to move the nearer handle */}
        <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10 }}>
          <View ref={box} layout={{ height: 120, justifyContent: 'center' }}>
            <Wave levels={levels} bars={Math.max(24, Math.floor(width / 6))} height={96} color={p.plum} />
            {/* Outside the kept part (or inside the part to delete) is faded */}
            {mode === 'keep' ? (
              <>
                <View style={{ background: p.paper, opacity: 0.7 }} layout={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: Math.max(0, toX(edits.trim[0])) }} />
                <View style={{ background: p.paper, opacity: 0.7 }} layout={{ position: 'absolute', left: Math.min(width, toX(edits.trim[1])), right: 0, top: 0, bottom: 0 }} />
              </>
            ) : null}
            {edits.cut || mode === 'delete' ? (
              <View style={{ background: p.red, opacity: 0.16 }} layout={{ position: 'absolute', top: 0, bottom: 0, left: toX((mode === 'delete' ? sel : edits.cut!)[0]), width: Math.max(2, toX((mode === 'delete' ? sel : edits.cut!)[1]) - toX((mode === 'delete' ? sel : edits.cut!)[0])) }} />
            ) : null}
            {/* Tap zones for the playhead */}
            <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row' }}>
              {Array.from({ length: 30 }, (_, i) => (
                <Pressable key={i} pressedScale={1} onPress={() => { const s = r2(w0 + ((i + 0.5) / 30) * span); setHead(s); if (playback.key === key) player.seek(s) }} layout={{ flex: 1 }} />
              ))}
            </View>
            {canEdit
              ? [0, 1].map((i) => (
                  <View key={i} layout={{ position: 'absolute', left: toX(pair[i]!) - 10, top: 0, bottom: 0, width: 20, alignItems: 'center' }}>
                    <View style={{ background: handleColor }} layout={{ width: 3, flex: 1 }} />
                    <View style={{ background: handleColor, cornerRadius: 11 }} layout={{ position: 'absolute', bottom: -2, left: -1, width: 22, height: 22 }} />
                  </View>
                ))
              : null}
            <View layout={{ position: 'absolute', left: toX(pos) - 6, top: -4, bottom: 8, width: 12, alignItems: 'center' }}>
              <View style={{ background: p.ink, cornerRadius: 6 }} layout={{ width: 12, height: 12 }} />
              <View style={{ background: p.ink }} layout={{ width: 2, flex: 1 }} />
            </View>
            {canEdit ? (
              <>
                <View gestureRecognizers={[leftPan]} style={{ background: 'rgba(255,255,255,0.01)' }} layout={{ position: 'absolute', left: 0, bottom: -6, height: 40, width: width / 2 }} />
                <View gestureRecognizers={[rightPan]} style={{ background: 'rgba(255,255,255,0.01)' }} layout={{ position: 'absolute', right: 0, bottom: -6, height: 40, width: width / 2 }} />
              </>
            ) : null}
          </View>
          <T t="small" color={p.slate} layout={{ marginTop: 8 }}>
            {mode === 'keep'
              ? `Keeps ${edits.trim[0].toFixed(2)}–${edits.trim[1].toFixed(2)} s (${playedLength(edits).toFixed(1)} s)${edits.cut ? `, without ${edits.cut[0].toFixed(2)}–${edits.cut[1].toFixed(2)} s` : ''}`
              : `Deletes ${sel[0].toFixed(2)}–${sel[1].toFixed(2)} s (${(sel[1] - sel[0]).toFixed(1)} s)`}
          </T>
        </View>

        {/* Zoom out · Zoom in · Play · Undo · Loop · Speed */}
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 14, marginTop: 12 }}>
          <Ctl icon="minus" label="Zoom out" off={zoom === 1} onPress={() => setZoom(zoom === 4 ? 2 : 1)} />
          <Ctl icon="plus" label="Zoom in" off={zoom === 4} onPress={() => setZoom(zoom === 1 ? 2 : 4)} />
          <Pressable onPress={play} pressedScale={0.93} style={{ background: p.plum, cornerRadius: 30 }} layout={{ width: 60, height: 60, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={isPlaying ? 'pause' : 'play'} size={28} color="#FFFFFF" layout={isPlaying ? undefined : { marginLeft: 3 }} />
          </Pressable>
          <Ctl icon="undo-2" label="Undo" off={past.current.length === 0} onPress={undo} />
          <Ctl icon="repeat" label="Loop" on={loop} onPress={() => setLoop(!loop)} />
          <Ctl text={`${rate}×`} label="Speed" onPress={() => setRate(rate === 1 ? 0.75 : rate === 0.75 ? 0.5 : 1)} />
        </View>

        {canEdit ? (
          <>
            <GroupLabel>{mode === 'keep' ? 'Start and end' : 'The part to delete'}</GroupLabel>
            <Group>
              <EdgeRow label={mode === 'keep' ? 'Start' : 'From'} value={pair[0]} onStep={(d) => setPair([pair[0] + d, pair[1]])} onHead={() => setPair([pos, pair[1]])} />
              <EdgeRow label={mode === 'keep' ? 'End' : 'To'} value={pair[1]} onStep={(d) => setPair([pair[0], pair[1] + d])} onHead={() => setPair([pair[0], pos])} />
              <Row tint={p.blue} icon="rotate-ccw" label="Clear: back to the whole take" onPress={() => setEdits({ ...edits, trim: [0, dur], cut: undefined })} />
            </Group>
            <GroupLabel>Cut</GroupLabel>
            <Group>
              <Row tint={p.plum} icon="scissors" label="Cut in two at the playhead" sub="Both parts stay on this line, each approved on its own" disabledWhy="Cutting a take into pieces that are approved one by one comes with pieces and Join, which aren’t on the phone yet. Delete a part works now." />
              <Row icon="mic" label="Record over from the playhead" disabledWhy="Recording over the middle of a take stays on a computer for now." />
            </Group>
            <GroupLabel>Volume and fades</GroupLabel>
            <Group>
              <Row
                label={`Volume ${(edits.gainDb ?? 0) > 0 ? '+' : ''}${edits.gainDb ?? 0} dB`}
                trailing={
                  <View layout={{ flexDirection: 'row', gap: 8 }}>
                    <StepButton icon="minus" onPress={() => setEdits({ ...edits, gainDb: Math.max(-12, (edits.gainDb ?? 0) - 3) })} />
                    <StepButton icon="plus" onPress={() => setEdits({ ...edits, gainDb: Math.min(12, (edits.gainDb ?? 0) + 3) })} />
                  </View>
                }
              />
              <SwitchRow label="Fade in" value={!!edits.fadeIn} onChange={(v) => setEdits({ ...edits, fadeIn: v })} />
              <SwitchRow label="Fade out" value={!!edits.fadeOut} onChange={(v) => setEdits({ ...edits, fadeOut: v })} />
              <Row tint={p.plum} icon="audio-lines" label="Even out the loudness" sub="To match the other takes" trailing={<T t="rowRightStrong" color={p.blue}>Even out</T>} onPress={evenOut} />
            </Group>
            <Group>
              <Row tint={p.plum} icon="book-marked" label="Keep in the Library" sub="Use it again anywhere" onPress={() => nav.navigate('Elsewhere', { title: 'Keep in the Library', text: 'The Library (recordings kept to use anywhere) is its own area. It opens here when that area is built.' })} />
            </Group>
            <GroupLabel>Saving</GroupLabel>
            <Segmented<'here' | 'everywhere'>
              options={[{ key: 'here', label: 'Only here' }, { key: 'everywhere', label: 'Everywhere it’s used' }]}
              value={saveWhere}
              onChange={(v) => (v === 'everywhere' ? ui.toast('This take is used only on this line; using takes elsewhere comes with the Library.') : setSaveWhere(v))}
              layout={{ marginHorizontal: 14 }}
            />
          </>
        ) : (
          <Group>
            <Row icon="eye" label="Listen only" sub="Editing takes is for Contributors and up" />
          </Group>
        )}

        <GroupLabel>Approval</GroupLabel>
        <Group>
          <Row
            tint={p.plum}
            icon={approved ? 'check-check' : 'circle'}
            label={approved ? `Approved by ${take.approvals.map((a) => (a.by === audio.me ? 'you' : personName(store.person(a.by)?.name ?? a.by))).join(' and ')}` : 'Not approved yet'}
            sub={dirty ? 'Saving a change clears approvals' : undefined}
            trailing={audio.canApprove ? <T t="rowRightStrong" color={p.plum}>{mine ? 'Remove mine' : 'Approve'}</T> : undefined}
            onPress={audio.canApprove ? () => audio.setApproved(take.id, !mine) : undefined}
          />
        </Group>

        <View layout={{ flexDirection: 'row', alignItems: 'center', paddingRight: 22 }}>
          <View layout={{ flex: 1 }}>
            <GroupLabel>History of this take</GroupLabel>
          </View>
          <Pressable onPress={() => setHistoryOpen(!historyOpen)} layout={{ height: 40, justifyContent: 'center' }}>
            <T t="metaStrong" color={p.blue}>{historyOpen ? 'Hide' : 'Show'}</T>
          </Pressable>
        </View>
        {historyOpen ? (
          <Group>
            {(dirty ? [{ what: `Not saved yet: ${describeEdits(start, edits)}`, by: audio.me, at: Date.now() }, ...take.history] : take.history).map((h, i) => (
              <Row key={i} tint={p.blue} icon="history" label={h.what} sub={`${personName(store.person(h.by)?.name ?? h.by)}, ${new Date(h.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`} />
            ))}
          </Group>
        ) : null}

        <Pressable onPress={() => setHelpOpen(!helpOpen)} layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 22, paddingTop: 16, height: 44 }}>
          <T t="small" color={p.quiet}>How these controls work</T>
          <Icon name="info" size={17} color={p.blue} />
        </Pressable>
        {helpOpen ? (
          <T t="small" color={p.quiet} layout={{ paddingHorizontal: 22 }}>
            Drag on the left or right half under the wave to move a handle, or use the arrows. Tap the wave to move the playhead. Save keeps Undo; Save as new leaves this take as it is. Closing with unsaved changes asks first. The file never changes: edits play as you hear them and the server applies them for export.
          </T>
        ) : null}
      </SheetScreen>

      {asking ? (
        <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' }}>
          <Pressable onPress={() => setAsking(false)} pressedScale={1} style={{ background: p.scrim }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
          <AskBox onSave={() => save(false)} onThrow={() => { player.stop(); setAsking(false); nav.goBack() }} onCancel={() => setAsking(false)} />
        </View>
      ) : null}
    </View>
  )
}

function AskBox({ onSave, onThrow, onCancel }: { onSave: () => void; onThrow: () => void; onCancel: () => void }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <View style={{ background: p.sheet, cornerRadius: 30 }} layout={{ paddingTop: 18, paddingHorizontal: 16, paddingBottom: insets.bottom + 16 }}>
      <T t="sheetTitle" color={p.ink} layout={{ paddingHorizontal: 6 }}>Save your changes?</T>
      <T t="hint" color={p.quiet} layout={{ paddingHorizontal: 6, paddingTop: 6, paddingBottom: 16 }}>The take keeps its old version if you don’t.</T>
      <View layout={{ flexDirection: 'row', gap: 10 }}>
        <AudioButton label="Don’t save" onPress={onThrow} />
        <AudioButton tone="plum" label="Save" onPress={onSave} />
      </View>
      <Pressable onPress={onCancel} layout={{ height: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 }}>
        <T t="metaStrong" color={p.blue}>Keep editing</T>
      </Pressable>
    </View>
  )
}

/** .st-ctl — a small labelled control under the wave. */
function Ctl({ icon, text, label, onPress, off, on }: { icon?: IconName; text?: string; label: string; onPress: () => void; off?: boolean; on?: boolean }) {
  const p = usePalette()
  return (
    <Pressable onPress={off ? undefined : onPress} style={{ background: on ? p.plumSoft : p.chip, cornerRadius: 14, opacity: off ? 0.45 : 1 }} layout={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
      {icon ? <Icon name={icon} size={19} color={on ? p.plum : p.ink} /> : <T t="speedButton" color={p.ink}>{text ?? ''}</T>}
      <T t="ctlLabel" color={on ? p.plum : p.quiet} numberOfLines={1}>{label}</T>
    </Pressable>
  )
}

function StepButton({ icon, onPress }: { icon: IconName; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} style={{ background: p.chip, cornerRadius: 14 }} layout={{ width: 48, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={20} color={p.ink} />
    </Pressable>
  )
}

/** Start / End (or From / To): the time in blue, ‹ › for 0.1 s, and To playhead. */
function EdgeRow({ label, value, onStep, onHead }: { label: string; value: number; onStep: (d: number) => void; onHead: () => void }) {
  const p = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, minHeight: 60 }}>
      <View layout={{ flex: 1 }}>
        <T t="row" color={p.ink}>{label}</T>
        <T t="rowRightStrong" color={p.blue}>{`${value.toFixed(2)} s`}</T>
      </View>
      <StepButton icon="chevron-left" onPress={() => onStep(-0.1)} />
      <StepButton icon="chevron-right" onPress={() => onStep(0.1)} />
      <Pressable onPress={onHead} style={{ background: p.chip, cornerRadius: 14 }} layout={{ height: 44, paddingHorizontal: 12, justifyContent: 'center' }}>
        <T t="metaStrong" color={p.ink}>To playhead</T>
      </Pressable>
    </View>
  )
}
