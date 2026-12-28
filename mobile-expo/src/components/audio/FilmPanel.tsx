'use no memo'
// The film, playback only (the NitroUI app's screens/audio/FilmPanel.tsx). While Data saver holds downloads back it
// shows a still and loads the film only when "Load the film · 0.6 MB" is tapped (q214); with it off, the film loads
// straight away, and stays loaded for this session. The film never runs its own clock: the media clock (or, in the
// recorder, the recording) says where it is, and the native view follows between updates (re-seeking only when it
// drifts more than a quarter second), so the clock is handed over a few times a second, not every frame.

import { Button } from 'heroui-native'
import { ChevronDown, ChevronUp, Film, Minimize2, Play, Volume2, VolumeX } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { FilmView, type Clock } from '../../../modules/aquilla-audio'
import { sizeWords, type FilmInfo } from '../../data/audio'
import { filmAt, stretchAt, type Layout, type MediaClock, type TimingMode } from '../../data/timeline'
import { usePlayback } from '../../platform/audio'
import { useAudio, useDataSaver, useProject } from '../../state/app'

/** Films loaded this session (by name), so the still doesn't come back on every screen. */
const loadedFilms = new Set<string>()

export function useFilmLoaded(film: FilmInfo | undefined): [boolean, () => void] {
  const store = useProject()
  const saver = useDataSaver(store.settings.saveMobileData)
  const [, bump] = useState(0)
  if (!film) return [false, () => {}]
  return [
    !saver.holdBack || loadedFilms.has(film.name),
    () => {
      loadedFilms.add(film.name)
      bump((n) => n + 1)
    },
  ]
}

function FilmButton({ icon: Glyph, label, onPress }: { icon: typeof Film; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} className="h-11 w-11 items-center justify-center rounded-full" style={{ backgroundColor: 'rgba(22,26,34,0.62)' }}>
      <Glyph size={22} color="#FFFFFF" strokeWidth={1.75} />
    </Pressable>
  )
}

function LoadButton({ film, onPress }: { film: FilmInfo; onPress: () => void }) {
  return (
    <Button variant="secondary" onPress={onPress}>
      <Play size={18} color="#FFFFFF" />
      <Button.Label>{`Load the film · ${sizeWords(film.sizeBytes)}`}</Button.Label>
    </Button>
  )
}

/** The media view's film card: its corner label, fold and sound buttons, following the media clock. */
export function FilmPanel({ clock, L, film, mode, height, recording }: { clock: MediaClock; L: Layout; film: FilmInfo; mode: TimingMode; height?: number; recording?: boolean }) {
  const audio = useAudio()
  const [loaded, load] = useFilmLoaded(film)
  const [folded, setFolded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [at, setAt] = useState<Clock>({ position: 0, playing: false, rate: 1 })
  const sound = audio.settings.filmSound
  useEffect(() => {
    const where = (t: number, playing: boolean): Clock => {
      const s = stretchAt(L, t)
      const waiting = mode === 'recordings' && !!s && t - s.start >= s.origLen // a longer recording is finishing
      return { position: filmAt(L, t, mode, (id) => audio.window(id)), playing: playing && !waiting, rate: clock.rate }
    }
    let last = 0
    let lastPlaying = clock.playing
    setAt(where(clock.t, clock.playing))
    return clock.subscribe((t, playing) => {
      const now = Date.now()
      // a few times a second while playing; at once on play, pause or a jump
      if (playing !== lastPlaying || !playing || now - last > 250) {
        last = now
        lastPlaying = playing
        setAt(where(t, playing))
      }
    })
  }, [clock, L, mode, audio])
  const h = folded ? 72 : height
  return (
    <View className="w-full overflow-hidden rounded-3xl" style={{ backgroundColor: '#1D2230', height: h, aspectRatio: h ? undefined : 16 / 9 }}>
      <FilmView
        source={film.file ?? film.url ?? ''}
        poster={film.still ?? ''}
        loaded={loaded}
        // while recording on the timeline the film plays along without sound, so it isn't recorded too
        muted={!sound || !!recording}
        clock={at}
        onReady={(e) => setFailed(e.durationSec < 0)}
        style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}
      />
      <View className="absolute left-4 top-3.5 flex-row items-center gap-2">
        <Film size={18} color="#FFFFFF" />
        <Text className="font-sans text-sm font-semibold leading-5" style={{ color: '#FFFFFF' }}>
          {failed ? 'The film couldn’t be opened' : 'Film, playback only'}
        </Text>
      </View>
      <View className="absolute right-2.5 top-2 flex-row gap-1.5">
        <FilmButton icon={folded ? ChevronDown : ChevronUp} label={folded ? 'Show the film' : 'Fold the film'} onPress={() => setFolded((f) => !f)} />
        <FilmButton icon={sound ? Volume2 : VolumeX} label={sound ? 'Film sound off' : 'Film sound on'} onPress={() => audio.setSettings({ filmSound: !sound })} />
      </View>
      {!loaded ? (
        <View className="absolute bottom-0 left-0 right-0 items-center justify-center" style={{ top: folded ? 14 : 0 }}>
          <LoadButton film={film} onPress={load} />
        </View>
      ) : null}
    </View>
  )
}

/**
 * The recorder's film: full width, black around the picture, the sound button in the corner. It shows the start of
 * the line's window while idle, plays along while recording (from the moment recording started), and follows a take
 * as it is played back.
 */
export function RecorderFilm({ lineId, recordingSince, reviewTake, onHide }: { lineId: string; recordingSince?: number; reviewTake?: { key: string; trimStart: number }; onHide?: () => void }) {
  const audio = useAudio()
  const store = useProject()
  const line = store.line(lineId)
  const film = line ? audio.film(line.chapterId) : undefined
  const win = audio.window(lineId)
  const [loaded, load] = useFilmLoaded(film)
  const sound = audio.settings.filmSound
  const pb = usePlayback()
  const reviewing = !!reviewTake && pb.key === reviewTake.key
  if (!film || !win || !audio.settings.showFilm) return null
  let clock: Clock
  if (recordingSince !== undefined) clock = { position: win[0] + (Date.now() - recordingSince) / 1000, playing: true, rate: 1 }
  else if (reviewing && reviewTake) clock = { position: win[0] + Math.max(0, pb.position - reviewTake.trimStart), playing: pb.isPlaying, rate: 1 }
  else clock = { position: win[0] + 0.05, playing: false, rate: 1 }
  return (
    <View className="w-full" style={{ backgroundColor: '#000000', aspectRatio: 16 / 9 }}>
      <FilmView
        source={film.file ?? film.url ?? ''}
        poster={film.still ?? ''}
        loaded={loaded}
        // while recording the film's own sound would be recorded too, so it is always muted then
        muted={!sound || recordingSince !== undefined}
        clock={clock}
        style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}
      />
      <View className="absolute bottom-3 right-3">
        <FilmButton icon={sound && recordingSince === undefined ? Volume2 : VolumeX} label="Film sound" onPress={() => audio.setSettings({ filmSound: !sound })} />
      </View>
      {onHide ? (
        <Pressable accessibilityRole="button" onPress={onHide} className="absolute right-2.5 top-2.5 h-8 flex-row items-center gap-1.5 rounded-md px-2.5" style={{ backgroundColor: 'rgba(0,0,0,0.65)' }}>
          <Minimize2 size={14} color="rgba(255,255,255,0.8)" />
          <Text className="font-sans text-xs leading-4" style={{ color: 'rgba(255,255,255,0.85)' }}>
            Hide film
          </Text>
        </Pressable>
      ) : null}
      {!loaded ? (
        <View className="absolute bottom-0 left-0 right-0 top-0 items-center justify-center">
          <LoadButton film={film} onPress={load} />
        </View>
      ) : null}
    </View>
  )
}
