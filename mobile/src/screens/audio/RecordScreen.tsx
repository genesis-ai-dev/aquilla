'use no memo'
// Area 5: the recorder (mock-ups m-record, -count, -rec, -review, -trim, -kept, -leave, -offline, -blocked,
// -reviewer, -savefail, -limit). A full page in the spirit of LangQuest: × and ‹ the reference › on top, the source
// folded on its pale blue panel, the words to read set large, and one big plum button in thumb reach. Tap to start
// (after a 3-2-1, q207), tap to stop, listen back, trim with two handles, then Keep (and go to the next line, q208)
// or Retake. Every take is a file on the phone first and uploads later, so recording works offline.

import { RecorderFilm } from './FilmPanel'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { clock, sizeWords } from '../../data/audio'
import { lineRef } from '../../data/types'
import { useApp, useAudio, useProject } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { usePan } from '../../ui/gestures'
import { ToastView } from '../common'
import { useUi } from '../../app/state'
import { audio, freeSpace, player, usePlayback } from '../../native/audio'
import { AudioButton, BigRecordButton, LiveWave, PlayCircle, ProblemCard, SideButton, TimeBar, TrimWave, useMeasuredWidth } from './parts'
import { useRecorder, type Recorded } from './useRecorder'

/** Literata 31 for short lines, smaller for long ones (27, 24, 21), so a verse fits without scrolling. */
export function readScale(text: string) {
  const n = text.length
  return (n > 220 ? 21 : n > 150 ? 24 : n > 90 ? 27 : 31) / 31
}

const MIC_STEPS =
  'Android: open Settings → Apps → Aquilla → Permissions → Microphone → Allow, then come back and tap Try again.'

/** The kept message lives across the move to the next line (the screen is replaced, not kept). */
let lastKept: { text: string; undo: () => void; at: number } | undefined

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
  const [sourceOpen, setSourceOpen] = useState(true)
  const [leaving, setLeaving] = useState<(() => void) | undefined>()
  const [kept, setKept] = useState(lastKept && Date.now() - lastKept.at < 6000 ? lastKept : undefined)
  const [keepProblem, setKeepProblem] = useState<'space' | undefined>()
  const [waveBox, waveWidth] = useMeasuredWidth(260)

  useEffect(() => {
    if (!kept) return
    const t = setTimeout(() => {
      lastKept = undefined
      setKept(undefined)
    }, 6000)
    return () => clearTimeout(t)
  }, [kept])

  const R = useRecorder(
    settings,
    (r) => {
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

  // Leaving or changing line: a take not kept yet asks first (m-record-leave)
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
  const close = () =>
    guard(() => {
      player.stop()
      nav.goBack()
    })
  const swipe = usePan('x', {
    onEnd: (dx, _dy, vx) => {
      if (dx < -60 || vx < -600) goLine(1)
      else if (dx > 60 || vx > 600) goLine(-1)
    },
  })

  if (!line || !chapter || !file) {
    return (
      <View style={{ background: p.paper }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 }}>
        <T t="body" color={p.quiet}>This line isn’t here any more.</T>
      </View>
    )
  }

  const takes = audioStore.takes(line.id)
  const canRecord = audioStore.canRecord
  const ref = line.kind === 'heading' ? `${chapter.title}, heading` : lineRef(chapter, line)
  const hasTarget = line.target.trim() !== ''
  const text = hasTarget ? line.target : line.source
  const track = audioStore.recordTrack
  const trackName = track === 'main' ? 'main track' : (audioStore.tracks.find((t) => t.id === track)?.name ?? track).toLowerCase()
  const reviewKey = got ? `review|${got.file}` : ''
  // The film plays along from the moment recording starts (m-record-film)
  const filmShown = !!audioStore.film(line.chapterId) && !!audioStore.window(line.id) && settings.showFilm
  const recSince = useRef<number | undefined>(undefined)
  if (R.phase === 'rec' && recSince.current === undefined) recSince.current = Date.now()
  if (R.phase !== 'rec') recSince.current = undefined
  const reviewing = playback.key === reviewKey && playback.isPlaying
  const advance = settings.nextAfterKeep && at < lines.length - 1
  // A timed line (m-record-film-idle, -film, -film-amber, -film-over): the take should fit its window in the film
  const win = audioStore.window(line.id)
  const winLen = win ? Math.round((win[1] - win[0]) * 10) / 10 : 0

  const keep = () => {
    if (!got) return
    if (got.sizeBytes * 2 > freeSpace()) {
      setKeepProblem('space')
      return
    }
    player.stop()
    const { take, approvedByMe, undo } = audioStore.keep(line.id, got, { trim, track, text })
    const message = `${take.name} kept for ${ref}${approvedByMe ? ', approved by you' : ''}.`
    lastKept = { text: message, undo: undo.run, at: Date.now() }
    setKept(lastKept)
    setGot(undefined)
    const next = lines[at + 1]
    if (settings.nextAfterKeep && next) setTimeout(() => nav.replace('Record', { lineId: next.id }), 350)
  }
  const retake = () => {
    if (got) audioStore.discard(got.file)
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
      const peaks = (await a.peaks(path, 120).catch(() => undefined)) ?? new Array(120).fill(0.3)
      setGot({ file: path, format: path.endsWith('.wav') ? 'wav' : 'm4a', durationSec: duration, sizeBytes: a.fileSize(path), peaks, levels: peaks })
      setTrim([0, duration])
      ui.toast('The file is ready. Listen, trim, then Keep.')
    } catch {
      ui.toast('That file couldn’t be read as audio.')
    }
  }
  const listenBack = () => {
    if (!got) return
    if (reviewing) player.pause()
    else if (playback.key === reviewKey && playback.position < trim[1] - 0.05) player.resume()
    else void player.play({ key: reviewKey, source: got.file, from: trim[0], to: trim[1], label: 'Your new take' })
  }

  // ---- The bottom: one of the button row, the new take, or a card in place of the button
  let bottom
  if (!canRecord) {
    bottom = (
      <ProblemCard icon="info" iconColor={p.quiet} title="You can listen, not record">
        <T t="small" color={p.slate}>Recording is for people who translate or record in this project, and it is off while a language is archived. Ask a project lead.</T>
        {takes.length > 0 ? <AudioButton small icon="layers" label={`Listen to the ${takes.length} take${takes.length > 1 ? 's' : ''}`} onPress={() => nav.navigate('Takes', { lineId: line.id })} layout={{ flex: 0, marginTop: 8 }} /> : null}
      </ProblemCard>
    )
  } else if (got && keepProblem === 'space') {
    bottom = (
      <ProblemCard icon="circle-alert" iconColor={p.red} title="Not saved: this phone is out of space" actions={
        <>
          <PlayCircle soft size={46} isPlaying={reviewing} onPress={listenBack} />
          <AudioButton small label="Throw away" onPress={retake} layout={{ flex: 0, paddingHorizontal: 16 }} />
          <AudioButton small tone="plum" icon="rotate-ccw" label="Try again" onPress={keep} />
        </>
      }>
        <T t="small" color={p.slate}>The take is still here, not lost. Free some space on the phone, then try again.</T>
      </ProblemCard>
    )
  } else if (got) {
    const changed = trim[0] > 0.01 || trim[1] < got.durationSec - 0.01
    const keptLen = trim[1] - trim[0]
    const over = win ? keptLen - winLen : 0
    bottom = (
      <View>
        {win ? (
          <View>
            <View layout={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <T t="meta" color={p.quiet}>{`${keptLen.toFixed(1)} s of ${winLen.toFixed(1)} s`}</T>
              {over > 0.05 ? <T t="metaStrong" color={p.amber}>{`${over.toFixed(1)} s too long`}</T> : <T t="metaStrong" color={p.plum}>Fits the film</T>}
            </View>
            <TimeBar used={keptLen} window={winLen} />
          </View>
        ) : null}
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <PlayCircle isPlaying={reviewing} onPress={listenBack} />
          <View ref={waveBox} layout={{ flex: 1, marginHorizontal: 10 }}>
            <TrimWave
              levels={got.peaks}
              duration={got.durationSec}
              trim={trim}
              onTrim={setTrim}
              width={waveWidth}
              progress={playback.key === reviewKey ? playback.position / Math.max(0.01, got.durationSec) : -1}
            />
          </View>
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2, marginBottom: 10, minHeight: 30 }}>
          <T t="meta" color={p.quiet}>{`Keeps ${trim[0].toFixed(1)}–${trim[1].toFixed(1)} s (${(trim[1] - trim[0]).toFixed(1)} s)`}</T>
          {changed ? (
            <Pressable onPress={() => setTrim([0, got.durationSec])} layout={{ height: 30, justifyContent: 'center' }}>
              <T t="metaStrong" color={p.blue}>Reset trim</T>
            </Pressable>
          ) : null}
        </View>
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <AudioButton icon="rotate-ccw" label="Retake" onPress={retake} />
          <AudioButton tone="plum" icon="check" label={advance ? 'Keep, next line' : 'Keep'} onPress={keep} layout={{ flex: 1.6 }} />
        </View>
        <View layout={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginTop: 12 }}>
          <T t="small" color={p.quiet} layout={{ flex: 1 }}>
            {`${sizeWords(got.sizeBytes)} · ${audioStore.status.online ? 'saved on this phone, then sent' : 'saved on this phone; sends when back online'}`}
          </T>
          <Pressable onPress={() => nav.navigate('Takes', { lineId: line.id })}>
            <T t="metaStrong" color={p.blue}>{`Takes on this line · ${takes.length}`}</T>
          </Pressable>
        </View>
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
    bottom = (
      <ProblemCard icon="mic-off" iconColor={p.red} title={c.title} actions={
        <>
          {c.retry ? <AudioButton small tone="plum" icon="mic" label="Try again" onPress={() => { R.setProblem(undefined); void R.start() }} /> : null}
          <AudioButton small icon="upload" label="Upload a file" onPress={upload} />
        </>
      }>
        <T t="small" color={p.slate}>{c.text}</T>
      </ProblemCard>
    )
  } else {
    const idleWords = R.phase === 'saving' ? 'Saving on this phone…' : takes.length ? `This line has ${takes.length} take${takes.length > 1 ? 's' : ''}. A new one becomes the one that plays.` : 'Tap the button and read the words above.'
    bottom = (
      <View>
        {R.phase === 'rec' ? (
          <View>
            <LiveWave levels={R.live} />
            <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, marginBottom: 16 }}>
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <View style={{ background: p.red, cornerRadius: 4 }} layout={{ width: 8, height: 8 }} />
                <T t="metaStrong" color={p.red}>Recording</T>
              </View>
              <T t="meta" color={R.nearLimit ? p.amber : p.quiet}>
                {`${R.nearLimit ? `Stops at ${Math.floor(R.limit / 60)}:00 · ` : ''}${clock(R.elapsed)}${win ? ` of ${clock(winLen)}` : ''}`}
              </T>
            </View>
            {win ? <TimeBar used={R.elapsed} window={winLen} /> : null}
          </View>
        ) : (
          <View layout={{ alignItems: 'center', gap: 6, marginBottom: 14, minHeight: 70, justifyContent: 'flex-end' }}>
            {kept ? (
              <Pressable
                onPress={() => {
                  kept.undo()
                  lastKept = undefined
                  setKept(undefined)
                }}
                style={{ background: p.plumSoft, cornerRadius: 16 }}
                layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 14, alignSelf: 'stretch' }}
              >
                <Icon name="check" size={18} color={p.plum} />
                <T t="small" color={p.ink} layout={{ flex: 1 }}>{kept.text}</T>
                <T t="metaStrong" color={p.blue}>Undo</T>
              </Pressable>
            ) : (
              <T t="meta" color={p.quiet} align="center">{win ? `This line lasts ${winLen.toFixed(1)} s in the film.\n${idleWords}` : idleWords}</T>
            )}
            {R.phase === 'idle' && hasTarget ? (
              <Pressable onPress={() => nav.navigate('Elsewhere', { title: 'AI voice take', text: 'Making an AI voice take (voice, delivery, tags) is part of the Voices and Library area. It opens here when that area is built.' })} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 34 }}>
                <Icon name="sparkles" size={16} color={p.violet} />
                <T t="metaStrong" color={p.violet}>Or make an AI voice take</T>
              </Pressable>
            ) : null}
          </View>
        )}
        <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <SideButton icon="upload" label="Upload" isDisabled={R.phase === 'rec' || R.phase === 'saving'} onPress={upload} />
          <BigRecordButton
            mode={R.phase === 'rec' ? 'stop' : R.phase === 'count' ? 'count' : 'record'}
            count={R.count}
            isDisabled={R.phase === 'saving'}
            onPress={() => (R.phase === 'rec' ? void R.stop() : R.phase === 'idle' ? void R.start() : undefined)}
          />
          {R.phase === 'count' ? (
            <SideButton icon="x" label="Cancel" onPress={R.cancelCount} />
          ) : (
            <SideButton icon="layers" label={`Takes · ${takes.length}`} isDisabled={R.phase === 'rec'} onPress={() => nav.navigate('Takes', { lineId: line.id })} />
          )}
        </View>
      </View>
    )
  }

  return (
    <View style={{ background: p.paper }} layout={{ flex: 1, paddingTop: insets.top }}>
      {/* .hd — × · ‹ the reference, "9 of 11 · main track ▾" › · settings */}
      <View gestureRecognizers={[swipe]} layout={{ height: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 6 }}>
        <RoundButton icon="x" onPress={close} />
        <View layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, minWidth: 0 }}>
          <RoundButton icon="chevron-left" plain size={38} onPress={at > 0 ? () => goLine(-1) : undefined} />
          <Pressable onPress={canRecord ? () => nav.navigate('RecordTrack', { lineId: line.id }) : undefined} layout={{ alignItems: 'center', minWidth: 0, flexShrink: 1 }}>
            <T t="editorRef" color={p.ink} numberOfLines={1}>{ref}</T>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
              <T t="dockSub" color={p.quiet} numberOfLines={1}>{`${at + 1} of ${lines.length} · ${trackName}`}</T>
              {canRecord ? <Icon name="chevron-down" size={13} color={p.quiet} /> : null}
            </View>
          </Pressable>
          <RoundButton icon="chevron-right" plain size={38} onPress={at < lines.length - 1 ? () => goLine(1) : undefined} />
        </View>
        {canRecord ? <RoundButton icon="settings-2" onPress={() => nav.navigate('RecordSettings', { locked: !!got })} /> : <View layout={{ width: 42 }} />}
      </View>

      {/* .rc-film — the line's scene in the film, playback only (q214: a still until it is loaded) */}
      <RecorderFilm lineId={line.id} recordingSince={recSince.current} reviewTake={got ? { key: reviewKey, trimStart: trim[0] } : undefined} />
      <View layout={{ height: 12 }} />
      {/* .rc-src — the source on its pale blue panel, with its play and the fold */}
      <View style={{ background: p.wash, cornerRadius: 22 }} layout={{ marginHorizontal: 12, paddingTop: 4, paddingBottom: sourceOpen ? 14 : 4, paddingLeft: 18, paddingRight: 8 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', height: 40, gap: 8 }}>
          <T t="label" color={p.quiet}>{hasTarget ? sourceName(file.sourceLanguage) : 'Reference'}</T>
          <Icon name="volume-2" size={18} color={p.quiet} />
          <View layout={{ flex: 1 }} />
          <RoundButton icon={sourceOpen ? 'chevron-up' : 'chevron-down'} plain size={38} onPress={() => setSourceOpen(!sourceOpen)} />
        </View>
        {sourceOpen ? (
          <T t="source" color={p.slate} numberOfLines={line.source.length > 150 ? 3 : undefined} layout={{ paddingRight: 10 }}>{line.source}</T>
        ) : null}
      </View>

      {/* .rc-read — "Read aloud in Orrin" · Edit text, then the words, large */}
      <View layout={{ flex: 1, paddingTop: 12, paddingHorizontal: 24, minHeight: 0, overflow: 'hidden' }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40 }}>
          <Icon name="mic" size={16} color={p.plum} />
          <T t="label" color={p.quiet} layout={{ flex: 1 }} numberOfLines={1}>
            {hasTarget ? `Read aloud in ${file.targetLanguage}` : `No ${file.targetLanguage} text yet: reading the source`}
          </T>
          {store.can('editTranslation') ? (
            <Pressable onPress={() => guard(() => nav.navigate('Editor', { lineId: line.id }))} layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 40 }}>
              <Icon name="pencil" size={15} color={p.blue} />
              <T t="metaStrong" color={p.blue}>Edit text</T>
            </Pressable>
          ) : null}
        </View>
        {filmShown ? (
          // with the film above, a long line scrolls rather than being cut off
          <ScrollView layout={{ flex: 1 }}>
            <ScrollViewContent>
              <T t="readAloud" scale={readScale(text) * (store.settings.textScale ?? 1) * 0.8} color={p.ink} layout={{ marginTop: 6 }}>{text}</T>
            </ScrollViewContent>
          </ScrollView>
        ) : (
          <T t="readAloud" scale={readScale(text) * (store.settings.textScale ?? 1)} color={p.ink} layout={{ marginTop: 6 }}>{text}</T>
        )}
      </View>

      <View layout={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 18, paddingTop: 8 }}>{bottom}</View>

      {leaving ? <KeepThisTake reference={ref} seconds={trim[1] - trim[0]} onKeep={() => { const go = leaving; setLeaving(undefined); keep(); setTimeout(go, 60) }} onThrow={() => { const go = leaving; setLeaving(undefined); retake(); go() }} onCancel={() => setLeaving(undefined)} /> : null}
      <ToastView ui={uiState} uiStore={ui} />
    </View>
  )
}

/** "English (WEB)" → "English". */
function sourceName(language: string) {
  return language.replace(/\s*\(.*\)$/, '')
}

/** "Keep this take?" (m-record-leave): asked before leaving or changing line with a take not kept yet. */
function KeepThisTake({ reference, seconds, onKeep, onThrow, onCancel }: { reference: string; seconds: number; onKeep: () => void; onThrow: () => void; onCancel: () => void }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const down = usePan('y', { onEnd: (_dx, dy) => (dy > 60 ? onCancel() : undefined) })
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' }}>
      <Pressable onPress={onCancel} pressedScale={1} style={{ background: p.scrim }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View gestureRecognizers={[down]} style={{ background: p.sheet, cornerRadius: 30 }} layout={{ paddingTop: 10, paddingHorizontal: 16, paddingBottom: insets.bottom + 16 }}>
        <View style={{ background: p.track, cornerRadius: 3 }} layout={{ width: 40, height: 5, alignSelf: 'center', marginBottom: 12 }} />
        <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
          <View layout={{ flex: 1 }}>
            <T t="sheetTitle" color={p.ink}>Keep this take?</T>
            <T t="sheetSub" color={p.quiet} layout={{ marginTop: 3 }}>{`${reference}, ${seconds.toFixed(1)} s, not kept yet`}</T>
          </View>
          <RoundButton icon="x" size={36} iconSize={19} onPress={onCancel} />
        </View>
        <T t="hint" color={p.quiet} layout={{ paddingHorizontal: 6, paddingTop: 12, paddingBottom: 16 }}>Throwing it away can’t be undone.</T>
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <AudioButton label="Throw it away" onPress={onThrow} />
          <AudioButton tone="plum" label="Keep it" onPress={onKeep} />
        </View>
      </View>
    </View>
  )
}
