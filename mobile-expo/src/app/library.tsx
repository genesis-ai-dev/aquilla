'use no memo'
// The React Compiler would cache what this reads from the project and audio stores, whose objects never change
// identity; it re-renders on every store change instead (useProject and useAudio subscribe).

// The Library (the NitroUI app's screens/library/LibraryScreen.tsx, area 7): voices and recordings kept for the whole
// organization, not one file. Search, two filters (Everything / Voices / Recordings, and on a line or not), the voices
// (always said to be AI voices), and a card per recording: play, who and when, length and size, its menu, its
// waveform, where it is used, and Place on a line. + Add records one or brings a file from this phone. Every step
// opens from the bottom (components/library/LibrarySheets.tsx).
// q218: a placed recording becomes a take on the line and is approved there, never in the Library; on a line that
// already plays an approved take the phone asks first, "Add it as another take" first.
//
// Params (both optional): lineId opens it as "From the Library" for that line (a line's Takes), where each recording
// has Add to put it there; chapterId is the chapter Place on a line starts in.
//
// Weak phones and networks: waveforms come from stored peaks (nothing decoded to draw them); each recording shows its
// size and loads only when its play button is pressed.

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button } from 'heroui-native'
import { ChevronDown, ChevronLeft, MapPin, Pause, Play, Plus, Sparkles } from 'lucide-react-native'
import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { shortDate } from '../components/audio/TakeSheets'
import { Wave } from '../components/audio/Wave'
import { Icon } from '../components/Icon'
import { LibrarySheets, playLibrary, useUsedWords, type LibrarySheetsHandle } from '../components/library/LibrarySheets'
import { emptyWords, filterRecordings, filterVoices, KIND_WORDS, libKey, ONLY_CONTRIBUTORS, PLACED_WORDS, refOf, type KindFilter, type LibraryFilters, type PlacedFilter } from '../components/library/libraryWords'
import { Empty, Group, GroupLabel, Row } from '../components/rows'
import { SearchBox, useChoice } from '../components/settings/parts'
import { notify } from '../components/toast'
import { sizeWords, type LibraryRecording } from '../data/audio'
import { player } from '../platform/audio'
import { useAudio, useProject, useSession } from '../state/app'
import { holdMenu } from '../components/hold'
import { Dropdown } from '../components/choice'

/** The filters, kept for this session so coming back finds them as they were. */
let kept: LibraryFilters = { kind: 'everything', placed: 'any' }

export default function LibraryPage() {
  const session = useSession()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  if (!session.project || !session.audio) {
    return (
      <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
        <Stack.Screen options={{ headerShown: false }} />
        <Header title="Library" onBack={() => router.back()} />
        <Empty>Open a project first; its Library opens with it.</Empty>
      </View>
    )
  }
  return <Library />
}

type Item = { kind: 'voices'; key: string } | { kind: 'label'; key: string; left: string; right?: string } | { kind: 'rec'; key: string; r: LibraryRecording } | { kind: 'empty'; key: string; text: string }

function Library() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { lineId, chapterId } = useLocalSearchParams<{ lineId?: string; chapterId?: string }>()
  const audio = useAudio()
  const store = useProject()
  const sheets = useRef<LibrarySheetsHandle>(null)
  const choice = useChoice()
  const [f, setF] = useState<LibraryFilters>(kept)
  const [query, setQuery] = useState('')
  const setFilters = (patch: Partial<LibraryFilters>) => {
    kept = { ...f, ...patch }
    setF(kept)
  }
  const name = (id: string) => store.person(id)?.name ?? id
  const lib = audio.library
  // From a line's Takes: only recordings go on a line
  const target = lineId ? store.line(lineId) : undefined
  const picking = !!target
  const voices = picking ? [] : filterVoices(lib.voices, f, query)
  const recordings = filterRecordings(lib.recordings, picking ? { ...f, kind: 'recordings' } : f, query, name, (id) => audio.usesOf(id).length > 0)

  const items: Item[] = []
  if (voices.length > 0) {
    items.push({ kind: 'label', key: 'l:voices', left: 'Voices' })
    items.push({ kind: 'voices', key: 'voices' })
  }
  if (picking || f.kind !== 'voices') {
    items.push({ kind: 'label', key: 'l:recs', left: 'Recordings', right: String(recordings.length) })
    if (recordings.length === 0) items.push({ kind: 'empty', key: 'empty', text: picking && lib.recordings.length === 0 ? 'The Library has no recordings yet.' : emptyWords(f, query) })
    for (const r of recordings) items.push({ kind: 'rec', key: r.id, r })
  }

  const add = () => (audio.canRecord ? sheets.current?.add() : notify('Adding to the Library is for Contributors and up.'))
  // Short choices open a small dropdown next to the button (q298)
  const kindOptions = (Object.keys(KIND_WORDS) as KindFilter[]).map((k) => ({ key: k, label: KIND_WORDS[k] }))
  const placedOptions = (Object.keys(PLACED_WORDS) as PlacedFilter[]).map((k) => ({ key: k, label: PLACED_WORDS[k] }))

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Stack.Screen options={{ headerShown: false }} />
      <Header
        title={picking ? 'From the Library' : 'Library'}
        sub={target ? `Onto ${refOf(store.project.chapters[target.chapterId], target)}` : undefined}
        onBack={() => router.back()}
        right={
          <Button variant="ghost" size="sm" onPress={add} className={audio.canRecord ? undefined : 'opacity-50'}>
            <Icon icon={Plus} size={20} tone="accent" />
            <Button.Label>Add</Button.Label>
          </Button>
        }
      />
      <View className="gap-1 px-4 pb-1">
        <SearchBox value={query} onChange={setQuery} placeholder={picking ? 'Find a recording' : 'Voices and recordings'} />
        <View className="flex-row flex-wrap gap-x-2">
          {picking ? null : (
            <Dropdown title="Show" value={f.kind} options={kindOptions} onChange={(k) => setFilters({ kind: k })}>
              <FilterButton label={KIND_WORDS[f.kind]} />
            </Dropdown>
          )}
          {f.kind !== 'voices' || picking ? (
            <Dropdown title="Recordings" value={f.placed} options={placedOptions} onChange={(k) => setFilters({ placed: k })}>
              <FilterButton label={PLACED_WORDS[f.placed]} />
            </Dropdown>
          ) : null}
        </View>
      </View>
      <LegendList
        data={items}
        keyExtractor={(x) => x.key}
        getItemType={(x) => x.kind}
        estimatedItemSize={150}
        recycleItems
        extraData={`${audio.getRevision()}|${store.getRevision()}`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 40 }}
        renderItem={({ item }) => {
          if (item.kind === 'label')
            return (
              <View className="flex-row pb-1.5 pt-3">
                <GroupLabel>{item.left}</GroupLabel>
                <View className="flex-1" />
                {item.right ? <GroupLabel>{item.right}</GroupLabel> : null}
              </View>
            )
          if (item.kind === 'empty') return <Text className="px-1 py-2 font-sans text-sm leading-5 text-muted">{item.text}</Text>
          if (item.kind === 'voices')
            return (
              <Group>
                {voices.map((v) => {
                  const lines = audio.voiceLines(v.id).length
                  const from = v.from ? name(v.from) : undefined
                  return (
                    <Row
                      key={v.id}
                      icon={Sparkles}
                      tone="ai"
                      title={`${v.name}${v.role ? ` · ${v.role}` : ''}`}
                      sub={`${from ? `AI voice, from ${from}` : 'AI voice'} · ${lines > 0 ? `speaks ${lines} ${lines === 1 ? 'line' : 'lines'}` : 'not used yet'}`}
                      next
                      onPress={() => sheets.current?.voice(v.id)}
                    />
                  )
                })}
              </Group>
            )
          return (
            <RecordingCard
              r={item.r}
              byName={name(item.r.by)}
              action={target ? 'add' : 'place'}
              onMenu={() => sheets.current?.clip(item.r.id)}
              onPlace={() => {
                if (!audio.canRecord) return notify(ONLY_CONTRIBUTORS)
                if (target) sheets.current?.placeOrAsk(item.r.id, target.id)
                else sheets.current?.place(item.r.id)
              }}
            />
          )
        }}
      />
      <LibrarySheets ref={sheets} startChapterId={chapterId ?? target?.chapterId} />
      {choice.sheet}
    </View>
  )
}

function Header({ title, sub, onBack, right }: { title: string; sub?: string; onBack: () => void; right?: ReactNode }) {
  return (
    <View className="h-16 flex-row items-center gap-2 px-2">
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} className="h-12 w-12 items-center justify-center">
        <Icon icon={ChevronLeft} size={26} tone="foreground" />
      </Pressable>
      <View className="min-w-0 flex-1">
        <Text className="font-sans text-[21px] font-semibold leading-7 text-foreground" numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  )
}

/** A filter's trigger; the dropdown around it takes the tap. */
function FilterButton({ label }: { label: string }) {
  return (
    <View accessible accessibilityRole="button" accessibilityLabel={label} className="h-9 flex-row items-center gap-1 px-3">
      <Text className="font-sans text-sm font-medium leading-5 text-accent">{label}</Text>
      <Icon icon={ChevronDown} size={16} tone="accent" />
    </View>
  )
}

/** A recording card: play, name, who and when, length and size, its menu, its waveform, where it is used, Place on a line. */
function RecordingCard({ r, byName, action, onMenu, onPlace }: { r: LibraryRecording; byName: string; action: 'place' | 'add'; onMenu: () => void; onPlace: () => void }) {
  const audio = useAudio()
  const usedWords = useUsedWords()
  const key = libKey(r.id)
  // Only this card's own playback re-renders it (the player ticks ten times a second)
  const playing = useSyncExternalStore(player.subscribe, () => player.get().key === key && player.get().isPlaying)
  const progress = useSyncExternalStore(player.subscribe, () => {
    const s = player.get()
    if (s.key !== key || r.durationSec <= 0) return -1
    return Math.round(Math.min(1, s.position / r.durationSec) * 200) / 200
  })
  const used = usedWords(r.id)
  return (
    // Hold the card for its menu (q302: no ⋯ on cards)
    <Pressable onLongPress={onMenu} accessibilityRole="button" accessibilityHint="Hold for the recording’s menu" {...holdMenu(onMenu)} className="mb-3 gap-2 rounded-3xl bg-surface px-4 pb-1 pt-3.5 active:bg-default">
      <View className="flex-row items-center gap-3">
        <Button isIconOnly variant="secondary" accessibilityLabel={playing ? 'Pause' : 'Play'} onPress={() => playLibrary(r, playing)}>
          <Icon icon={playing ? Pause : Play} size={18} tone="foreground" />
        </Button>
        <View className="min-w-0 flex-1">
          <Text className="font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
            {r.name}
          </Text>
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {`${byName}, ${shortDate(r.at)} · ${r.durationSec.toFixed(1)} s · ${sizeWords(r.sizeBytes)}`}
          </Text>
        </View>
      </View>
      <Wave levels={audio.waveform(r)} height={40} progress={progress} />
      <View className="min-h-11 flex-row items-center gap-2">
        <Text className={`min-w-0 flex-1 font-sans text-sm leading-5 ${used ? 'font-medium text-accent' : 'text-muted'}`} numberOfLines={1}>
          {used ? `On ${used}` : 'Not on a line yet'}
        </Text>
        <Button variant="ghost" size="sm" onPress={onPlace} className={audio.canRecord ? undefined : 'opacity-50'}>
          <Icon icon={action === 'add' ? Plus : MapPin} size={18} tone="accent" />
          <Button.Label>{action === 'add' ? 'Add to this line' : 'Place on a line'}</Button.Label>
        </Button>
      </View>
    </Pressable>
  )
}
