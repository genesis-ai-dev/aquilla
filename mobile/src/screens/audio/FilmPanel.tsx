'use no memo'
// The film, playback only (area 6 m-tl-sermon / -trimming / m-clips-sermon; area 5 m-record-film, -film-idle).
// q214: while Data saver holds downloads back (on, and on mobile data) it shows a still and loads the film only when "Load the film ·
// 0.6 MB" is tapped; with it off, the film loads straight away. Once loaded it stays loaded for this session.
// The film never runs its own clock: the media clock (or, in the recorder, the recording) says where it is.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { View } from 'nitro-ui-renderer'
import { Film, type FilmView } from 'app-medianative'
import { usePalette } from '../../design/aquilla'
import { sizeWords, type FilmInfo } from '../../data/audio'
import { filmAt, stretchAt, type Layout, type MediaClock, type TimingMode } from '../../data/timeline'
import { useAudio, useDataSaver, useProject } from '../../app/state'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { player } from '../../native/audio'
import { DT } from './parts'

/** Films loaded this session (by name), so the still doesn't come back on every screen. */
const loadedFilms = new Set<string>()

export function useFilmLoaded(film: FilmInfo | undefined): [boolean, () => void] {
  const store = useProject()
  const saver = useDataSaver(store.settings.saveMobileData)
  const [, bump] = useState(0)
  if (!film) return [false, () => {}]
  const loaded = !saver.holdBack || loadedFilms.has(film.name)
  return [
    loaded,
    () => {
      loadedFilms.add(film.name)
      bump((n) => n + 1)
    },
  ]
}

function FilmButton({ icon, onPress }: { icon: IconName; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} pressedScale={0.92} style={{ background: 'rgba(22,26,34,0.62)', cornerRadius: 22 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={22} color="#FFFFFF" />
    </Pressable>
  )
}

/** The still's "Load the film · 0.6 MB" (q214). */
function LoadButton({ film, onPress }: { film: FilmInfo; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} pressedScale={0.96} style={{ background: 'rgba(16,20,28,0.86)', cornerRadius: 18 }} layout={{ height: 48, paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Icon name="play" size={22} color="#FFFFFF" />
      <T t="button" color="#FFFFFF">{`Load the film · ${sizeWords(film.sizeBytes)}`}</T>
    </Pressable>
  )
}

/** The media screen's film card: rounded, its corner label, fold and sound buttons, synced to the media clock. */
export function FilmPanel({ clock, L, film, mode, height, recording }: { clock: MediaClock; L: Layout; film: FilmInfo; mode: TimingMode; height?: number; recording?: boolean }) {
  const audio = useAudio()
  const ref = useRef<FilmView | null>(null)
  const [loaded, load] = useFilmLoaded(film)
  const [folded, setFolded] = useState(false)
  const [failed, setFailed] = useState(false)
  const sound = audio.settings.filmSound
  useEffect(
    () =>
      clock.subscribe((t, playing) => {
        const s = stretchAt(L, t)
        const waiting = mode === 'recordings' && !!s && t - s.start >= s.origLen // a longer recording is finishing
        ref.current?.sync(filmAt(L, t, mode, (id) => audio.window(id)), playing && !waiting, clock.rate)
      }),
    [clock, L, mode, audio],
  )
  const h = folded ? 72 : height
  return (
    <View style={{ background: '#1D2230', cornerRadius: 22 }} layout={{ width: '100%', height: h, aspectRatio: h ? undefined : 16 / 9, overflow: 'hidden' }}>
      <Film
        ref={ref}
        source={film.file ?? film.url ?? ''}
        poster={film.still ?? ''}
        loaded={loaded}
        // while recording on the timeline the film plays along without sound, so it isn't recorded too
        muted={!sound || !!recording}
        onReady={(d) => {
          setFailed(d < 0)
          ref.current?.sync(filmAt(L, clock.t, mode, (id) => audio.window(id)), clock.playing, clock.rate)
        }}
        layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}
      />
      <View layout={{ position: 'absolute', left: 16, top: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name="film" size={18} color="#FFFFFF" />
        <T t="metaStrong" color="#FFFFFF">{failed ? 'The film couldn’t be opened' : 'Film, playback only'}</T>
      </View>
      <View layout={{ position: 'absolute', right: 10, top: 8, flexDirection: 'row', gap: 6 }}>
        <FilmButton icon={folded ? 'chevron-down' : 'chevron-up'} onPress={() => setFolded((f) => !f)} />
        <FilmButton icon={sound ? 'volume-2' : 'volume-x'} onPress={() => audio.setSettings({ filmSound: !sound })} />
      </View>
      {!loaded ? (
        <View layout={{ position: 'absolute', left: 0, right: 0, top: folded ? 14 : 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <LoadButton film={film} onPress={load} />
        </View>
      ) : null}
    </View>
  )
}

/**
 * The recorder's film (m-record-film): full width, black around the picture, the sound button in the corner. It
 * shows the line's scene: the start of the line's window while idle, it plays along while recording (from the
 * moment recording started), and follows a take as it is played back.
 */
export function RecorderFilm({ lineId, recordingSince, reviewTake, onHide }: { lineId: string; recordingSince?: number; reviewTake?: { key: string; trimStart: number }; /** The laptop's "Hide film" button at the top right. */ onHide?: () => void }) {
  const audio = useAudio()
  const store = useProject()
  const line = store.line(lineId)
  const film = line ? audio.film(line.chapterId) : undefined
  const win = audio.window(lineId)
  const ref = useRef<FilmView | null>(null)
  const [loaded, load] = useFilmLoaded(film)
  const sound = audio.settings.filmSound
  const pb = useSyncExternalStore(player.subscribe, player.get)
  const reviewing = !!reviewTake && pb.key === reviewTake.key
  useEffect(() => {
    if (!win) return
    if (recordingSince !== undefined) ref.current?.sync(win[0] + (Date.now() - recordingSince) / 1000, true, 1)
    else if (reviewing && reviewTake) ref.current?.sync(win[0] + Math.max(0, pb.position - reviewTake.trimStart), pb.isPlaying, 1)
    else ref.current?.sync(win[0] + 0.05, false, 1)
  }, [win, recordingSince, reviewing, reviewTake, pb.position, pb.isPlaying])
  if (!film || !win || !audio.settings.showFilm) return null
  return (
    <View style={{ background: '#000000' }} layout={{ width: '100%', aspectRatio: 16 / 9 }}>
      <Film
        ref={ref}
        source={film.file ?? film.url ?? ''}
        poster={film.still ?? ''}
        loaded={loaded}
        // while recording the film's own sound would be recorded too, so it is always muted then
        muted={!sound || recordingSince !== undefined}
        onReady={() => ref.current?.sync(win[0] + 0.05, false, 1)}
        layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}
      />
      <View layout={{ position: 'absolute', right: 12, bottom: 12 }}>
        <FilmButton icon={sound && recordingSince === undefined ? 'volume-2' : 'volume-x'} onPress={() => audio.setSettings({ filmSound: !sound })} />
      </View>
      {onHide ? (
        // the laptop's: Minimize2 and "Hide film" on a dark glass chip, top right
        <Pressable onPress={onHide} style={{ background: 'rgba(0,0,0,0.65)', cornerRadius: 5 }} layout={{ position: 'absolute', right: 10, top: 10, height: 30, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="minimize-2" size={14} color="rgba(255,255,255,0.8)" />
          <DT size={12} color="rgba(255,255,255,0.85)">Hide film</DT>
        </Pressable>
      ) : null}
      {!loaded ? (
        <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <LoadButton film={film} onPress={load} />
        </View>
      ) : null}
    </View>
  )
}
