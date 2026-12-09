'use no memo'
// Area 4: the Listen screen (mock-ups m-listen, -play, -list, -none, -dark, -commenter, m-approve-unheard), built
// like a podcast player (q204): the line that plays set large on top, a solid player in thumb reach at the bottom,
// and one wide plum button that approves and plays the next line (q205). Plum is audio everywhere (q206); text
// states stay green and amber. Below the line card, the chapter's plum meter (tap a segment to jump) and every
// line with its recording state. Playing lives in the ListenQueue (data/listen.ts), so it carries on in the slim
// player above the dock when this screen is left.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createListDataSource, List, useSafeAreaInsets, View, type ListItem } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { clock } from '../../data/audio'
import { approveButton, listenKey, recordingWords, type ListenMode } from '../../data/listen'
import { lineRef, type Line } from '../../data/types'
import { useApp, useAudio, useListen, useProject, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { Icon, type IconName } from '../../ui/Icon'
import { Dot, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { usePan } from '../../ui/gestures'
import { player, usePlayback } from '../../native/audio'
import { AudioButton, Wave } from './parts'

type Items = {
  card: { lineId: string }
  meter: { chapterId: string }
  row: { lineId: string; index: number; first: boolean; last: boolean }
}

/** "carol" → "Carol" (the sample's people are lower-case ids). */
export function personName(name: string) {
  return name ? name[0]!.toUpperCase() + name.slice(1) : name
}

function joinNames(names: string[]) {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** True while this line plays: a primitive, so a cell only re-renders when it flips (not at every position tick). */
function useIsPlaying(lineId: string) {
  return useSyncExternalStore(player.subscribe, () => {
    const s = player.get()
    return s.key === listenKey(lineId) && s.isPlaying
  })
}

export function ListenScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const { lineId: openedOn } = useParams('Listen')
  const store = useProject()
  const audio = useAudio()
  const [ls, listen] = useListen()
  const [, uiStore] = useUi()
  const [askUnheard, setAskUnheard] = useState(false)

  useEffect(() => {
    listen.open(openedOn)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openedOn])

  const lineId = ls.lineId ?? openedOn
  const line = store.line(lineId)
  const chapter = line ? store.chapter(line.chapterId) : undefined
  const file = chapter ? store.file(chapter.fileId) : undefined
  const lines = chapter ? store.chapterLines(chapter.id) : []

  const dataSource = useMemo(() => createListDataSource<Items>({ isContentEqualByType: { row: (a, b) => a.data.index === b.data.index && a.data.first === b.data.first && a.data.last === b.data.last } }), [])
  const rev = store.getRevision()
  useEffect(() => {
    if (!chapter) return
    const items: ListItem<Items>[] = [
      { type: 'card', key: lineId, data: { lineId } },
      { type: 'meter', key: 'meter', data: { chapterId: chapter.id } },
      ...lines.map((l, i) => ({ type: 'row' as const, key: l.id, data: { lineId: l.id, index: i, first: i === 0, last: i === lines.length - 1 } })),
    ]
    dataSource.replaceData(items)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, lineId, chapter?.id, dataSource])

  const renderers = useMemo(
    () => ({
      card: ({ item }: { item: ListItem<Items, 'card'> }) => <LineCardBig lineId={item.data.lineId} />,
      meter: ({ item }: { item: ListItem<Items, 'meter'> }) => <ChapterMeter chapterId={item.data.chapterId} />,
      row: ({ item }: { item: ListItem<Items, 'row'> }) => <LineRow {...item.data} />,
    }),
    [],
  )

  if (!line || !chapter || !file) {
    return (
      <View style={{ background: p.mist }} layout={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30 }}>
        <T t="body" color={p.quiet}>This line isn’t here any more.</T>
      </View>
    )
  }

  const status = store.status
  const synced = status.kind === 'synced' && audio.status.waiting === 0
  const statusWords = synced ? 'synced' : !store.isOnline ? `offline, ${store.waitingCount + audio.status.waiting} waiting` : 'saving…'
  const modes: { key: ListenMode; label: string }[] = [
    { key: 'takes', label: `${file.targetLanguage} takes` },
    { key: 'source', label: file.sourceLanguage.replace(/\s*\(.*\)$/, '') },
    { key: 'both', label: 'Both' },
  ]
  const setMode = (m: ListenMode) => {
    listen.setMode(m)
    if (m !== 'takes') uiStore.toast(`This file has no ${modes[1]!.label} recording yet, so Listen plays the ${file.targetLanguage} takes.`)
  }

  return (
    <View style={{ background: p.mist }} layout={{ flex: 1, paddingTop: insets.top }}>
      {/* .hd — ‹ · Listen / ● Psalms 1 · synced · ⋯ */}
      <View layout={{ height: 64, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingRight: 12 }}>
        <RoundButton icon="chevron-left" onPress={() => nav.goBack()} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <T t="headerTitle" color={p.ink}>Listen</T>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
            <Dot color={synced ? p.leaf : store.isOnline ? p.quiet : p.amber} />
            <T t="headerSub" color={p.quiet} numberOfLines={1}>{`${chapter.title} · ${statusWords}`}</T>
          </View>
        </View>
        <RoundButton icon="ellipsis" onPress={() => nav.navigate('ListenOptions')} />
      </View>

      {/* .seg — what plays */}
      <Segmented options={modes} value={ls.mode} onChange={setMode} layout={{ marginHorizontal: 12, marginBottom: 10 }} />

      <List
        dataSource={dataSource}
        renderers={renderers}
        estimatedItemSize={70}
        anchorItem={audio.settings.follow ? { type: 'card', key: lineId, alignment: 0 } : undefined}
        contentPadding={{ left: 16, right: 16, top: 0, bottom: 24 }}
        layout={{ flex: 1 }}
      />
      {/* "More below" cue */}
      <View layout={{ height: 22, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="chevron-down" size={18} color={p.quiet} />
      </View>

      <PlayerPanel line={line} lines={lines} onAskUnheard={() => setAskUnheard(true)} />

      {askUnheard ? (
        <ApproveUnheard
          takeName={audio.playing(line.id)?.name ?? 'This take'}
          onListen={() => {
            setAskUnheard(false)
            void listen.play(line.id, { playOn: false })
          }}
          onApprove={() => {
            setAskUnheard(false)
            approveNow(line.id)
          }}
          onCancel={() => setAskUnheard(false)}
        />
      ) : null}
      <TopToast />
    </View>
  )

  function approveNow(id: string) {
    const take = audio.playing(id)
    const r = listen.approve(id)
    const l = store.line(id)
    const ref = l && chapter ? lineRef(chapter, l) : ''
    if (r && take) uiStore.toast(`${take.name} approved for ${ref}${r.movedOn ? '. Playing the next line.' : '.'}`, { label: 'Undo', run: r.undo })
  }
}

/** .ls-now — the line card: reference and "line 5 of 10", the source in two lines, the text state with its own
 * button, then the translation set large. A plum ring while it plays; swipe left or right for the next line. */
function LineCardBig({ lineId }: { lineId: string }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const { listen, ui } = useApp()
  const [showAll, setShowAll] = useState(false)
  const isPlaying = useIsPlaying(lineId)
  const swipe = usePan('x', {
    onEnd: (dx, _dy, vx, _vy, _v, cancelled) => {
      if (cancelled) return
      if (dx < -60 || vx < -600) listen.next()
      else if (dx > 60 || vx > 600) listen.prev()
    },
  })
  const line = store.line(lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const lines = store.chapterLines(chapter.id)
  const at = lines.findIndex((l) => l.id === lineId)
  const ref = line.kind === 'heading' ? 'Heading' : `${chapter.number}:${line.verse}`
  const names = line.validations.map((v) => (v.by === store.me.id ? 'you' : personName(store.person(v.by)?.name ?? v.by)))
  const mine = line.validations.some((v) => v.by === store.me.id)
  const hasText = line.target.trim() !== ''
  const canValidate = store.can('validate')
  const validated = line.validations.length > 0
  const buttonLabel = !canValidate ? 'Reviewers validate' : mine ? 'Remove my validation' : validated ? 'Add my validation' : 'Validate text'
  const toggle = () => {
    if (!canValidate) {
      ui.toast(store.whyNot('validate'))
      return
    }
    const r = store.toggleValidation(lineId)
    if (r.ok) ui.toast(r.validated ? `Validated ${lineRef(chapter, line)}` : `Removed my validation of ${lineRef(chapter, line)}`, { label: 'Undo', run: () => store.undo() })
    else ui.toast(r.reason)
  }
  const longSource = line.source.length > 90
  return (
    <View
      gestureRecognizers={[swipe]}
      style={{ background: p.paper, cornerRadius: 24, borderColor: isPlaying ? p.plum : 'rgba(0,0,0,0)', boxShadow: shadows.card }}
      layout={{ borderWidth: 2, overflow: 'hidden', marginBottom: 14 }}
    >
      <View style={{ background: p.wash }} layout={{ paddingTop: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 16, marginBottom: 6 }}>
          <T t="verseNumber" color={p.blue}>{ref}</T>
          <T t="headerSub" color={p.quiet}>{`line ${at + 1} of ${lines.length}`}</T>
        </View>
        <T t="source" color={p.slate} numberOfLines={showAll || !longSource ? undefined : 2}>{line.source}</T>
        {longSource ? (
          <Pressable onPress={() => setShowAll(!showAll)} layout={{ height: 34, justifyContent: 'center', alignSelf: 'flex-start' }}>
            <T t="metaStrong" color={p.blue}>{showAll ? 'Show less' : 'Show all'}</T>
          </Pressable>
        ) : null}
      </View>
      {hasText ? (
        <View style={{ borderColor: p.line }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 16, paddingVertical: 6}}>
          <Pressable onPress={() => ui.toast(validated ? `Validated by ${joinNames(names)}.` : 'Nobody has validated this text yet.')} layout={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44 }}>
            <Icon name={validated ? 'check-check' : 'circle'} size={18} color={validated ? p.leaf : p.amber} />
            <T t="state" color={validated ? p.leaf : p.amber} layout={{ flexShrink: 1 }}>{validated ? `Validated by ${joinNames(names)}` : 'Text not validated yet'}</T>
          </Pressable>
          <Pressable onPress={toggle} style={{ borderColor: !canValidate ? p.line : mine ? p.line : p.leafSoft, cornerRadius: 14 }} layout={{ borderWidth: 1.5, height: 44, paddingHorizontal: 12, justifyContent: 'center', flexShrink: 0 }}>
            <T t="state" color={!canValidate || mine ? p.quiet : p.leaf}>{buttonLabel}</T>
          </Pressable>
        </View>
      ) : (
        <View style={{ borderColor: p.line }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 16, minHeight: 50}}>
          <Icon name="circle" size={18} color={p.quiet} />
          <T t="state" color={p.quiet}>No translation yet: the source is read</T>
        </View>
      )}
      <View style={{ background: p.line }} layout={{ height: 1 }} />
      <T t="listenLine" color={p.ink} layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 18 }}>{hasText ? line.target : line.source}</T>
    </View>
  )
}

/** .ls-meter — the chapter's plum meter (one segment per line, tap to jump), its legend and the count. */
function ChapterMeter({ chapterId }: { chapterId: string }) {
  const p = usePalette()
  const store = useProject()
  const audio = useAudio()
  const { listen } = useApp()
  const lines = store.chapterLines(chapterId)
  const shown = lines.length > 40 ? lines.filter((_, i) => i % Math.ceil(lines.length / 40) === 0) : lines
  const colour = (l: Line) => {
    const t = audio.playing(l.id)
    return !t ? p.track : audio.isApproved(t) ? p.plum : p.plumSoft
  }
  const approved = lines.filter((l) => {
    const t = audio.playing(l.id)
    return t && audio.isApproved(t)
  }).length
  const jump = (id: string) => (listen.isPlaying() ? void listen.play(id) : listen.open(id))
  return (
    <View layout={{ paddingHorizontal: 4, paddingBottom: 12 }}>
      <View layout={{ flexDirection: 'row', gap: 3, height: 26, alignItems: 'center' }}>
        {shown.map((l) => (
          <Pressable key={l.id} onPress={() => jump(l.id)} layout={{ flex: 1, height: 26, justifyContent: 'center' }}>
            <View style={{ background: colour(l), cornerRadius: 4 }} layout={{ height: 8 }} />
          </Pressable>
        ))}
      </View>
      <T t="meterCaptionBold" color={p.plum} layout={{ marginTop: 2 }}>{`${approved} of ${lines.length} recordings approved`}</T>
      <View layout={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginTop: 6 }}>
        <Legend color={p.plum} label="approved" />
        <Legend color={p.plumSoft} label="to check" />
        <Legend color={p.track} label="not recorded" />
      </View>
    </View>
  )
}

function Legend({ color, label }: { color: string; label: string }) {
  const p = usePalette()
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ background: color, cornerRadius: 3 }} layout={{ width: 12, height: 12 }} />
      <T t="small" color={p.quiet}>{label}</T>
    </View>
  )
}

/** .ls-list — one line: its number, its words on one line, and its recording state with the take's length. */
function LineRow({ lineId, first, last }: { lineId: string; index: number; first: boolean; last: boolean }) {
  const p = usePalette()
  const store = useProject()
  const audio = useAudio()
  const [ls, listen] = useListen()
  const line = store.line(lineId)
  if (!line) return null
  const take = audio.playing(lineId)
  const words = recordingWords(audio, take, (id) => personName(store.person(id)?.name ?? id))
  const current = ls.lineId === lineId
  const tone = words.tone === 'approved' ? p.plum : words.tone === 'check' ? p.amber : p.quiet
  const short = words.tone === 'approved' ? 'Approved' : words.tone === 'check' ? (take && take.approvals.length > 0 ? words.words : 'Not approved yet') : 'Not recorded yet'
  return (
    <Pressable
      onPress={() => (listen.isPlaying() ? void listen.play(lineId) : listen.open(lineId))}
      pressedScale={0.99}
      style={{ background: p.paper, cornerRadius: first || last ? 24 : 0, maskedCorners: first && last ? undefined : first ? ['topLeft', 'topRight'] : ['bottomLeft', 'bottomRight'] }}
      layout={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, minHeight: 60, paddingVertical: 9, overflow: 'hidden' }}
    >
      {current ? <View style={{ background: p.plumSoft, opacity: 0.45 }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} /> : null}
      {first ? null : <View style={{ background: p.line }} layout={{ position: 'absolute', left: 16, right: 0, top: 0, height: 1 }} />}
      <T t="verseNumber" color={p.blue} layout={{ width: 34 }}>{line.kind === 'heading' ? 'H' : String(line.verse ?? '')}</T>
      <View layout={{ flex: 1, minWidth: 0 }}>
        <T t="listRow" color={p.ink} numberOfLines={1}>{line.target.trim() ? line.target : line.source}</T>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
          {words.tone === 'approved' ? <Icon name="check-check" size={15} color={tone} /> : null}
          <T t="metaStrong" color={tone} numberOfLines={1}>{take ? `${short} · ${(take.trim[1] - take.trim[0]).toFixed(1)} s` : short}</T>
        </View>
      </View>
    </Pressable>
  )
}

/** .ls-pl — the solid player: the recording's state and the take, the scrubber with times, the controls, and the
 * wide approve button. */
function PlayerPanel({ line, lines, onAskUnheard }: { line: Line; lines: Line[]; onAskUnheard: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const nav = useNav()
  const store = useProject()
  const audio = useAudio()
  const [ls, listen] = useListen()
  const { ui } = useApp()
  const playback = usePlayback()
  const take = audio.playing(line.id)
  const takes = audio.takes(line.id)
  const key = listenKey(line.id)
  const mine = playback.key === key
  const isPlaying = mine && playback.isPlaying
  const length = take ? take.trim[1] - take.trim[0] : 0
  const elapsed = take && mine ? Math.max(0, Math.min(length, playback.position - take.trim[0])) : 0
  const words = recordingWords(audio, take, (id) => personName(store.person(id)?.name ?? id))
  const at = lines.findIndex((l) => l.id === line.id)
  const next = listen.neighbour(line.id, 1)
  const button = approveButton(audio, take, !!listen.neighbour(line.id, 1, audio.settings.skipEmpty))
  const who = take ? (take.by === 'ai' ? 'AI voice' : personName(store.person(take.by)?.name ?? take.by)) : ''
  const stateIcon: IconName = words.tone === 'approved' ? 'check-check' : words.tone === 'check' ? 'circle' : 'mic'
  const stateColor = words.tone === 'approved' ? p.plum : words.tone === 'check' ? p.amber : p.quiet
  const textChanged = take?.textWhenRecorded !== undefined && take.textWhenRecorded !== line.target

  const onWide = () => {
    if (button.kind === 'record') nav.navigate('Record', { lineId: line.id })
    else if (button.kind === 'blocked') ui.toast(button.why ?? button.label)
    else if (button.kind === 'remove') {
      const undo = listen.removeApproval(line.id)
      if (undo) ui.toast('Your approval is taken back.', { label: 'Undo', run: undo })
    } else if (take && !listen.hasHeard(take.id)) onAskUnheard()
    else {
      const r = listen.approve(line.id)
      if (r && take) ui.toast(`${take.name} approved${r.movedOn ? '. Playing the next line.' : '.'}`, { label: 'Undo', run: r.undo })
    }
  }

  return (
    <View style={{ background: p.paper, cornerRadius: 30, boxShadow: shadows.float }} layout={{ paddingTop: 16, paddingHorizontal: 16, paddingBottom: insets.bottom + 14 }}>
      {/* State, take, Takes (N) › */}
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46 }}>
        <View layout={{ flex: 1, minWidth: 0 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Icon name={stateIcon} size={19} color={stateColor} />
            <T t="playerState" color={stateColor} numberOfLines={1} layout={{ flexShrink: 1 }}>{take ? words.words : 'No recording on this line'}</T>
          </View>
          <T t="meta" color={textChanged ? p.amber : p.quiet} numberOfLines={1} layout={{ marginTop: 2 }}>
            {take ? `${take.name} · ${who} · ${length.toFixed(1)} s · ${textChanged ? 'text changed since' : 'not checked yet'}` : 'Record it with the button below, or skip to the next'}
          </T>
        </View>
        {take ? (
          <Pressable onPress={() => nav.navigate('Takes', { lineId: line.id })} layout={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: 44, flexShrink: 0 }}>
            <T t="rowRightStrong" color={p.blue} numberOfLines={1} layout={{ flexShrink: 0 }}>{`Takes (${takes.length})`}</T>
            <Icon name="chevron-right" size={18} color={p.blue} />
          </Pressable>
        ) : null}
      </View>

      {/* The scrubber: tap anywhere on the waveform to jump */}
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 52, marginTop: 4 }}>
        <T t="meta" color={p.slate} layout={{ width: 52 }}>{clock(elapsed)}</T>
        {take ? (
          <View layout={{ flex: 1, height: 44, justifyContent: 'center' }}>
            <Wave levels={take.peaks} bars={40} height={34} progress={mine ? elapsed / Math.max(0.01, length) : 0} rest={p.track} />
            <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row' }}>
              {Array.from({ length: 20 }, (_, i) => (
                <Pressable key={i} pressedScale={1} onPress={() => listen.seekTo((i + 0.5) / 20)} layout={{ flex: 1 }} />
              ))}
            </View>
          </View>
        ) : (
          <View style={{ borderColor: p.track, cornerRadius: 12 }} layout={{ flex: 1, height: 40, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' }}>
            <T t="meta" color={p.quiet}>Nothing to play on this line</T>
          </View>
        )}
        <T t="meta" color={p.slate} align="end" layout={{ width: 52 }}>{clock(length)}</T>
      </View>

      {/* 1× · ⏮ · Play · ⏭ · Repeat line */}
      <View layout={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginBottom: 12 }}>
        <Pressable onPress={() => nav.navigate('ListenSpeed')} layout={{ width: 56, height: 48, alignItems: 'center', justifyContent: 'center' }}>
          <T t="speedButton" color={audio.settings.speed === 1 ? p.slate : p.plum}>{`${audio.settings.speed}×`}</T>
        </Pressable>
        <Pressable onPress={() => listen.prev()} isDisabled={at <= 0 && !mine} layout={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="skip-back" size={28} color={at <= 0 && !mine ? p.track : p.ink} />
        </Pressable>
        <Pressable
          onPress={() => (take ? listen.toggle() : ui.toast('Nothing recorded on this line yet.'))}
          pressedScale={0.93}
          style={{ background: take ? p.plum : p.plumSoft, cornerRadius: 36 }}
          layout={{ width: 72, height: 72, alignItems: 'center', justifyContent: 'center' }}
        >
          <Icon name={isPlaying ? 'pause' : 'play'} size={32} color="#FFFFFF" layout={isPlaying ? undefined : { marginLeft: 3 }} />
        </Pressable>
        <Pressable onPress={() => listen.next()} isDisabled={!next} layout={{ width: 56, height: 56, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="skip-forward" size={28} color={next ? p.ink : p.track} />
        </Pressable>
        <Pressable onPress={() => listen.setRepeat(!ls.repeat)} style={{ background: ls.repeat ? p.plumSoft : undefined, cornerRadius: 12 }} layout={{ width: 64, height: 56, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <Icon name="repeat" size={19} color={ls.repeat ? p.plum : p.quiet} />
          <T t="ctlLabel" color={ls.repeat ? p.plum : p.quiet} align="center">Repeat line</T>
        </Pressable>
      </View>

      {/* The wide button: Approve, play next / Remove my approval / Record this line + Next / why not */}
      <View layout={{ flexDirection: 'row', gap: 10 }}>
        <AudioButton
          tone={button.kind === 'approve' || button.kind === 'record' ? 'plum' : 'plain'}
          icon={button.kind === 'approve' ? 'check-check' : button.kind === 'remove' ? 'undo-2' : button.kind === 'record' ? 'mic' : 'info'}
          label={button.label}
          onPress={onWide}
          layout={{ flex: 1 }}
        />
        {button.kind === 'record' && next ? <AudioButton label="Next ›" onPress={() => listen.next()} layout={{ flex: 0, paddingHorizontal: 22 }} /> : null}
      </View>
    </View>
  )
}

/** m-approve-unheard — approving a take that hasn't been played in this session asks first. */
function ApproveUnheard({ takeName, onListen, onApprove, onCancel }: { takeName: string; onListen: () => void; onApprove: () => void; onCancel: () => void }) {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <View layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' }}>
      <Pressable onPress={onCancel} pressedScale={1} style={{ background: p.scrim }} layout={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }} />
      <View style={{ background: p.sheet, cornerRadius: 30 }} layout={{ paddingTop: 10, paddingHorizontal: 16, paddingBottom: insets.bottom + 16 }}>
        <View style={{ background: p.track, cornerRadius: 3 }} layout={{ width: 40, height: 5, alignSelf: 'center', marginBottom: 12 }} />
        <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
          <View layout={{ flex: 1 }}>
            <T t="sheetTitle" color={p.ink}>Approve without listening?</T>
            <T t="sheetSub" color={p.quiet} layout={{ marginTop: 3 }}>{`You haven’t played ${takeName} yet`}</T>
          </View>
          <RoundButton icon="x" size={36} iconSize={19} onPress={onCancel} />
        </View>
        <T t="hint" color={p.quiet} layout={{ paddingHorizontal: 6, paddingTop: 12, paddingBottom: 16 }}>An approval says the recording says the line well. Listening first takes a few seconds.</T>
        <View layout={{ flexDirection: 'row', gap: 10 }}>
          <AudioButton label="Approve anyway" onPress={onApprove} />
          <AudioButton tone="plum" icon="play" label="Listen first" onPress={onListen} />
        </View>
      </View>
    </View>
  )
}

/** Messages in Listen sit at the top, clear of the player and the sheets. */
function TopToast() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const [ui, uiStore] = useUi()
  const t = ui.toast
  if (!t) return null
  return (
    <View style={{ background: p.inverse, cornerRadius: 20 }} layout={{ position: 'absolute', left: 16, right: 16, top: insets.top + 66, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 8, paddingVertical: 8 }}>
      <T t="toast" color={p.onInverse} layout={{ flex: 1 }}>{t.text}</T>
      {t.action ? (
        <Pressable onPress={() => { t.action?.run(); uiStore.hideToast() }} layout={{ height: 42, paddingHorizontal: 16, justifyContent: 'center' }}>
          <T t="toastAction" color={p.inverseLink}>{t.action.label}</T>
        </Pressable>
      ) : null}
    </View>
  )
}
