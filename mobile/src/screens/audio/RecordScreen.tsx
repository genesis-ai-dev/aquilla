'use no memo'
// The recorder (Sam, Dec 12: "the computer's modal is pretty much phone form factor already, so just copy it").
// A straight copy of the laptop's recording modal (src/components/AudioRecorder/AudioRecordingModal.tsx, TakesStrip,
// DurationBar; _scratch-keep/phone-notes-1212/desktop/README.md §1), as a full-screen sheet over the chapter, top to
// bottom: the film when the line has one (with "Hide film"); the line's name and ×, then ‹ 3 / 45 · window 4.80s ›;
// SOURCE; READ ALOUD with the pencil and the speaker, the line set large; the take's full waveform and the timing bar
// against the target; the big pale-blue Record (the pale-red Stop while recording; Retake and Save after a take);
// "Generate voice" and Upload; then "Takes N" and the takes. The laptop's keyboard hints are left out.
// With a film, SOURCE folds away to make room; tapping READ ALOUD shows it again.
//
// Every take is a file on the phone first and uploads later, so recording works offline.

import { RecorderFilm } from './FilmPanel'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { Waveform } from 'app-medianative'
import { usePalette } from '../../design/aquilla'
import { playedLength, playEdits, type Take } from '../../data/audio'
import { lineRef } from '../../data/types'
import { useApp, useAudio, useProject } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { usePan } from '../../ui/gestures'
import { ToastView } from '../common'
import { useUi } from '../../app/state'
import { audio, freeSpace, player, usePlayback } from '../../native/audio'
import { AudioButton, DESK, DT, LiveWave, ProblemCard, TrimWave, useMeasuredWidth } from './parts'
import { useRecorder, type Recorded } from './useRecorder'

/** The laptop fits the line into a five-line budget (26–33 px): long lines get smaller, never cut. */
export function readScale(text: string) {
  const n = text.length
  return (n > 220 ? 21 : n > 150 ? 24 : n > 90 ? 27 : 31) / 31
}

const MIC_STEPS =
  'Android: open Settings → Apps → Aquilla → Permissions → Microphone → Allow, then come back and tap Try again.'

/** "1:04.6" / "0:04.6", the laptop's clock with tenths. */
function tenths(s: number) {
  const v = Math.max(0, s)
  const m = Math.floor(v / 60)
  return `${m}:${(v - m * 60).toFixed(1).padStart(4, '0')}`
}

export function RecordScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const { lineId } = useParams('Record')
  const store = useProject()
  const audioStore = useAudio()
  const { ui } = useApp()
  const [uiState] = useUi()
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const file = chapter ? store.file(chapter.fileId) : undefined
  const lines = chapter ? store.chapterLines(chapter.id) : []
  const at = lines.findIndex((l) => l.id === lineId)
  const settings = audioStore.settings
  const playback = usePlayback()

  const [got, setGot] = useState<Recorded | undefined>()
  const [trim, setTrim] = useState<[number, number]>([0, 0])
  /** With a film, SOURCE is folded until READ ALOUD is tapped (the approved pick). */
  const [sourceWithFilm, setSourceWithFilm] = useState(false)
  const [leaving, setLeaving] = useState<(() => void) | undefined>()
  const [keepProblem, setKeepProblem] = useState<'space' | undefined>()
  const [waveBox, waveWidth] = useMeasuredWidth(320)

  /** Takes already saved or thrown away: the recorder's later, sharper report of them is ignored. */
  const settled = useRef(new Set<string>())
  const R = useRecorder(
    settings,
    (r) => {
      if (settled.current.has(r.file)) return
      setGot((old) => {
        // The sharper waveform read from the file arrives second: keep the trim the person may have set already
        if (!old || old.file !== r.file) setTrim([0, r.durationSec])
        return r
      })
      setKeepProblem(undefined)
    },
    (minutes) => ui.toast(`Stopped at ${minutes} minutes, the longest one take can be. It’s kept on this phone.`),
    () => lineId,
  )

  // Leaving or changing line: a take not saved yet asks first (the laptop's "unsaved take" dialog)
  const guard = (go: () => void) => {
    if (got) setLeaving(() => go)
    else go()
  }
  const goLine = (delta: number) => {
    const next = lines[at + delta]
    if (!next || R.phase === 'rec' || R.phase === 'count') return
    guard(() => {
      player.stop()
      nav.replace('Record', { lineId: next.id })
    })
  }
  const close = () => {
    if (R.phase === 'rec' || R.phase === 'count') return
    guard(() => {
      player.stop()
      nav.goBack()
    })
  }
  const swipe = usePan('x', {
    onEnd: (dx, _dy, vx) => {
      if (dx < -60 || vx < -600) goLine(1)
      else if (dx > 60 || vx > 600) goLine(-1)
    },
  })

  const recSince = useRef<number | undefined>(undefined)
  if (R.phase === 'rec' && recSince.current === undefined) recSince.current = Date.now()
  if (R.phase !== 'rec') recSince.current = undefined

  // the film's still can't follow a line that changed under it
  useEffect(() => setSourceWithFilm(false), [lineId])

  if (!line || !chapter || !file) {
    return (
      <View style={{ background: '#FFFFFF' }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 }}>
        <T t="body" color={p.quiet}>This line isn’t here any more.</T>
      </View>
    )
  }

  const takes = audioStore.takes(line.id)
  const canRecord = audioStore.canRecord
  const ref = line.kind === 'heading' ? `${chapter.title}, heading` : lineRef(chapter, line)
  const hasTarget = line.target.trim() !== ''
  const text = hasTarget ? line.target : ''
  const track = audioStore.recordTrack
  const reviewKey = got ? `review|${got.file}` : ''
  const film = audioStore.film(line.chapterId)
  const win = audioStore.window(line.id)
  const winLen = win ? win[1] - win[0] : 0
  // The film plays along from the moment recording starts; "Hide film" turns it off (shown again from the header)
  const filmShown = !!film && !!win && settings.showFilm
  // a line with nothing to read aloud yet keeps its source showing
  const showSource = !filmShown || sourceWithFilm || !hasTarget
  const reviewing = playback.key === reviewKey && playback.isPlaying
  const playingTake = audioStore.playing(line.id)
  const busy = R.phase === 'rec' || R.phase === 'count' || R.phase === 'saving'

  const keep = () => {
    if (!got) return
    if (got.sizeBytes * 2 > freeSpace()) {
      setKeepProblem('space')
      return
    }
    player.stop()
    settled.current.add(got.file)
    // the full waveform is read from the take's file the first time it is drawn, kept, and stored on the server
    const { take, approvedByMe, undo } = audioStore.keep(line.id, got, { trim, track, text: line.target })
    ui.toast(`${take.name} saved for ${ref}${approvedByMe ? ', approved by you' : ''}.`, { label: 'Undo', run: () => undo.run() })
    setGot(undefined)
    const next = lines[at + 1]
    if (settings.nextAfterKeep && next) setTimeout(() => nav.replace('Record', { lineId: next.id }), 350)
  }
  const retake = () => {
    if (got) {
      settled.current.add(got.file)
      audioStore.discard(got.file)
    }
    player.stop()
    setGot(undefined)
    setKeepProblem(undefined)
  }
  const upload = async () => {
    try {
      const path = (await audio()?.pickAudioFile()) ?? ''
      if (!path) return
      const a = audio()!
      const duration = await a.duration(path)
      const peaks = (await a.peaks(path, 320).catch(() => undefined)) ?? new Array(120).fill(0.3)
      setGot({ file: path, format: path.endsWith('.wav') ? 'wav' : 'm4a', durationSec: duration, sizeBytes: a.fileSize(path), peaks, levels: peaks })
      setTrim([0, duration])
      ui.toast('The file is ready. Listen, trim, then Save.')
    } catch {
      ui.toast('That file couldn’t be read as audio.')
    }
  }
  const generate = () => nav.navigate('Elsewhere', { title: 'AI voice take', text: 'Making an AI voice take (voice, delivery, tags) is part of the Voices and Library area. It opens here when that area is built.' })
  const listenBack = () => {
    if (!got) return
    if (reviewing) player.pause()
    else if (playback.key === reviewKey && playback.position < trim[1] - 0.05) player.resume()
    else void player.play({ key: reviewKey, source: got.file, from: trim[0], to: trim[1], label: 'Your new take' })
  }

  // ---- The instruments: only the middle changes from phase to phase (the laptop's order)
  let meter
  if (got) {
    const keptLen = trim[1] - trim[0]
    meter = (
      <View layout={{ gap: 8 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="check" size={14} color={DESK.emerald} />
          <DT size={12} color={DESK.sub}>Captured — review, then keep or retake.</DT>
        </View>
        <View ref={waveBox} style={{ background: DESK.takeWash, borderColor: DESK.takeEdge, cornerRadius: 6 }} layout={{ borderWidth: 1, paddingHorizontal: 6, overflow: 'hidden' }}>
          <TrimWave
            levels={got.wave ?? got.peaks}
            duration={got.durationSec}
            trim={trim}
            onTrim={setTrim}
            width={Math.max(40, waveWidth - 14)}
            height={filmShown ? 40 : 56}
            color={DESK.takeInk}
            lineColor={DESK.text}
            progress={playback.key === reviewKey ? playback.position / Math.max(0.01, got.durationSec) : -1}
          />
          <Pressable onPress={listenBack} style={{ background: '#FFFFFF', cornerRadius: 4, borderColor: DESK.line }} layout={{ position: 'absolute', left: 6, top: 6, width: 26, height: 26, borderWidth: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={reviewing ? 'pause' : 'play'} size={13} color={DESK.text} />
          </Pressable>
        </View>
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <DT size={11} mono color={DESK.sub}>{`${tenths(trim[0])} – ${tenths(trim[1])} · ${tenths(keptLen)}`}</DT>
          {trim[0] > 0.01 || trim[1] < got.durationSec - 0.01 ? (
            <Pressable onPress={() => setTrim([0, got.durationSec])} layout={{ height: 28, justifyContent: 'center' }}>
              <DT size={11} color={DESK.link}>Reset trim</DT>
            </Pressable>
          ) : (
            <DT size={11} color={DESK.sub}>drag a line to trim</DT>
          )}
        </View>
        {win ? <DurationBar used={keptLen} target={winLen} /> : null}
      </View>
    )
  } else if (R.phase === 'count') {
    meter = (
      <View layout={{ gap: 8 }}>
        <DT size={24} weight="medium" color="rgba(29,36,48,0.8)" align="center">{String(R.count)}</DT>
        <View style={{ background: DESK.takeWash, borderColor: DESK.takeEdge, cornerRadius: 6 }} layout={{ borderWidth: 1, height: filmShown ? 40 : 56 }} />
      </View>
    )
  } else if (R.phase === 'rec') {
    meter = (
      <View layout={{ gap: 8 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ background: DESK.recDot, cornerRadius: 4 }} layout={{ width: 8, height: 8 }} />
          <DT size={12} weight="medium" color={DESK.redText}>REC</DT>
          <DT size={18} mono color={DESK.text}>{tenths(R.elapsed)}</DT>
          <View layout={{ flex: 1 }} />
          <DT size={10} mono color={R.nearLimit ? DESK.amber : DESK.sub}>{`max ${Math.floor(R.limit / 60)}m`}</DT>
        </View>
        <View style={{ background: DESK.takeWash, borderColor: DESK.takeEdge, cornerRadius: 6 }} layout={{ borderWidth: 1, paddingHorizontal: 6, overflow: 'hidden' }}>
          <LiveWave levels={R.levels.current} elapsed={R.elapsed} spanSec={winLen || undefined} height={filmShown ? 40 : 56} />
        </View>
        {win ? <DurationBar used={R.elapsed} target={winLen} /> : null}
        {R.nearLimit ? <DT size={12} weight="medium" color={DESK.amber}>{`Stops by itself at ${Math.floor(R.limit / 60)}:00.`}</DT> : null}
      </View>
    )
  } else if (R.phase === 'saving') {
    meter = <DT size={12} color={DESK.sub}>Saving on this phone…</DT>
  } else if (playingTake) {
    // ready: the line's take, drawn as its timeline chip, then the timing bar against the target
    const len = playedLength(playingTake)
    meter = (
      <View layout={{ gap: 6 }}>
        <DT size={12} color={DESK.sub}>{`${playingTake.name} · ${len.toFixed(1)}s`}</DT>
        <TakeChip take={playingTake} height={filmShown ? 40 : 44} />
        {win ? <DurationBar used={len} target={winLen} /> : null}
      </View>
    )
  }

  // ---- The anchor button (and the alternatives below it), or a card in its place
  let anchor
  if (!canRecord) {
    anchor = (
      <ProblemCard icon="info" iconColor={p.quiet} title="You can listen, not record">
        <T t="small" color={p.slate}>Recording is for people who translate or record in this project, and it is off while a language is archived. Ask a project lead.</T>
      </ProblemCard>
    )
  } else if (got && keepProblem === 'space') {
    anchor = (
      <ProblemCard icon="circle-alert" iconColor={p.red} title="Not saved: this phone is out of space" actions={
        <>
          <AudioButton small label="Throw away" onPress={retake} layout={{ flex: 0, paddingHorizontal: 16 }} />
          <AudioButton small tone="blue" icon="rotate-ccw" label="Try again" onPress={keep} />
        </>
      }>
        <T t="small" color={p.slate}>The take is still here, not lost. Free some space on the phone, then try again.</T>
      </ProblemCard>
    )
  } else if (got) {
    anchor = (
      <View layout={{ flexDirection: 'row', gap: 10 }}>
        <BigButton kind="outline" icon="refresh-cw" label="Retake" onPress={retake} inRow />
        <BigButton kind="primary" label="Save" onPress={keep} inRow />
      </View>
    )
  } else if (R.problem) {
    const cards = {
      blocked: { title: 'The microphone is blocked', text: MIC_STEPS, retry: true },
      denied: { title: 'The microphone wasn’t allowed', text: 'Aquilla needs the microphone to record. Tap Try again and choose Allow.', retry: true },
      unsupported: { title: 'This phone can’t record here', text: 'The app couldn’t find a microphone it can use. Upload a recording instead.', retry: false },
      failed: { title: 'The recording didn’t start', text: 'Another app may be using the microphone. Close it, then try again.', retry: true },
      space: { title: 'This phone is nearly full', text: 'Free some space (about 40 MB), then try again. Nothing was recorded.', retry: true },
    } as const
    const c = cards[R.problem]
    anchor = (
      <View layout={{ gap: 8 }}>
        <ProblemCard icon="mic-off" iconColor={p.red} title={c.title} actions={c.retry ? <AudioButton small tone="blue" icon="mic" label="Try again" onPress={() => { R.setProblem(undefined); void R.start() }} /> : undefined}>
          <T t="small" color={p.slate}>{c.text}</T>
        </ProblemCard>
        <Alternatives showGenerate={hasTarget} onGenerate={generate} onUpload={upload} />
      </View>
    )
  } else {
    anchor = (
      <View layout={{ gap: 8 }}>
        {R.phase === 'rec' ? (
          <BigButton key="stop" kind="stop" icon="square" label="Stop" onPress={() => void R.stop()} />
        ) : R.phase === 'count' ? (
          <BigButton key="cancel" kind="outline" label="Cancel" onPress={R.cancelCount} />
        ) : (
          <BigButton key="record" kind="primary" icon="mic" label="Record" isDisabled={R.phase === 'saving'} onPress={() => void R.start()} />
        )}
        {R.phase === 'idle' ? <Alternatives showGenerate={hasTarget} onGenerate={generate} onUpload={upload} /> : null}
      </View>
    )
  }

  const counter = `${at + 1} / ${lines.length}${win ? ` · window ${winLen.toFixed(2)}s` : ''}`
  // the line set large, smaller for long lines so a verse fits (the laptop fits it into five lines)
  const readSize = Math.round((filmShown ? 19 : 24) * Math.max(0.78, readScale(text)) * (store.settings.textScale ?? 1))

  return (
    <View style={{ background: '#FFFFFF' }} layout={{ flex: 1, paddingTop: filmShown ? 0 : insets.top }}>
      {/* the film, full width at the top, with "Hide film" (playback only; a still until loaded) */}
      {filmShown ? (
        <View style={{ background: '#000000' }} layout={{ paddingTop: insets.top }}>
          <RecorderFilm lineId={line.id} recordingSince={recSince.current} reviewTake={got ? { key: reviewKey, trimStart: trim[0] } : undefined} onHide={() => audioStore.setSettings({ showFilm: false })} />
        </View>
      ) : null}

      {/* header: the line's name and ×; ‹ 3 / 45 · window 4.80s › (swipe it to change line) */}
      <View gestureRecognizers={[swipe]} layout={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32 }}>
          <DT size={15} weight="medium" color={DESK.text} numberOfLines={1} layout={{ flex: 1 }}>{ref}</DT>
          {film && win && !settings.showFilm ? (
            <Pressable onPress={() => audioStore.setSettings({ showFilm: true })} layout={{ height: 32, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Icon name="maximize-2" size={14} color="rgba(107,114,128,0.7)" />
              <DT size={12} color="rgba(107,114,128,0.8)">Show film</DT>
            </Pressable>
          ) : null}
          <Pressable onPress={close} isDisabled={R.phase === 'rec' || R.phase === 'count'} layout={{ width: 40, height: 36, alignItems: 'center', justifyContent: 'center', marginRight: -8 }}>
            <Icon name="x" size={20} color="rgba(107,114,128,0.6)" />
          </Pressable>
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -10 }}>
          <Pressable onPress={at > 0 && !busy ? () => goLine(-1) : undefined} style={{ opacity: at > 0 ? 1 : 0.35 }} layout={{ width: 36, height: 30, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="chevron-left" size={16} color="rgba(107,114,128,0.7)" />
          </Pressable>
          <DT size={11} mono color={win && winLen < 1.5 ? DESK.amber : DESK.sub}>{counter}</DT>
          <Pressable onPress={at < lines.length - 1 && !busy ? () => goLine(1) : undefined} style={{ opacity: at < lines.length - 1 ? 1 : 0.35 }} layout={{ width: 36, height: 30, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="chevron-right" size={16} color="rgba(107,114,128,0.7)" />
          </Pressable>
        </View>
      </View>

      <View style={{ background: DESK.line }} layout={{ height: 1 }} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingBottom: insets.bottom + 12 }}>
          {/* SOURCE (folded away while the film shows; READ ALOUD brings it back) */}
          {showSource ? (
            <View layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 }}>
              <DT size={11} weight="medium" upper color={DESK.faint}>Source</DT>
              <DT size={13} lineHeight={18} color={DESK.sub} numberOfLines={5} layout={{ marginTop: 2 }}>{line.source || '—'}</DT>
            </View>
          ) : null}

          {/* READ ALOUD · pencil · the speaker; the line, large */}
          <View layout={{ paddingHorizontal: 16, paddingTop: showSource ? 0 : 12 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32 }}>
              <Pressable onPress={filmShown ? () => setSourceWithFilm(!sourceWithFilm) : undefined} layout={{ height: 32, justifyContent: 'center' }}>
                <DT size={11} weight="medium" upper color={DESK.faint}>Read aloud</DT>
              </Pressable>
              {store.can('editTranslation') && hasTarget ? (
                <Pressable onPress={() => !busy && guard(() => nav.navigate('Editor', { lineId: line.id }))} layout={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="pencil" size={14} color="rgba(107,114,128,0.6)" />
                </Pressable>
              ) : null}
              <View layout={{ flex: 1 }} />
              {line.speaker ? <DT size={13} weight="medium" color={DESK.text} numberOfLines={1} layout={{ flexShrink: 1 }}>{line.speaker}</DT> : null}
            </View>
            {hasTarget ? (
              <DT size={readSize} weight="medium" lineHeight={Math.round(readSize * 1.25)} color={DESK.text} layout={{ marginTop: 4, marginBottom: 12 }}>
                {text}
              </DT>
            ) : (
              <View layout={{ marginTop: 4, marginBottom: 12, gap: 6 }}>
                <DT size={16} color={DESK.sub}>Not translated</DT>
                {store.can('editTranslation') ? (
                  <Pressable onPress={() => !busy && guard(() => nav.navigate('Editor', { lineId: line.id }))} layout={{ height: 32, justifyContent: 'center', alignSelf: 'flex-start' }}>
                    <DT size={13} weight="medium" color={DESK.link}>Write the translation</DT>
                  </Pressable>
                ) : null}
              </View>
            )}
          </View>

          {/* the instruments */}
          <View layout={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 12 }}>
            {meter}
            {anchor}
          </View>

          {/* Takes N · format · settings, then the takes */}
          <View style={{ background: DESK.line }} layout={{ height: 1 }} />
          <View style={{ background: '#FAFAFB' }} layout={{ paddingHorizontal: 16, height: 46, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <DT size={13} weight="medium" color={DESK.text}>Takes</DT>
            <DT size={13} mono color={DESK.sub}>{String(takes.length)}</DT>
            <View layout={{ flex: 1 }} />
            {/* every take of the line, with adding one from the Library */}
            <Pressable onPress={() => !busy && guard(() => nav.navigate('Takes', { lineId: line.id }))} layout={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="layers" size={16} color={DESK.sub} />
            </Pressable>
            {audioStore.tracks.length > 1 && canRecord ? (
              <Pressable onPress={() => nav.navigate('RecordTrack', { lineId: line.id })} layout={{ height: 36, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                <DT size={11} color={DESK.sub} numberOfLines={1}>{track === 'main' ? 'Main track' : (audioStore.tracks.find((t) => t.id === track)?.name ?? track)}</DT>
                <Icon name="chevron-down" size={12} color={DESK.sub} />
              </Pressable>
            ) : null}
            <View layout={{ height: 36, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {got ? <Icon name="lock" size={11} color="rgba(107,114,128,0.7)" /> : null}
              <DT size={10} mono color="rgba(107,114,128,0.75)">{settings.wav ? 'WAV' : 'COMPRESSED'}</DT>
            </View>
            {canRecord ? (
              <Pressable onPress={() => nav.navigate('RecordSettings', { locked: !!got })} layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center', marginRight: -10 }}>
                <Icon name="sliders-horizontal" size={16} color={DESK.sub} />
              </Pressable>
            ) : null}
          </View>
          <View style={{ background: '#FAFAFB' }} layout={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8, minHeight: 80 }}>
            {takes.length === 0 ? (
              <DT size={12} color={DESK.sub} layout={{ paddingTop: 8 }}>No takes yet — record one and it lands here.</DT>
            ) : (
              takes.map((t) => <TakeRow key={t.id} take={t} plays={playingTake?.id === t.id} />)
            )}
          </View>
        </ScrollViewContent>
      </ScrollView>

      {leaving ? <UnsavedTake reference={ref} seconds={trim[1] - trim[0]} onKeep={() => { const go = leaving; setLeaving(undefined); keep(); setTimeout(go, 60) }} onThrow={() => { const go = leaving; setLeaving(undefined); retake(); go() }} onCancel={() => setLeaving(undefined)} /> : null}
      <ToastView ui={uiState} uiStore={ui} />
    </View>
  )
}

/** The anchor button, always 52 high and full width: pale-blue primary, outline, or the pale-red Stop. */
function BigButton({ kind, label, icon, onPress, isDisabled, inRow }: { kind: 'primary' | 'outline' | 'stop'; label: string; icon?: IconName; onPress: () => void; isDisabled?: boolean; /** Shares a row with another button. */ inRow?: boolean }) {
  const fill = kind === 'primary' ? DESK.primary : kind === 'stop' ? DESK.stopWash : '#FFFFFF'
  const ink = kind === 'primary' ? DESK.primaryInk : kind === 'stop' ? DESK.stopInk : DESK.text
  return (
    <Pressable
      onPress={onPress}
      isDisabled={isDisabled}
      pressedScale={0.98}
      style={{ background: fill, borderColor: kind === 'outline' ? DESK.line : fill, cornerRadius: 8, opacity: isDisabled ? 0.5 : 1 }}
      layout={{ ...(inRow ? { flex: 1 } : {}), height: 52, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}
    >
      {icon ? <Icon name={icon} size={17} color={ink} /> : null}
      <DT size={15} weight="medium" color={ink}>{label}</DT>
    </Pressable>
  )
}

/** "Generate voice" and Upload: two equal outline buttons under Record (idle only). */
function Alternatives({ showGenerate, onGenerate, onUpload }: { showGenerate: boolean; onGenerate: () => void; onUpload: () => void }) {
  const b = (icon: IconName, label: string, onPress: () => void) => (
    <Pressable onPress={onPress} style={{ background: 'rgba(239,240,241,0.3)', borderColor: DESK.line, cornerRadius: 8 }} layout={{ flex: 1, height: 40, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      <Icon name={icon} size={14} color={DESK.sub} />
      <DT size={13} color={DESK.sub}>{label}</DT>
    </Pressable>
  )
  return (
    <View layout={{ flexDirection: 'row', gap: 8 }}>
      {showGenerate ? b('sparkles', 'Generate voice', onGenerate) : null}
      {b('upload', 'Upload', onUpload)}
    </View>
  )
}

/**
 * The laptop's DurationBar: what is kept against the line's window in the film. Green while it fits, red once it
 * runs over ("+1.0s"), with the target's mark; the clock under it.
 */
export function DurationBar({ used, target }: { used: number; target: number }) {
  const over = used - target
  const r = target > 0 ? used / Math.max(used, target) : 0
  const mark = target > 0 ? target / Math.max(used, target) : 1
  const isOver = over > 0.05
  return (
    <View>
      <View style={{ background: DESK.durTrack, cornerRadius: 4 }} layout={{ height: 8, overflow: 'hidden' }}>
        <View style={{ background: isOver ? DESK.red : DESK.take, cornerRadius: 4 }} layout={{ height: 8, width: `${Math.min(100, Math.max(0, r * 100))}%` }} />
        <View style={{ background: 'rgba(29,36,48,0.35)' }} layout={{ position: 'absolute', top: 0, bottom: 0, width: 1, left: `${Math.min(99.7, mark * 100)}%` }} />
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', marginTop: 4, gap: 6 }}>
        <DT size={12} color={isOver ? DESK.red : DESK.sub}>{tenths(used)}</DT>
        <View layout={{ flex: 1 }} />
        {isOver ? <DT size={12} color={DESK.red}>{`+${over.toFixed(1)}s`}</DT> : null}
        <DT size={12} color={DESK.sub}>{`target ${tenths(target)}`}</DT>
      </View>
    </View>
  )
}

/** A take drawn as its timeline chip: the track's green wash, the full waveform, ✓✓ when approved (violet for AI). */
function TakeChip({ take, height }: { take: Take; height: number }) {
  const audio = useAudio()
  const ai = take.by === 'ai'
  const approved = audio.isApproved(take)
  return (
    <View style={{ background: ai ? DESK.aiWash : DESK.takeWash, borderColor: ai ? '#D8C6FF' : DESK.takeEdge, cornerRadius: 6 }} layout={{ borderWidth: 1, height, paddingHorizontal: 6, paddingVertical: 3, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Waveform peaks={audio.waveform(take)} color={ai ? DESK.ai : DESK.takeInk} layout={{ flex: 1, height: height - 8 }} />
      {approved ? <Icon name="check-check" size={14} color={DESK.takeInk} /> : null}
    </View>
  )
}

/**
 * A take row (TakesStrip): play, a small full waveform, the name, its length, the validate ticks, use this take, and
 * delete. The take that plays for the line is circled in green (violet for an AI voice). Tapping the name opens the
 * take's menu (rename, the Station, everything else).
 */
function TakeRow({ take, plays }: { take: Take; plays: boolean }) {
  const audio = useAudio()
  const nav = useNav()
  const { ui } = useApp()
  const playback = usePlayback()
  const key = `take|${take.id}`
  const isPlaying = playback.key === key && playback.isPlaying
  const ai = take.by === 'ai'
  const approved = audio.isApproved(take)
  const mine = audio.approvedByMe(take)
  const toggle = () => {
    const source = audio.source(take)
    if (isPlaying) player.pause()
    else if (source) void player.play({ key, source, from: take.trim[0], to: take.trim[1], label: take.name, edits: playEdits(take) })
    else ui.toast('This take can’t play until the phone is back online.')
  }
  const validate = () => {
    if (!audio.canApprove) return ui.toast('Approving is for Reviewers and up.')
    const why = mine ? undefined : audio.whyNotApprove(take)
    if (why) return ui.toast(why)
    audio.setApproved(take.id, !mine)
    ui.toast(mine ? 'Your approval is taken back.' : `${take.name} approved.`)
  }
  const ring = plays ? (ai ? 'rgba(142,81,255,0.6)' : 'rgba(0,188,125,0.6)') : '#E4E4E6'
  const wash = plays ? (ai ? 'rgba(142,81,255,0.1)' : 'rgba(0,188,125,0.1)') : 'rgba(239,240,241,0.3)'
  const send = audio.sendState(take.id)
  return (
    <View style={{ background: wash, borderColor: ring, cornerRadius: 6 }} layout={{ borderWidth: 1, height: 44, paddingLeft: 2, paddingRight: 2, flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8 }}>
      <Pressable onPress={toggle} layout={{ width: 36, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={isPlaying ? 'pause' : 'play'} size={15} color={DESK.text} />
      </Pressable>
      <View style={{ background: ai ? '#E6DAFF' : DESK.takeThumb, cornerRadius: 4 }} layout={{ width: 56, height: 22, paddingHorizontal: 3, paddingVertical: 1 }}>
        <Waveform peaks={audio.waveform(take)} color={ai ? DESK.ai : DESK.takeInk} progress={isPlaying || playback.key === key ? (playback.position - take.trim[0]) / Math.max(0.01, take.trim[1] - take.trim[0]) : -1} layout={{ flex: 1 }} />
      </View>
      <Pressable onPress={() => nav.navigate('TakeMenu', { takeId: take.id })} layout={{ flex: 1, minWidth: 0, height: 40, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4 }}>
        <DT size={13} weight="medium" color={DESK.text} numberOfLines={1} layout={{ flexShrink: 1 }}>{take.name}</DT>
        <DT size={12} color="rgba(107,114,128,0.7)">{`${playedLength(take).toFixed(1)}s`}</DT>
        {send === 'refused' ? <Icon name="circle-alert" size={13} color={DESK.red} /> : send !== 'sent' ? <Icon name="cloud" size={13} color="rgba(107,114,128,0.45)" /> : null}
      </Pressable>
      <Pressable onPress={validate} layout={{ width: 34, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="check-check" size={16} color={approved ? DESK.takeInk : 'rgba(107,114,128,0.45)'} />
      </Pressable>
      {!plays && audio.canRecord ? (
        <Pressable onPress={() => { const u = audio.choose(take.id); if (u) ui.toast(`${take.name} plays for the line now.`, { label: 'Undo', run: () => u.run() }) }} layout={{ width: 34, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="check" size={16} color="rgba(107,114,128,0.6)" />
        </Pressable>
      ) : null}
      {audio.canRecord ? (
        <Pressable onPress={() => { const u = audio.remove(take.id); if (u) ui.toast(`${take.name} deleted.`, { label: 'Undo', run: () => u.run() }) }} layout={{ width: 34, height: 40, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="trash-2" size={15} color="rgba(107,114,128,0.6)" />
        </Pressable>
      ) : null}
    </View>
  )
}

/** The laptop's "unsaved take" dialog: asked before leaving or changing line with a take not saved yet. */
function UnsavedTake({ reference, seconds, onKeep, onThrow, onCancel }: { reference: string; seconds: number; onKeep: () => void; onThrow: () => void; onCancel: () => void }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const down = usePan('y', { onEnd: (_dx, dy) => (dy > 60 ? onCancel() : undefined) })
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' }}>
      <Pressable onPress={onCancel} pressedScale={1} style={{ background: p.scrim }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View gestureRecognizers={[down]} style={{ background: '#FFFFFF', cornerRadius: 16 }} layout={{ paddingTop: 16, paddingHorizontal: 16, paddingBottom: insets.bottom + 16, gap: 6 }}>
        <DT size={16} weight="medium" color={DESK.text}>Unsaved take</DT>
        <DT size={13} color={DESK.sub}>{`${reference}, ${seconds.toFixed(1)} s, not saved yet. Discarding it can’t be undone.`}</DT>
        <View layout={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
          <BigButton kind="outline" label="Discard" onPress={onThrow} inRow />
          <BigButton kind="primary" label="Save take" onPress={onKeep} inRow />
        </View>
      </View>
    </View>
  )
}

