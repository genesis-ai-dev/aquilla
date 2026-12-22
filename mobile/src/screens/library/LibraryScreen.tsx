'use no memo'
// Area 7: the Library (spec phone-view-1127/spec/area-7-fresh; mock-ups m-lib, -filter, -clipmenu, -place, -ask,
// -placed, -voice, -add, -record, -picker). Voices and recordings kept for the whole organization, not one file.
//
// Sam's calls: q217 (Dec 1, "no Library on the phone: it isn't built on desktop yet") was overtaken on Dec 9 by
// "build the entire phone"; it is built as its own screen with a back button, and opens from the file's More
// sheet (View → Library) and from a line's Takes (From the Library). The design's own home for it is a tab in the
// dock beside Home, Inbox and You (the shell's dock, on sam/mobile-shell); `inDock` drops the back button for that.
// q218 / the design's decision 4: a placed recording becomes a take on the line and is approved there, never in the
// Library; on a line that already plays an approved take the phone asks first, "Add it as another take" first.
//
// Weak phones and networks: waveforms come from stored peaks (nothing decoded to draw them); each recording shows
// its size and loads only when its play button is pressed (streamed when only the server has it).

import { useMemo, useState, useSyncExternalStore } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { sizeWords, type LibraryRecording, type LibraryVoice } from '../../data/audio'
import { lineRef } from '../../data/types'
import { useAudio, useProject, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { Input } from '../../ui/Input'
import { Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { player, usePlayback } from '../../native/audio'
import { PlayCircle, Wave } from '../audio/parts'
import { ToastView } from '../common'

export type KindFilter = 'everything' | 'voices' | 'recordings'
export type PlacedFilter = 'any' | 'on' | 'off'

/** The Library's filters, for this session (they live outside the screen so its sheets can set them). */
export const libraryFilters = (() => {
  let state: { kind: KindFilter; placed: PlacedFilter } = { kind: 'everything', placed: 'any' }
  const subs = new Set<() => void>()
  return {
    get: () => state,
    set: (patch: Partial<typeof state>) => {
      state = { ...state, ...patch }
      for (const s of subs) s()
    },
    subscribe: (f: () => void) => {
      subs.add(f)
      return () => {
        subs.delete(f)
      }
    },
  }
})()

export const KIND_WORDS: Record<KindFilter, string> = { everything: 'Everything', voices: 'Voices', recordings: 'Recordings' }
export const PLACED_WORDS: Record<PlacedFilter, string> = { any: 'On a line or not', on: 'On a line', off: 'Not on a line yet' }

/** "Nov 27" */
export function shortDate(at: number): string {
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** "Psalms 1:1", "Psalms 1:1 and 2 more", or undefined when it is on no line. */
export function usedWords(audio: ReturnType<typeof useAudio>, store: ReturnType<typeof useProject>, id: string): string | undefined {
  const uses = audio.usesOf(id)
  if (uses.length === 0) return undefined
  const first = store.line(uses[0]!.lineId)
  const ch = first ? store.chapter(first.chapterId) : undefined
  const ref = first && ch ? lineRef(ch, first) : 'a line'
  return uses.length === 1 ? ref : `${ref} and ${uses.length - 1} more`
}

export function playLibrary(audio: ReturnType<typeof useAudio>, r: { id: string; file?: string; url?: string; durationSec: number; name: string }, playing: boolean) {
  if (playing) {
    player.stop()
    return
  }
  const source = r.file ?? r.url
  if (source) void player.play({ key: `lib|${r.id}`, source, from: 0, to: r.durationSec, label: r.name })
}

export function LibraryScreen({ inDock = false }: { inDock?: boolean }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const [ui, uiStore] = useUi()
  useSyncExternalStore(audio.subscribe, audio.getRevision)
  const f = useSyncExternalStore(libraryFilters.subscribe, libraryFilters.get)
  const [query, setQuery] = useState('')
  const lib = audio.library
  const q = query.trim().toLowerCase()
  const name = (id: string) => store.person(id)?.name ?? id
  const voices = useMemo(
    () => (f.kind === 'recordings' ? [] : lib.voices.filter((v) => !q || `${v.name} ${v.role ?? ''} ${v.language}`.toLowerCase().includes(q))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lib, f.kind, q, audio.getRevision()],
  )
  const recordings = lib.recordings.filter((r) => {
    if (f.kind === 'voices') return false
    if (q && !`${r.name} ${name(r.by)}`.toLowerCase().includes(q)) return false
    const on = audio.usesOf(r.id).length > 0
    return f.placed === 'any' || (f.placed === 'on') === on
  })
  return (
    <View style={{ background: p.mist }} layout={{ flex: 1, paddingTop: insets.top }}>
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 14, paddingBottom: insets.bottom + 40 }}>
          {/* Library · + Add */}
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 14, paddingBottom: 12, paddingLeft: inDock ? 6 : 0 }}>
            {inDock ? null : <RoundButton icon="chevron-left" onPress={() => nav.goBack()} />}
            <T t="pageHero" color={p.ink} layout={{ flex: 1 }}>Library</T>
            <Pressable onPress={() => nav.navigate('LibAdd')} isDisabled={!audio.canRecord} style={{ opacity: audio.canRecord ? 1 : 0.45 }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: 8 }}>
              <Icon name="plus" size={21} color={p.blue} />
              <T t="headerButton" color={p.blue}>Add</T>
            </Pressable>
          </View>
          {/* search */}
          <View style={{ background: p.inputFill, cornerRadius: 17 }} layout={{ height: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
            <Icon name="search" size={20} color={p.quiet} />
            <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} placeholder="Voices and recordings" onTextChanged={(c) => setQuery(c.text)} layout={{ flex: 1, height: 46 }} />
          </View>
          {/* Everything ▾ · On a line or not ▾ */}
          <View layout={{ flexDirection: 'row', gap: 18, paddingTop: 12, paddingBottom: 4, paddingHorizontal: 6 }}>
            <FilterButton label={KIND_WORDS[f.kind]} onPress={() => nav.navigate('LibFilter', { which: 'kind' })} />
            <FilterButton label={PLACED_WORDS[f.placed]} onPress={() => nav.navigate('LibFilter', { which: 'placed' })} />
          </View>
          {voices.length > 0 ? (
            <>
              <Label left="Voices" />
              <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ overflow: 'hidden' }}>
                {voices.map((v, i) => (
                  <VoiceRow key={v.id} v={v} first={i === 0} lines={audio.voiceLines(v.id).length} fromName={v.from ? name(v.from) : undefined} />
                ))}
              </View>
            </>
          ) : null}
          {f.kind !== 'voices' ? (
            <>
              <Label left="Recordings" right={String(recordings.length)} />
              {recordings.length === 0 ? (
                <T t="hint" color={p.quiet} layout={{ paddingHorizontal: 8 }}>{q ? 'No recording matches.' : f.placed === 'on' ? 'No recording is on a line yet.' : f.placed === 'off' ? 'Every recording is on a line.' : 'Nothing here yet. Add records one, or brings a file from this phone.'}</T>
              ) : (
                recordings.map((r) => <RecordingCard key={r.id} r={r} byName={name(r.by)} />)
              )}
            </>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} />
    </View>
  )
}

function FilterButton({ label, onPress }: { label: string; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 40 }}>
      <T t="rowRightStrong" color={p.blue}>{label}</T>
      <Icon name="chevron-down" size={17} color={p.blue} />
    </Pressable>
  )
}

function Label({ left, right }: { left: string; right?: string }) {
  const p = usePalette()
  return (
    <View layout={{ flexDirection: 'row', paddingTop: 14, paddingBottom: 8, paddingHorizontal: 8 }}>
      <T t="groupLabel" color={p.quiet} layout={{ flex: 1 }}>{left}</T>
      {right ? <T t="groupLabel" color={p.quiet}>{right}</T> : null}
    </View>
  )
}

/** A voice: always said to be an AI voice, with whose recordings made it and how many lines it speaks. */
function VoiceRow({ v, first, lines, fromName }: { v: LibraryVoice; first: boolean; lines: number; fromName?: string }) {
  const p = usePalette()
  const nav = useNav()
  return (
    <>
      {first ? null : <View style={{ background: p.line }} layout={{ height: 1, marginLeft: 66 }} />}
      <Pressable onPress={() => nav.navigate('LibVoice', { id: v.id })} pressedScale={0.99} layout={{ minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 14, paddingVertical: 10 }}>
        <View style={{ background: p.violetSoft, cornerRadius: 19 }} layout={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="sparkles" size={20} color={p.violet} />
        </View>
        <View layout={{ flex: 1, minWidth: 0 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <T t="button" color={p.ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{v.name}</T>
            {v.role ? <T t="meta" color={p.quiet} numberOfLines={1}>{`· ${v.role}`}</T> : null}
          </View>
          <View layout={{ flexDirection: 'row', alignItems: 'baseline', gap: 5, marginTop: 2 }}>
            <T t="metaStrong" color={p.violet}>{fromName ? `AI voice, from ${fromName}` : 'AI voice'}</T>
            <T t="meta" color={p.quiet} numberOfLines={1}>{lines > 0 ? `· speaks ${lines} ${lines === 1 ? 'line' : 'lines'}` : '· not used yet'}</T>
          </View>
        </View>
        <Icon name="chevron-right" size={20} color={p.quiet} />
      </Pressable>
    </>
  )
}

/** A recording card: play, name, who and when, length and size, ⋯, its waveform, where it is used, Place on a line. */
function RecordingCard({ r, byName }: { r: LibraryRecording; byName: string }) {
  const p = usePalette()
  const shadows = useShadows()
  const nav = useNav()
  const audio = useAudio()
  const store = useProject()
  const playback = usePlayback()
  const [, uiStore] = useUi()
  const mine = playback.key === `lib|${r.id}`
  const playing = mine && playback.isPlaying
  const progress = mine && r.durationSec > 0 ? Math.min(1, playback.position / r.durationSec) : -1
  const used = usedWords(audio, store, r.id)
  return (
    <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ marginBottom: 12, paddingTop: 14, paddingHorizontal: 14, paddingBottom: 6 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <PlayCircle soft isPlaying={playing} size={44} onPress={() => playLibrary(audio, r, playing)} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <T t="button" color={p.ink} numberOfLines={1}>{r.name}</T>
          <T t="meta" color={p.quiet} numberOfLines={1}>{`${byName}, ${shortDate(r.at)} · ${r.durationSec.toFixed(1)} s · ${sizeWords(r.sizeBytes)}`}</T>
        </View>
        <Pressable onPress={() => nav.navigate('LibClip', { id: r.id })} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="ellipsis" size={22} color={p.quiet} />
        </Pressable>
      </View>
      <Wave levels={audio.waveform(r)} height={40} progress={progress} layout={{ marginTop: 8, marginHorizontal: 2 }} />
      <View layout={{ flexDirection: 'row', alignItems: 'center', minHeight: 44 }}>
        <T t={used ? 'metaStrong' : 'meta'} color={used ? p.plum : p.quiet} numberOfLines={1} layout={{ flex: 1 }}>{used ? `On ${used}` : 'Not on a line yet'}</T>
        <Pressable
          onPress={() => (audio.canRecord ? nav.navigate('LibPlace', { id: r.id }) : uiStore.toast('Placing a recording on a line is for Contributors and up.'))}
          layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 5, height: 44, paddingLeft: 10, minWidth: 172, flexShrink: 0 }}
        >
          <Icon name="map-pin" size={18} color={p.blue} />
          <T t="bodyStrong" color={p.blue} layout={{ flexShrink: 0 }}>Place on a line</T>
        </Pressable>
      </View>
    </View>
  )
}
