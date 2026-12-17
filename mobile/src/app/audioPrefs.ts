// The recorder's choices are the person's, on every device (the website's per-person preferences, the same keys as
// Preferences → Recording and Timeline). The audio store keeps its own copy so recording works offline; this keeps
// the two in step both ways: a choice made in Preferences reaches the recorder, and one made in the recorder's own
// settings sheet is saved as the person's preference.

import type { AudioSettings, AudioStore } from '../data/audio'
import type { AdminState } from './admin'

type Link = { key: string; read: (v: unknown) => Partial<AudioSettings> | undefined; write: (s: AudioSettings) => unknown; of: (s: AudioSettings) => unknown }

const COUNTDOWNS = ['off', 'fast', 'normal', 'slow']

/** Each audio setting and the website preference it is. */
export const AUDIO_PREF_LINKS: Link[] = [
  { key: 'recorder.countdown', of: (s) => s.countdown, write: (s) => s.countdown, read: (v) => (typeof v === 'string' && COUNTDOWNS.includes(v) ? { countdown: v as AudioSettings['countdown'] } : undefined) },
  { key: 'recorder.countdownBeep', of: (s) => s.countBeep, write: (s) => s.countBeep, read: (v) => (typeof v === 'boolean' ? { countBeep: v } : undefined) },
  { key: 'recorder.moveOnAfterSaving.v2', of: (s) => s.nextAfterKeep, write: (s) => s.nextAfterKeep, read: (v) => (typeof v === 'boolean' ? { nextAfterKeep: v } : undefined) },
  { key: 'recorder.format', of: (s) => s.wav, write: (s) => (s.wav ? 'wav' : 'webm'), read: (v) => (typeof v === 'string' ? { wav: v === 'wav' } : undefined) },
  { key: 'recorder.filmCollapsed', of: (s) => s.showFilm, write: (s) => !s.showFilm, read: (v) => (typeof v === 'boolean' ? { showFilm: !v } : undefined) },
  { key: 'recorder.filmAudible', of: (s) => s.filmSound, write: (s) => s.filmSound, read: (v) => (typeof v === 'boolean' ? { filmSound: v } : undefined) },
  { key: 'timeline.snap', of: (s) => s.snap, write: (s) => s.snap, read: (v) => (typeof v === 'boolean' ? { snap: v } : undefined) },
]

/** Keeps one audio store and the person's preferences in step. Returns a function that stops it. */
export function linkAudioPrefs(audio: AudioStore, admin: AdminState): () => void {
  let applying = false
  const fromPrefs = () => {
    const patch: Partial<AudioSettings> = {}
    for (const l of AUDIO_PREF_LINKS) {
      const v = admin.pref<unknown>(l.key, undefined)
      if (v === undefined) continue
      const p = l.read(v)
      if (p && Object.entries(p).some(([k, x]) => audio.settings[k as keyof AudioSettings] !== x)) Object.assign(patch, p)
    }
    applying = true
    if (Object.keys(patch).length) audio.setSettings(patch)
    applying = false
    last = { ...audio.settings }
  }
  let last: AudioSettings = { ...audio.settings }
  fromPrefs()
  const offAdmin = admin.subscribe(fromPrefs)
  const offAudio = audio.subscribe(() => {
    const now = audio.settings
    if (applying) return
    for (const l of AUDIO_PREF_LINKS) if (l.of(now) !== l.of(last)) admin.setPref(l.key, l.write(now))
    last = { ...now }
  })
  return () => {
    offAdmin()
    offAudio()
  }
}
