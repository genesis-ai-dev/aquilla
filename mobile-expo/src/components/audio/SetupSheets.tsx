'use no memo'
// Media set-up steps inside the Media sheet: the file's tracks (add an audio track or a folder; rename, colour, move
// into or out of a folder, remove) and its film (link, change, remove). The website's own events (data/mediaSetup.ts),
// so the computer shows the same tracks and film. Each is a step with Back; what was typed stays when a send fails.
// Who may: tracks need a Maintainer, and adding, moving or removing needs the project's track editing on; the film
// needs a Project lead (the server's floors). A row someone can't use says why.

import { Button, Input, TextField } from 'heroui-native'
import { Check, Users, Subtitles, Film, Folder, FolderInput, FolderOutput, Link as LinkIcon, Palette, Pencil, Plus, Trash2, AudioLines, Captions } from 'lucide-react-native'
import { useState } from 'react'
import { Linking, Text, View } from 'react-native'
import type { BottomSheetRef } from 'heroui-native'
import { ROLE } from '@/lib/sync/role-policy'
import { colourable, filmLabel, filmUrlProblem, isYouTube, newTrackId, nextFolderName, nextTrackName, orderAfter, setupFailure, trackNameProblem, trackTree, tracksOf, TRACK_COLORS, type TimelineTrack } from '../../data/mediaSetup'
import { uuidv7 } from '../../data/net'
import { roleRank } from '../../data/permissions'
import { useAdmin, useFileMedia, useProject, useSession } from '../../state/app'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { Sheet } from '../Sheet'
import { notify } from '../toast'
import { pickFiles } from '../../platform/files'
import { readSubtitles, subtitleFormat, type Cue } from '../../data/subtitles'

type SheetRef = React.RefObject<BottomSheetRef | null>

/** Who may change what, with the reason when not. */
export function useSetupRights(fileId: string) {
  const store = useProject()
  const session = useSession()
  const admin = useAdmin()
  const rank = roleRank(store.me.role)
  const projectId = session.media?.projectId ?? ''
  const trackEditing = admin.setting<boolean>(projectId, 'allowTrackEditing', true) !== false
  const noServer = !session.media ? 'Tracks and the film are set on a computer with this server.' : undefined
  const names = noServer ?? (rank >= ROLE.MAINTAINER ? undefined : 'Track names and colours are set by Maintainers.')
  const structure = names ?? (trackEditing ? undefined : 'This project doesn’t allow adding, moving or removing tracks. A Maintainer can turn on track editing in Project settings.')
  const film = noServer ?? (rank >= ROLE.PROJECT_LEAD ? undefined : 'The film is linked by Project leads and up.')
  const lines = noServer ?? (store.can('importSource') ? undefined : store.whyNot('importSource'))
  return { names, structure, film, lines, fileId }
}

function useTracks(fileId: string, timed: boolean) {
  const media = useFileMedia(fileId)
  const m = media?.peek(fileId)
  return { media, m, tracks: tracksOf(m, { timed, film: !!m?.film }), loading: !!media?.isLoading(fileId), error: media?.error(fileId) }
}

const KIND_ICON = { folder: Folder, audio: AudioLines, 'target-audio': AudioLines, 'source-audio': AudioLines, 'source-subtitles': Captions, 'target-subtitles': Captions } as const

function Swatch({ hex }: { hex: string }) {
  return <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: hex }} />
}

const hexOf = (t: TimelineTrack) => TRACK_COLORS.find((c) => c.id === (t.color ?? (colourable(t) ? 'green' : '')))?.hex

/** The file's tracks, folders first-level, with Add an audio track and Add a folder. */
export function TracksStep({ sheetRef, fileId, timed, onBack, onTrack, onAdd }: { sheetRef: SheetRef; fileId: string; timed: boolean; onBack?: () => void; onTrack: (id: string) => void; onAdd: () => void }) {
  const { media, tracks, loading, error } = useTracks(fileId, timed)
  const rights = useSetupRights(fileId)
  const [busy, setBusy] = useState(false)
  const tree = trackTree(tracks)
  const addFolder = async () => {
    if (!media) return
    setBusy(true)
    try {
      await media.setTracks(fileId, [{ trackId: newTrackId(uuidv7), patch: { kind: 'folder', name: nextFolderName(tracks), order: orderAfter(tracks, null) } }])
      notify('Folder added.')
    } catch (e) {
      notify(setupFailure(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet sheetRef={sheetRef} title="Tracks" sub="The same on every phone and computer" onBack={onBack} detents={[0.7, 1]}>
      {error ? <Hint>{error}</Hint> : null}
      {loading && !media?.peek(fileId) ? <Hint>Loading the tracks…</Hint> : null}
      {tree.map(({ track, members }) => (
        <Group key={track.id}>
          <Row icon={KIND_ICON[track.kind as keyof typeof KIND_ICON] ?? AudioLines} title={track.name} sub={track.kind === 'folder' ? `Folder · ${members.length} ${members.length === 1 ? 'track' : 'tracks'}` : undefined} trailing={hexOf(track) ? <Swatch hex={hexOf(track)!} /> : undefined} next onPress={() => onTrack(track.id)} />
          {members.map((t) => (
            <Row key={t.id} title={t.name} sub={`In ${track.name}`} trailing={hexOf(t) ? <Swatch hex={hexOf(t)!} /> : undefined} next onPress={() => onTrack(t.id)} />
          ))}
        </Group>
      ))}
      <Group>
        <Row icon={Plus} tone="accent" title="Add an audio track" sub="Another voice, music or sound" next disabledWhy={rights.structure} onPress={onAdd} />
        <Row icon={Folder} tone="accent" title="Add a folder" sub={busy ? 'Adding…' : 'Group tracks together'} disabledWhy={rights.structure} onPress={() => !busy && void addFolder()} />
      </Group>
      <Hint>Added tracks show here and on a computer’s timeline; this phone’s timeline keeps its four rows for now.</Hint>
    </Sheet>
  )
}

/** One track: rename, colour, move into or out of a folder, remove (added tracks only). */
export function TrackEditStep({ sheetRef, fileId, timed, trackId, onBack }: { sheetRef: SheetRef; fileId: string; timed: boolean; trackId: string; onBack?: () => void }) {
  const { media, tracks } = useTracks(fileId, timed)
  const rights = useSetupRights(fileId)
  const track = tracks.find((t) => t.id === trackId)
  const [name, setName] = useState(track?.name ?? '')
  const [why, setWhy] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  if (!track || !media) {
    return (
      <Sheet sheetRef={sheetRef} title="Track" onBack={onBack}>
        <Hint>This track isn’t on the file any more.</Hint>
      </Sheet>
    )
  }
  const send = async (changes: Parameters<typeof media.setTracks>[1], done: string, after?: () => void) => {
    setBusy(true)
    setWhy(undefined)
    try {
      await media.setTracks(fileId, changes)
      notify(done)
      after?.()
    } catch (e) {
      setWhy(setupFailure(e))
    } finally {
      setBusy(false)
    }
  }
  const folders = tracks.filter((t) => t.kind === 'folder' && t.id !== track.id)
  const added = track.kind === 'audio' || track.kind === 'folder'
  const problem = trackNameProblem(name)
  const members = tracks.filter((t) => t.groupId === track.id)
  return (
    <Sheet
      sheetRef={sheetRef}
      title={track.name}
      sub={track.kind === 'folder' ? 'Folder' : added ? 'Added audio track' : 'Built-in track'}
      onBack={onBack}
      detents={[0.7, 1]}
      footer={
        rights.names ? undefined : (
          <Button className="flex-1" isDisabled={!!problem || name === track.name || busy} onPress={() => void send([{ trackId: track.id, patch: { name } }], `Renamed to “${name}”.`)}>
            Save the name
          </Button>
        )
      }
    >
      {rights.names ? (
        <Group>
          <Row icon={Pencil} title="Name" right={track.name} disabledWhy={rights.names} />
        </Group>
      ) : (
        <TextField>
          <Input value={name} onChangeText={setName} placeholder="Track name" returnKeyType="done" className="font-sans" />
        </TextField>
      )}
      {why || (name !== track.name && problem) ? <Text className="font-sans text-sm leading-5 text-danger">{why ?? problem}</Text> : null}
      {colourable(track) ? (
        <Group label="Colour">
          {TRACK_COLORS.map((c) => (
            <Row
              key={c.id}
              title={c.name}
              trailing={
                <View className="flex-row items-center gap-3">
                  {(track.color ?? 'green') === c.id ? <Icon icon={Check} tone="accent" /> : null}
                  <Swatch hex={c.hex} />
                </View>
              }
              disabledWhy={rights.names}
              onPress={() => (track.color ?? 'green') !== c.id && !busy && void send([{ trackId: track.id, patch: { color: c.id } }], `${track.name} is ${c.name.toLowerCase()} now.`)}
            />
          ))}
        </Group>
      ) : (
        <Group label="Colour">
          <Row icon={Palette} title="Colour" disabledWhy="Only recording tracks have a colour." />
        </Group>
      )}
      {track.kind !== 'folder' ? (
        <Group label="Folder">
          {track.groupId ? (
            <Row icon={FolderOutput} title="Take it out of the folder" disabledWhy={rights.structure} onPress={() => !busy && void send([{ trackId: track.id, patch: { groupId: null, order: orderAfter(tracks, null) } }], 'Taken out of the folder.')} />
          ) : null}
          {folders
            .filter((f) => f.id !== track.groupId)
            .map((f) => (
              <Row key={f.id} icon={FolderInput} title={`Move into ${f.name}`} disabledWhy={rights.structure} onPress={() => !busy && void send([{ trackId: track.id, patch: { groupId: f.id, order: orderAfter(tracks, f.id) } }], `Moved into ${f.name}.`)} />
            ))}
          {folders.length === 0 && !track.groupId ? <Row icon={FolderInput} title="Move into a folder" disabledWhy={rights.structure ?? 'There are no folders yet. Add one in Tracks.'} /> : null}
        </Group>
      ) : null}
      {added ? (
        <Group>
          <Row
            icon={Trash2}
            tone="danger"
            title={track.kind === 'folder' ? 'Remove the folder' : 'Remove this track'}
            sub={track.kind === 'folder' ? 'Its tracks stay, outside it' : 'Its recordings are removed on a computer'}
            disabledWhy={rights.structure ?? (track.kind === 'audio' ? 'A track with recordings is removed on a computer, where you can see what goes with it.' : undefined)}
            onPress={() =>
              !busy &&
              void send(
                [...members.map((m, i) => ({ trackId: m.id, patch: { groupId: null, order: orderAfter(tracks, null) + i } })), { trackId: track.id, patch: null }],
                'Folder removed. Its tracks stay.',
                onBack,
              )
            }
          />
        </Group>
      ) : null}
    </Sheet>
  )
}

/** A new audio track: its name, and which track's lines it lines up with. */
export function AddTrackStep({ sheetRef, fileId, timed, onBack }: { sheetRef: SheetRef; fileId: string; timed: boolean; onBack?: () => void }) {
  const { media, tracks } = useTracks(fileId, timed)
  const rights = useSetupRights(fileId)
  const [name, setName] = useState(() => nextTrackName(tracks))
  const [follows, setFollows] = useState('target-audio')
  const [why, setWhy] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const lineTracks = tracks.filter((t) => t.kind !== 'folder' && t.kind !== 'audio')
  const problem = trackNameProblem(name)
  const add = async () => {
    if (!media) return
    setBusy(true)
    setWhy(undefined)
    try {
      await media.setTracks(fileId, [{ trackId: newTrackId(uuidv7), patch: { kind: 'audio', name: name.trim() === name ? name : name.trim(), order: orderAfter(tracks, null), sourceTrackId: follows } }])
      notify(`${name.trim()} added.`)
      onBack?.()
    } catch (e) {
      setWhy(setupFailure(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      sheetRef={sheetRef}
      title="Add an audio track"
      sub="Another voice, music or sound"
      onBack={onBack}
      footer={
        <Button className="flex-1" isDisabled={!!problem || !!rights.structure || busy} onPress={() => void add()}>
          Add the track
        </Button>
      }
    >
      <TextField>
        <Input value={name} onChangeText={setName} placeholder="Track name" returnKeyType="done" className="font-sans" />
      </TextField>
      {why || problem || rights.structure ? <Text className="font-sans text-sm leading-5 text-danger">{why ?? problem ?? rights.structure}</Text> : null}
      <Group label="Its clips line up with">
        {lineTracks.map((t) => (
          <Row key={t.id} title={t.name} trailing={follows === t.id ? <Icon icon={Check} tone="accent" /> : undefined} onPress={() => setFollows(t.id)} />
        ))}
      </Group>
    </Sheet>
  )
}

/** The file's film: what it is, link one (a YouTube or film address), change it or remove it. */
export function FilmStep({ sheetRef, fileId, onBack }: { sheetRef: SheetRef; fileId: string; onBack?: () => void }) {
  const media = useFileMedia(fileId)
  const rights = useSetupRights(fileId)
  const current = media?.peek(fileId)?.film ?? null
  const [url, setUrl] = useState(current && /^https?:/i.test(current) ? current : '')
  const [why, setWhy] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const problem = filmUrlProblem(url)
  const set = async (to: string | null) => {
    if (!media) return
    setBusy(true)
    setWhy(undefined)
    try {
      await media.setFilm(fileId, to)
      notify(to ? 'Film linked. Playback only: its sound is the film’s.' : 'Film removed from this file.')
      onBack?.()
    } catch (e) {
      setWhy(setupFailure(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      sheetRef={sheetRef}
      title={current ? 'Change or remove the film' : 'Add a film'}
      sub="Playback only, for timing and recording"
      onBack={onBack}
      footer={
        rights.film ? undefined : (
          <>
            {current ? (
              <Button variant="secondary" className="flex-1" isDisabled={busy} onPress={() => void set(null)}>
                Remove
              </Button>
            ) : null}
            <Button className="flex-1" isDisabled={!!problem || url.trim() === current || busy} onPress={() => void set(url.trim())}>
              {current ? 'Use this film' : 'Link the film'}
            </Button>
          </>
        )
      }
    >
      {current ? (
        <Group>
          <Row icon={Film} title={filmLabel(current)} sub={isYouTube(current) ? 'Plays on a computer; opens in YouTube here' : current.startsWith('frontier-audio://') ? 'Uploaded to Aquilla' : 'A film on the web'} next={/^https?:/i.test(current)} onPress={/^https?:/i.test(current) ? () => void Linking.openURL(current) : undefined} />
        </Group>
      ) : null}
      {rights.film ? (
        <Group>
          <Row icon={LinkIcon} title={current ? 'Change the film' : 'Link a film'} disabledWhy={rights.film} />
        </Group>
      ) : (
        <TextField>
          <Input value={url} onChangeText={setUrl} placeholder="https://www.youtube.com/watch?v=…" autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="done" className="font-sans" />
        </TextField>
      )}
      {why || (url && problem) ? <Text className="font-sans text-sm leading-5 text-danger">{why ?? problem}</Text> : null}
      <Hint>Paste a YouTube link or the address of a film file. Uploading a film file is done on a computer.</Hint>
    </Sheet>
  )
}

const LEFT_ON_COMPUTER = {
  captions: 'Captions and audio cues live in their own hidden files, which only a computer can build for now.',
  characters: 'Matching a character sheet’s rows to lines, and casting a voice for each, is done on a computer for now.',
}

/**
 * Source lines, captions, subtitles, characters (the website's Sources menu). On the phone: a subtitle file's cues
 * become the chapter's source lines (data/subtitles.ts), after a look at what was read. Captions and characters say
 * plainly they are on a computer, and why.
 */
export function SourcesStep({ sheetRef, fileId, onBack }: { sheetRef: SheetRef; fileId: string; onBack?: () => void }) {
  const media = useFileMedia(fileId)
  const session = useSession()
  const rights = useSetupRights(fileId)
  const [picked, setPicked] = useState<{ name: string; cues: Cue[] } | undefined>()
  const [why, setWhy] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const can = rights.lines ?? (media?.canAddSubtitles ? undefined : 'Subtitles are added on a computer with this server.')
  const pick = async () => {
    setWhy(undefined)
    const files = await pickFiles(['text/vtt', 'application/x-subrip', 'text/plain', '*/*'], false)
    if (!files) return setWhy('This build can’t open the file picker.')
    const f = files[0]
    if (!f) return
    if (!subtitleFormat(f.name)) return setWhy(`${f.name} isn’t a subtitle file. Choose a .vtt, .srt or .sbv file.`)
    const cues = readSubtitles(f.name, f.text)
    if (cues.length === 0) return setWhy(`No subtitles could be read from ${f.name}.`)
    setPicked({ name: f.name, cues })
  }
  const add = async () => {
    if (!media || !picked) return
    setBusy(true)
    setWhy(undefined)
    try {
      const n = await media.addSubtitles(fileId, picked.cues)
      setPicked(undefined)
      notify(`${n} subtitles added as source lines.`)
      void session.refreshNow()
      onBack?.()
    } catch (e) {
      setWhy(setupFailure(e))
    } finally {
      setBusy(false)
    }
  }
  const untimed = picked ? picked.cues.filter((c) => c.startMs === undefined).length : 0
  return (
    <Sheet
      sheetRef={sheetRef}
      title="Sources"
      sub="Source lines, captions, subtitles, characters"
      onBack={onBack}
      footer={
        picked ? (
          <>
            <Button variant="secondary" className="flex-1" isDisabled={busy} onPress={() => setPicked(undefined)}>
              Cancel
            </Button>
            <Button className="flex-1" isDisabled={busy} onPress={() => void add()}>
              {busy ? 'Adding…' : `Add ${picked.cues.length} lines`}
            </Button>
          </>
        ) : undefined
      }
    >
      {picked ? (
        <>
          <Group label={picked.name}>
            {picked.cues.slice(0, 4).map((c, i) => (
              <Row key={i} icon={Subtitles} title={c.text.split('\n')[0]!} sub={c.startMs !== undefined ? `${(c.startMs / 1000).toFixed(2)}–${((c.endMs ?? 0) / 1000).toFixed(2)} s` : 'No time'} />
            ))}
          </Group>
          <Hint>{`${picked.cues.length} subtitles${picked.cues.length > 4 ? `, the first 4 shown` : ''}${untimed ? `; ${untimed} have no time` : ''}. Each becomes a source line, timed to the film.`}</Hint>
        </>
      ) : (
        <Group>
          <Row icon={Subtitles} title="Subtitles into source lines" sub=".vtt, .srt or .sbv" next disabledWhy={can} onPress={() => void pick()} />
          <Row icon={Captions} title="Captions and audio cues" disabledWhy={LEFT_ON_COMPUTER.captions} />
          <Row icon={Users} title="Characters" disabledWhy={LEFT_ON_COMPUTER.characters} />
        </Group>
      )}
      {why ? <Text className="font-sans text-sm leading-5 text-danger">{why}</Text> : null}
      {picked ? null : <Hint>Subtitles go into a chapter that has its film line and no source lines yet. Adding needs a connection.</Hint>}
    </Sheet>
  )
}
