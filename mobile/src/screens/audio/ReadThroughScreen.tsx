'use no memo'
// Area 5: Record the chapter (mock-ups m-readthrough, -start, -rec, -review). A teleprompter of the chapter and one
// recording: the reader taps Next line as each verse begins (q209), each mark then snaps to the nearest pause, can
// be moved 0.1 s at a time, and every verse is saved as its own piece of the one file, unapproved. The file is on
// the phone from the first second (the native recorder streams to disk) and is uploaded once for all its pieces.

import { useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { clock, resample, verseBounds } from '../../data/audio'
import { type Line } from '../../data/types'
import { useApp, useAudio, useProject, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { player, usePlayback } from '../../native/audio'
import { ToastView } from '../common'
import { AudioButton, BigRecordButton, LiveWave, PlayCircle, ProblemCard, SideButton, Wave } from './parts'
import { useRecorder, type Recorded } from './useRecorder'
import { readScale } from './RecordScreen'

type Zoom = 'whole' | 'x2' | 'x4'

export function ReadThroughScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const { chapterId } = useParams('ReadThrough')
  const store = useProject()
  const audio = useAudio()
  const { ui } = useApp()
  const [uiState] = useUi()
  const playback = usePlayback()
  const chapter = store.chapter(chapterId)
  const verses = store.chapterLines(chapterId).filter((l) => l.kind === 'verse')
  const firstUnrecorded = Math.max(0, verses.findIndex((l) => !audio.playing(l.id)))
  const [from, setFrom] = useState(firstUnrecorded)
  const [picking, setPicking] = useState(false)
  const [showSource, setShowSource] = useState(false)
  const [showEarlier, setShowEarlier] = useState(false)
  // While reading: the verse on screen and the moment each later verse began (seconds into the recording)
  const [at, setAt] = useState(0)
  const [taps, setTaps] = useState<number[]>([])
  const [got, setGot] = useState<Recorded | undefined>()
  const [bounds, setBounds] = useState<number[]>([])
  const [selected, setSelected] = useState(1)
  const [zoom, setZoom] = useState<Zoom>('whole')
  const [leftOut, setLeftOut] = useState<Set<number>>(new Set())
  const [confirm, setConfirm] = useState<'over' | 'leave' | undefined>()

  const R = useRecorder(
    audio.settings,
    (r) => {
      setGot((old) => {
        if (!old || old.file !== r.file) {
          // Marks snap to the quietest moment near each tap, measured ten times a second while reading
          setBounds(verseBounds(r.levels, r.durationSec, taps))
          setSelected(1)
        }
        return r
      })
    },
    (minutes) => ui.toast(`Stopped at ${minutes} minutes, the longest one recording can be. It’s kept on this phone.`),
  )

  const reading = verses.slice(from)
  const sourceName = store.file(chapter.fileId).sourceLanguage.replace(/\s*\(.*\)$/, '')
  const phase: 'ready' | 'rec' | 'review' = got ? 'review' : R.phase === 'rec' || R.phase === 'saving' ? 'rec' : 'ready'
  const sub = phase === 'review' ? 'Check where each verse starts' : phase === 'rec' ? 'Tap Next line as each verse begins' : 'Read the chapter straight through'

  const start = () => {
    setAt(0)
    setTaps([])
    void R.start()
  }
  const nextLine = () => {
    if (at >= reading.length - 1) return
    setTaps([...taps, R.elapsed])
    setAt(at + 1)
  }
  const stop = () => {
    void R.stop()
  }
  const close = () => {
    if (got || R.phase === 'rec') setConfirm('leave')
    else nav.goBack()
  }
  const throwAway = () => {
    if (got) audio.discard(got.file)
    player.stop()
    setGot(undefined)
    setBounds([])
    setTaps([])
    setLeftOut(new Set())
    setAt(0)
  }

  // ---- Review: the pieces read so far (only the verses actually reached)
  const pieces = got ? bounds.slice(0, -1).map((a, i) => ({ line: reading[i]!, a, b: bounds[i + 1]! })) : []
  const playPiece = (i: number) => {
    const piece = pieces[i]
    if (!piece || !got) return
    const key = `reading|${i}`
    if (playback.key === key && playback.isPlaying) player.pause()
    else void player.play({ key, source: got.file, from: piece.a, to: piece.b, label: `Verse ${piece.line.verse}` })
  }
  const move = (delta: number) => {
    if (selected <= 0 || selected >= bounds.length - 1) return
    const next = [...bounds]
    next[selected] = Math.round(Math.min(next[selected + 1]! - 0.2, Math.max(next[selected - 1]! + 0.2, next[selected]! + delta)) * 100) / 100
    setBounds(next)
  }
  const save = () => {
    if (!got) return
    const keep = pieces.map((x, i) => ({ ...x, i })).filter((x) => !leftOut.has(x.i))
    const id = `reading-${Date.now().toString(36)}`
    const perSec = got.levels.length / Math.max(0.1, got.durationSec)
    const undos: (() => void)[] = []
    for (const x of keep) {
      const slice = got.levels.slice(Math.floor(x.a * perSec), Math.ceil(x.b * perSec))
      const r = audio.keep(x.line.id, got, { trim: [x.a, x.b], name: `Chapter reading, verse ${x.line.verse}`, text: x.line.target, pieceOf: id, peaks: resample(slice, 96), unapproved: true })
      undos.push(r.undo.run)
    }
    player.stop()
    const redo = pieces.find((_, i) => leftOut.has(i))
    ui.toast(`${keep.length} ${keep.length === 1 ? 'verse' : 'verses'} saved, each waiting for approval.`, { label: 'Undo', run: () => undos.forEach((u) => u()) })
    setGot(undefined)
    if (redo) nav.replace('Record', { lineId: redo.line.id })
    else nav.goBack()
  }

  // ---- The words
  let words
  if (phase === 'rec') {
    const prev = reading[at - 1]
    const cur = reading[at]
    const after = reading.slice(at + 1, at + 3)
    words = (
      <View layout={{ paddingHorizontal: 24, paddingTop: 8 }}>
        {prev ? <T t="source" color={p.quiet} numberOfLines={3}>{prev.target || prev.source}</T> : null}
        {cur ? (
          <View layout={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
            <T t="verseNumber" color={p.blue}>{String(cur.verse ?? '')}</T>
            <View layout={{ flex: 1 }}>
              <T t="readAloud" scale={readScale(cur.target || cur.source) * 0.9} color={p.ink}>{cur.target || cur.source}</T>
              {at > 0 ? <T t="metaStrong" color={p.plum} layout={{ marginTop: 4 }}>{`starts at ${clock(taps[at - 1] ?? 0)}`}</T> : null}
            </View>
          </View>
        ) : null}
        {after.map((l) => (
          <View key={l.id} layout={{ flexDirection: 'row', gap: 10, marginTop: 18 }}>
            <T t="verseNumber" color={p.blue}>{String(l.verse ?? '')}</T>
            <T t="source" color={p.slate} layout={{ flex: 1 }}>{l.target || l.source}</T>
          </View>
        ))}
      </View>
    )
  } else if (phase === 'ready') {
    words = (
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 16, paddingBottom: 20 }}>
          {from > 2 && !showEarlier ? (
            <Pressable onPress={() => setShowEarlier(true)} layout={{ height: 44, justifyContent: 'center', paddingHorizontal: 12 }}>
              <T t="metaStrong" color={p.blue}>{`Show verses ${verses[0]?.verse}–${verses[from - 3]?.verse}`}</T>
            </Pressable>
          ) : null}
          {verses.map((l, i) => {
            if (i < from - 2 && !showEarlier) return null
            const on = i === from
            const has = !!audio.playing(l.id)
            return (
              <View key={l.id} style={{ background: on ? p.plumSoft : undefined, cornerRadius: 20, opacity: i < from ? 0.55 : 1 }} layout={{ flexDirection: 'row', gap: 10, paddingHorizontal: 12, paddingVertical: 14, marginBottom: 4 }}>
                <T t="verseNumber" color={p.blue}>{String(l.verse ?? '')}</T>
                <View layout={{ flex: 1 }}>
                  <T t={on ? 'readAloud' : 'target'} scale={on ? readScale(l.target || l.source) * 0.85 : 1} color={on ? p.ink : p.slate}>{l.target || l.source}</T>
                  {showSource && l.target ? <T t="source" color={p.quiet} layout={{ marginTop: 6 }}>{l.source}</T> : null}
                  {on ? null : (
                    <Pressable onPress={() => setFrom(i)} layout={{ height: 36, justifyContent: 'center', alignSelf: 'flex-start' }}>
                      <T t="metaStrong" color={p.plum}>{has ? 'Start here (has a take)' : 'Start here'}</T>
                    </Pressable>
                  )}
                </View>
              </View>
            )
          })}
        </ScrollViewContent>
      </ScrollView>
    )
  } else {
    const dur = got?.durationSec ?? 1
    // Zoom shows a window around the selected mark
    const span = zoom === 'whole' ? dur : zoom === 'x2' ? dur / 2 : dur / 4
    const centre = bounds[selected] ?? 0
    const w0 = Math.max(0, Math.min(dur - span, centre - span / 2))
    const perSec = (got?.levels.length ?? 0) / Math.max(0.1, dur)
    const shownLevels = got ? got.levels.slice(Math.floor(w0 * perSec), Math.ceil((w0 + span) * perSec)) : []
    words = (
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingBottom: 20 }}>
          <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ padding: 12, gap: 10 }}>
            <View style={{ background: p.wash, cornerRadius: 14 }} layout={{ height: 76, paddingHorizontal: 6, justifyContent: 'center' }}>
              <Wave levels={shownLevels} height={56} color={p.plum} />
              {bounds.slice(1, -1).map((b, k) => {
                const x = (b - w0) / span
                if (x < 0 || x > 1) return null
                const on = k + 1 === selected
                return (
                  <Pressable key={k} onPress={() => setSelected(k + 1)} layout={{ position: 'absolute', top: 0, bottom: 0, left: `${x * 100}%`, width: 28, marginLeft: -8, alignItems: 'center' }}>
                    <T t="ctlLabel" color={on ? p.plum : p.slate} layout={{ position: 'absolute', top: 0, left: 16 }}>{String(pieces[k + 1]?.line.verse ?? '')}</T>
                    <View style={{ background: on ? p.plum : p.slate }} layout={{ width: on ? 4 : 2, flex: 1 }} />
                    <View style={{ background: on ? p.plum : p.slate, cornerRadius: 9 }} layout={{ position: 'absolute', bottom: 2, width: 18, height: 18 }} />
                  </Pressable>
                )
              })}
            </View>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <T t="small" color={p.slate} layout={{ flex: 1 }}>
                {selected > 0 && selected < bounds.length - 1 ? `Selected: verse ${pieces[selected]?.line.verse}, starts at ${bounds[selected]!.toFixed(2)} s` : 'Tap a mark to move it'}
              </T>
              <Pressable onPress={() => move(-0.1)} style={{ background: p.chip, cornerRadius: 14 }} layout={{ width: 62, height: 52, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="minus" size={20} color={p.ink} />
                <T t="ctlLabel" color={p.quiet}>0.1 s</T>
              </Pressable>
              <Pressable onPress={() => move(0.1)} style={{ background: p.chip, cornerRadius: 14 }} layout={{ width: 62, height: 52, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="plus" size={20} color={p.ink} />
                <T t="ctlLabel" color={p.quiet}>0.1 s</T>
              </Pressable>
            </View>
            <Segmented<Zoom> options={[{ key: 'whole', label: 'Whole' }, { key: 'x2', label: 'Zoom 2×' }, { key: 'x4', label: 'Zoom 4×' }]} value={zoom} onChange={setZoom} />
          </View>
          <T t="small" color={p.quiet} layout={{ paddingHorizontal: 12, paddingTop: 14, paddingBottom: 8 }}>Each mark moved to the nearest pause. Tap a verse to pick its mark; Redo leaves it out to record on its own.</T>
          <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ overflow: 'hidden' }}>
            {pieces.map((x, i) => {
              const out = leftOut.has(i)
              const key = `reading|${i}`
              return (
                <Pressable key={x.line.id} onPress={() => setSelected(Math.max(1, i))} pressedScale={0.99} style={{ opacity: out ? 0.5 : 1 }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10 }}>
                  {selected === i ? <View style={{ background: p.plumSoft, opacity: 0.45 }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} /> : null}
                  <PlayCircle soft size={40} isPlaying={playback.key === key && playback.isPlaying} onPress={() => playPiece(i)} />
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <View layout={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                      <T t="rowStrong" color={p.ink}>{`${chapter.number}:${x.line.verse}`}</T>
                      <T t="small" color={p.quiet}>{`${x.a.toFixed(1)}–${x.b.toFixed(1)} s`}</T>
                    </View>
                    <T t="small" color={p.slate} numberOfLines={2}>{out ? 'Left out: you’ll record it on its own' : x.line.target || x.line.source}</T>
                  </View>
                  <Pressable onPress={() => { const n = new Set(leftOut); if (out) n.delete(i); else n.add(i); setLeftOut(n) }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 44, paddingHorizontal: 6 }}>
                    <Icon name={out ? 'undo-2' : 'rotate-ccw'} size={16} color={p.plum} />
                    <T t="metaStrong" color={p.plum}>{out ? 'Keep' : 'Redo'}</T>
                  </Pressable>
                </Pressable>
              )
            })}
          </View>
        </ScrollViewContent>
      </ScrollView>
    )
  }

  // ---- The bottom
  let bottom
  if (R.problem) {
    bottom = (
      <ProblemCard icon="mic-off" iconColor={p.red} title={R.problem === 'space' ? 'This phone is nearly full' : 'The microphone can’t be used'} actions={<AudioButton small tone="plum" icon="mic" label="Try again" onPress={() => { R.setProblem(undefined); start() }} />}>
        <T t="small" color={p.slate}>{R.problem === 'space' ? 'Free some space (about 40 MB), then try again.' : 'Allow the microphone for Aquilla in the phone’s settings, then try again.'}</T>
      </ProblemCard>
    )
  } else if (phase === 'review') {
    const n = pieces.length - leftOut.size
    bottom = (
      <View layout={{ flexDirection: 'row', gap: 10 }}>
        <AudioButton icon="rotate-ccw" label="Start over" onPress={() => setConfirm('over')} />
        <AudioButton tone="plum" icon="check" label={`Save ${n} ${n === 1 ? 'verse' : 'verses'}`} isDisabled={n === 0} onPress={save} layout={{ flex: 1.4 }} />
      </View>
    )
  } else if (phase === 'rec') {
    const last = at >= reading.length - 1
    bottom = (
      <View>
        <LiveWave levels={R.levels.current} elapsed={R.elapsed} color={p.plum as string} height={56} />
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, marginBottom: 12 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <View style={{ background: p.red, cornerRadius: 4 }} layout={{ width: 8, height: 8 }} />
            <T t="metaStrong" color={p.red}>{`Verse ${reading[at]?.verse} of ${verses[verses.length - 1]?.verse}`}</T>
          </View>
          <T t="meta" color={R.nearLimit ? p.amber : p.quiet}>{`${clock(R.elapsed)} · saved as you read`}</T>
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <BigRecordButton mode="stop" size={70} isDisabled={R.phase === 'saving'} onPress={stop} />
          <AudioButton tone="plum" label={last ? 'Last verse: tap Stop' : 'Next line ›'} isDisabled={last} onPress={nextLine} layout={{ height: 64 }} />
        </View>
      </View>
    )
  } else {
    const n = reading.length
    bottom = (
      <View>
        <View layout={{ flexDirection: 'row', alignItems: 'center' }}>
          <SideButton icon="list-ordered" label={`From verse ${verses[from]?.verse ?? 1}`} wide onPress={() => setPicking(true)} />
          <View layout={{ flex: 1, alignItems: 'center' }}>
            <BigRecordButton mode={R.phase === 'count' ? 'count' : 'record'} count={R.count} isDisabled={!audio.canRecord || n === 0} onPress={R.phase === 'idle' ? start : undefined} />
          </View>
          {R.phase === 'count' ? <SideButton icon="x" label="Cancel" onPress={R.cancelCount} /> : <View layout={{ width: 112 }} />}
        </View>
        <T t="meta" color={p.quiet} align="center" layout={{ marginTop: 8 }}>
          {n === 0 ? 'No verses to read' : `Verses ${verses[from]?.verse}–${verses[verses.length - 1]?.verse}: ${n} ${n === 1 ? 'verse' : 'verses'} to read`}
        </T>
      </View>
    )
  }

  return (
    <View style={{ background: p.paper }} layout={{ flex: 1, paddingTop: insets.top }}>
      <View layout={{ height: 64, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 }}>
        <RoundButton icon="x" onPress={close} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <T t="headerTitle" color={p.ink} numberOfLines={1}>{`Record ${chapter.title}`}</T>
          <T t="headerSub" color={p.quiet} numberOfLines={1}>{sub}</T>
        </View>
        {phase === 'ready' ? (
          <Pressable onPress={() => setShowSource(!showSource)} style={{ background: showSource ? p.tint : undefined, cornerRadius: 12 }} layout={{ height: 40, paddingHorizontal: 10, justifyContent: 'center' }}>
            <T t="headerButton" color={p.blue}>{sourceName}</T>
          </Pressable>
        ) : null}
      </View>
      <View layout={{ flex: 1, minHeight: 0 }}>{words}</View>
      {phase === 'rec' ? <View style={{ background: p.line }} layout={{ height: 1 }} /> : null}
      <View layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 16 }}>{bottom}</View>

      {picking ? <StartFrom verses={verses} from={from} onPick={(i) => { setFrom(i); setPicking(false) }} onClose={() => setPicking(false)} /> : null}
      {confirm ? (
        <Confirm
          title={confirm === 'over' ? 'Start over?' : 'Leave without saving?'}
          sub={confirm === 'over' ? 'The recording and its marks are thrown away.' : 'The chapter reading isn’t saved yet; leaving throws it away.'}
          yes={confirm === 'over' ? 'Start over' : 'Throw it away'}
          onYes={() => { const c = confirm; setConfirm(undefined); throwAway(); if (c === 'leave') nav.goBack() }}
          onNo={() => setConfirm(undefined)}
        />
      ) : null}
      <ToastView ui={uiState} uiStore={ui} />
    </View>
  )
}

/** m-readthrough-start — "Start from": every verse, whether it has a take, the chosen one marked. */
function StartFrom({ verses, from, onPick, onClose }: { verses: Line[]; from: number; onPick: (i: number) => void; onClose: () => void }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const audio = useAudio()
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' }}>
      <Pressable onPress={onClose} pressedScale={1} style={{ background: p.scrim }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View style={{ background: p.sheet, cornerRadius: 30 }} layout={{ maxHeight: '70%', paddingTop: 10, paddingBottom: insets.bottom + 10 }}>
        <View style={{ background: p.track, cornerRadius: 3 }} layout={{ width: 40, height: 5, alignSelf: 'center', marginBottom: 12 }} />
        <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, paddingBottom: 10 }}>
          <View layout={{ flex: 1 }}>
            <T t="sheetTitle" color={p.ink}>Start from</T>
            <T t="sheetSub" color={p.quiet}>The first verse you’ll read</T>
          </View>
          <RoundButton icon="x" size={36} iconSize={19} onPress={onClose} />
        </View>
        <ScrollView layout={{ flexShrink: 1 }}>
          <ScrollViewContent layout={{ paddingHorizontal: 14 }}>
            <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ overflow: 'hidden' }}>
              {verses.map((l, i) => (
                <Pressable key={l.id} onPress={() => onPick(i)} layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 16, paddingVertical: 6 }}>
                  <View layout={{ flex: 1 }}>
                    <T t="row" color={p.ink}>{`Verse ${l.verse}`}</T>
                    <T t="rowSub" color={p.quiet}>{audio.playing(l.id) ? 'Has a take already' : 'Not recorded'}</T>
                  </View>
                  <View style={{ borderColor: i === from ? p.blue : p.quiet, cornerRadius: 12 }} layout={{ width: 24, height: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }}>
                    {i === from ? <View style={{ background: p.blue, cornerRadius: 6 }} layout={{ width: 12, height: 12 }} /> : null}
                  </View>
                </Pressable>
              ))}
            </View>
          </ScrollViewContent>
        </ScrollView>
      </View>
    </View>
  )
}

function Confirm({ title, sub, yes, onYes, onNo }: { title: string; sub: string; yes: string; onYes: () => void; onNo: () => void }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' }}>
      <Pressable onPress={onNo} pressedScale={1} style={{ background: p.scrim }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View style={{ background: p.sheet, cornerRadius: 30 }} layout={{ paddingTop: 18, paddingHorizontal: 16, paddingBottom: insets.bottom + 16 }}>
        <T t="sheetTitle" color={p.ink} layout={{ paddingHorizontal: 6 }}>{title}</T>
        <T t="hint" color={p.quiet} layout={{ paddingHorizontal: 6, paddingTop: 6, paddingBottom: 16 }}>{sub}</T>
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <AudioButton label="Cancel" onPress={onNo} />
          <AudioButton tone="danger" label={yes} onPress={onYes} />
        </View>
      </View>
    </View>
  )
}
