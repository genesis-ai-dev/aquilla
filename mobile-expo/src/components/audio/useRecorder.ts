// The count-in, the microphone, the live waveform, elapsed time and the length limit, shared by the recorder and
// Record the chapter. A take is a file on the phone from the first second (the native side streams to disk), so
// a dropped connection never matters; uploading is the audio store's job after Keep.

import { useApp } from '../../state/app'
import { useEffect, useRef, useState } from 'react'
import { countdownStep, lengthLimitSec, resample, type AudioSettings, type NewRecording } from '../../data/audio'
import { audio, filePeaks, freeSpace, micAccess, projectRecordingsDir, type MicAccess } from '../../platform/audio'
import { binsFor } from '../../data/peaks'
import { scaleToLoudest } from '../../data/liveWave'

export type RecPhase = 'idle' | 'count' | 'rec' | 'saving'

/** Why the big button can't record: each gets its own card. */
export type RecProblem = 'blocked' | 'denied' | 'unsupported' | 'failed' | 'space'

export type Recorded = NewRecording & {
  /** Every level measured while recording, LEVELS_PER_SEC a second (data/liveWave.ts): Record the chapter snaps its marks to these. */
  levels: number[]
  /**
   * The take's full waveform for the review after Stop: the live levels at first, then the file's own shape read at
   * the timeline's detail (20 a second, data/peaks.ts binsFor), both scaled to the loudest point as on the laptop.
   */
  wave?: number[]
}

const TICK_MS = 100
const PEAKS = 120
/** Below this much free space, recording is refused up front (a 30-minute compressed take is about 15 MB). */
const MIN_FREE_BYTES = 40 * 1024 * 1024

/** `lineId` says which line a take is for (a killed app brings it back there); the Library's recorder has none. */
export function useRecorder(settings: AudioSettings, onDone: (r: Recorded) => void, onLimit: (minutes: number) => void, lineId?: () => string | undefined) {
  const { session } = useApp()
  const [phase, setPhase] = useState<RecPhase>('idle')
  const [count, setCount] = useState(0)
  const [problem, setProblem] = useState<RecProblem | undefined>()
  const [live, setLive] = useState<number[]>([])
  const [elapsed, setElapsed] = useState(0)
  const levels = useRef<number[]>([])
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const countTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const path = useRef('')
  const latest = useRef({ onDone, onLimit, settings, lineId })
  latest.current = { onDone, onLimit, settings, lineId }
  const limit = lengthLimitSec(settings.wav)

  const clear = () => {
    if (timer.current !== undefined) clearInterval(timer.current)
    if (countTimer.current !== undefined) clearInterval(countTimer.current)
    timer.current = undefined
    countTimer.current = undefined
  }

  const stop = async () => {
    const a = audio()
    if (!a || phase !== 'rec') return
    clear()
    setPhase('saving')
    try {
      // the last tick's worth, measured after the screen last asked
      for (const v of a.recordingLevels()) levels.current.push(v)
      const r = await a.stopRecording()
      session.recordingEnded(r.path)
      const measured = levels.current
      const rec: Recorded = {
        file: r.path,
        format: latest.current.settings.wav ? 'wav' : 'm4a',
        durationSec: r.durationSec,
        sizeBytes: r.sizeBytes,
        // The phone's own measurements first; a sharper shape read from the file replaces them when it can
        peaks: resample(measured, PEAKS),
        levels: measured,
        wave: scaleToLoudest(measured.length ? measured : [0]),
      }
      setPhase('idle')
      latest.current.onDone(rec)
      const sharper = await filePeaks(r.path, binsFor(r.durationSec))
      if (sharper && sharper.some((v) => v > 0)) latest.current.onDone({ ...rec, peaks: resample(sharper, PEAKS), wave: scaleToLoudest(sharper) }) // with a floor: a near-silent take stays flat
    } catch {
      setPhase('idle')
      setProblem('failed')
    }
  }

  const begin = async () => {
    const a = audio()
    if (!a) {
      setProblem('unsupported')
      setPhase('idle')
      return
    }
    // Compressed takes are AAC in ADTS frames (.aac): unlike an .m4a, the file stays playable if the app is killed mid-take
    const ext = latest.current.settings.wav ? 'wav' : 'aac'
    // in the project's own folder (platform/audio.ts), so its unused files can be swept without touching another's
    path.current = `${projectRecordingsDir(session.open.kind === 'open' ? session.open.projectId : undefined)}/rec-${Date.now().toString(36)}.${ext}`
    try {
      await a.startRecording(path.current, latest.current.settings.wav ? 'wav' : 'compressed')
      // Where it is for, in case the app is killed mid-take (it comes back as a recovered take there)
      session.recordingStarted(path.current, latest.current.lineId?.())
    } catch {
      setProblem('failed')
      setPhase('idle')
      return
    }
    levels.current = []
    setLive([])
    setElapsed(0)
    setPhase('rec')
    timer.current = setInterval(() => {
      // every 20 ms level the microphone measured since the last tick (five a tick), not one sample of it
      const got = a.recordingLevels()
      const el = a.recordingElapsed()
      for (const v of got) levels.current.push(v)
      let level = 0
      for (const v of got) if (v > level) level = v
      setLive((l) => (l.length >= 60 ? [...l.slice(-59), level] : [...l, level]))
      setElapsed(el)
    }, TICK_MS)
  }

  /** Tap the big button: asks for the microphone if needed, counts in, then records. `now` skips the count-in (hold to talk). */
  const start = async (now = false) => {
    if (phase !== 'idle') return
    setProblem(undefined)
    if (freeSpace() < MIN_FREE_BYTES) {
      setProblem('space')
      return
    }
    let access: MicAccess = micAccess()
    if (access === 'notAsked' || access === 'denied') {
      try {
        access = (await audio()?.requestMicAccess()) ?? 'unavailable'
      } catch {
        access = 'unavailable'
      }
    }
    if (access === 'blocked') return setProblem('blocked')
    if (access === 'denied') return setProblem('denied')
    if (access === 'unavailable') return setProblem('unsupported')
    const step = now ? 0 : countdownStep(latest.current.settings.countdown)
    if (step === 0) {
      void begin()
      return
    }
    setPhase('count')
    setCount(3)
    let k = 3
    countTimer.current = setInterval(() => {
      k -= 1
      if (k <= 0) {
        clear()
        void begin()
      } else setCount(k)
    }, step * 1000)
  }

  const cancelCount = () => {
    clear()
    setPhase('idle')
  }

  // Stops by itself at the limit and keeps the take
  useEffect(() => {
    if (phase === 'rec' && elapsed >= limit) {
      void stop()
      latest.current.onLimit(limit / 60)
    }
  })

  // Leaving mid-recording throws the unfinished file away
  useEffect(
    () => () => {
      clear()
      try {
        audio()?.cancelRecording()
      } catch {
        // nothing recording
      }
    },
    [],
  )

  /** Throws a recording away without keeping it (Discard, or a hold that was too short). */
  const cancel = () => {
    clear()
    if (path.current) session.recordingEnded(path.current)
    try {
      audio()?.cancelRecording()
    } catch {
      // nothing recording
    }
    setPhase('idle')
  }

  return { phase, count, problem, setProblem, live, levels, elapsed, start, stop, cancel, cancelCount, limit, nearLimit: phase === 'rec' && elapsed > limit - 60 }
}
