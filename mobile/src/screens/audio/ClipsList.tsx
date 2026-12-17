'use no memo'
// Area 6, Clips (m-clips-ruth, -playing, -empty): no timeline, one card per line, one tap from the Timeline (q210).
// The English (source) on the wash above, the translation on white below, then the recording as a plum strip with
// a round play button and its length, and one action row: the approval in plum words (tap to add or take back
// yours), Trim, Record and ⋯ with the number of takes. Lines with no recording show a dashed "Record this line".
// "Play all" plays each line's take in order; the card that plays is outlined in plum.

import { useMemo, useSyncExternalStore } from 'react'
import { createListDataSource, List, View, type ListItem } from 'nitro-ui-renderer'
import { useEffect } from 'react'
import { usePalette, useShadows } from '../../design/aquilla'
import { playEdits, type Take } from '../../data/audio'
import type { TLine } from '../../data/timeline'
import { useAudio, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { Icon, type IconName } from '../../ui/Icon'
import { Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { player } from '../../native/audio'
import { personName } from './ListenScreen'
import { PlayCircle, Wave } from './parts'

type Items = { top: { count: number }; card: { line: TLine } }

const clipsKey = (take: Take) => `clips|${take.id}`

function playTake(take: Take, source: string, onEnd?: () => void) {
  return player.play({ key: clipsKey(take), source, from: take.trim[0], to: take.trim[1], label: take.name, edits: playEdits(take) }, onEnd)
}

export function ClipsList({ chapterId, lines }: { chapterId: string; lines: TLine[] }) {
  const audio = useAudio()
  const dataSource = useMemo(() => createListDataSource<Items>({}), [])
  const rev = audio.getRevision()
  useEffect(() => {
    dataSource.replaceData([{ type: 'top', key: 'top', data: { count: lines.length } }, ...lines.map((line) => ({ type: 'card' as const, key: line.id, data: { line } }))])
  }, [dataSource, lines, rev, chapterId])
  const renderers = useMemo(
    () => ({
      top: () => (
        <View>
          <PlayAll lines={lines} />
          <Counts lines={lines} />
        </View>
      ),
      card: ({ item }: { item: ListItem<Items, 'card'> }) => <ClipCard line={item.data.line} />,
    }),
    [lines],
  )
  return <List dataSource={dataSource} renderers={renderers} estimatedItemSize={200} contentPadding={{ left: 12, right: 12, top: 0, bottom: 30 }} layout={{ flex: 1 }} />
}

function PlayAll({ lines }: { lines: TLine[] }) {
  const p = usePalette()
  const audio = useAudio()
  const pb = useSyncExternalStore(player.subscribe, player.get)
  const playingAll = !!pb.key?.startsWith('clips|') && pb.isPlaying
  const from = (i: number) => {
    for (let k = i; k < lines.length; k++) {
      const take = audio.playing(lines[k]!.id)
      const src = take ? audio.source(take) : undefined
      if (take && src) {
        void playTake(take, src, () => from(k + 1))
        return
      }
    }
  }
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 }}>
      <Pressable onPress={() => (playingAll ? player.pause() : from(0))} pressedScale={0.96} style={{ background: p.plum, cornerRadius: 22 }} layout={{ height: 44, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name={playingAll ? 'pause' : 'play'} size={20} color="#FFFFFF" />
        <T t="buttonSmall" color="#FFFFFF">{playingAll ? 'Pause' : 'Play all'}</T>
      </Pressable>
      <View layout={{ flex: 1 }} />
    </View>
  )
}

function Counts({ lines }: { lines: TLine[] }) {
  const p = usePalette()
  const nav = useNav()
  const audio = useAudio()
  const recorded = lines.filter((l) => audio.playing(l.id)).length
  const approved = lines.filter((l) => {
    const t = audio.playing(l.id)
    return t && audio.isApproved(t)
  }).length
  return (
    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
      <T t="meta" color={p.quiet} layout={{ flex: 1 }}>{`${recorded} of ${lines.length} lines recorded,\n${approved} approved`}</T>
      {recorded < lines.length ? (
        <Pressable onPress={() => nav.navigate('Elsewhere', { title: 'Voice the empty lines', text: 'Makes an AI voice for each line with no recording. Each arrives as a new take for a person to approve; it never replaces a person’s take. AI voices come from the server, so this waits for it. Not built in this step.' })} layout={{ height: 40, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="sparkles" size={19} color={p.violet} />
          <T t="metaStrong" color={p.violet}>Voice the empty lines</T>
        </Pressable>
      ) : null}
    </View>
  )
}

function ClipCard({ line }: { line: TLine }) {
  const p = usePalette()
  const shadows = useShadows()
  const nav = useNav()
  const audio = useAudio()
  const [, uiStore] = useUi()
  const take = audio.playing(line.id)
  const takes = audio.takes(line.id)
  const pb = useSyncExternalStore(player.subscribe, player.get)
  const mine = !!take && pb.key === clipsKey(take)
  const isPlaying = mine && pb.isPlaying
  const len = take ? take.trim[1] - take.trim[0] : 0
  const progress = mine && len > 0 ? Math.max(0, Math.min(1, (pb.position - take!.trim[0]) / len)) : -1
  const src = take ? audio.source(take) : undefined
  const toggle = () => {
    if (!take) return
    if (isPlaying) player.pause()
    else if (mine && progress > 0 && progress < 1) player.resume()
    else if (src) void playTake(take, src)
    else uiStore.toast('This recording isn’t on this phone, and it couldn’t be streamed.')
  }
  const approvedBy = take?.approvals.map((a) => (a.by === audio.me ? 'you' : personName(a.by))) ?? []
  const approvalWords = !take ? '' : approvedBy.length ? `Approved by ${approvedBy.join(' and ')}` : 'Approve'
  const action = (icon: IconName | undefined, label: string, onPress: () => void, isDisabled = false) => (
    <Pressable onPress={onPress} isDisabled={isDisabled} style={{ opacity: isDisabled ? 0.4 : 1 }} layout={{ height: 44, minWidth: 44, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
      {label ? <T t="metaStrong" color={p.slate}>{label}</T> : null}
      {icon ? <Icon name={icon} size={21} color={p.slate} /> : null}
    </Pressable>
  )
  return (
    <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card, borderColor: isPlaying ? p.plum : 'rgba(0,0,0,0)' }} layout={{ borderWidth: 2, marginBottom: 12, overflow: 'hidden' }}>
      <View style={{ background: p.wash }} layout={{ paddingHorizontal: 16, paddingVertical: 10 }}>
        <View layout={{ flexDirection: 'row', gap: 8 }}>
          <T t="verseNumber" color={p.blue}>{line.label}</T>
          <T t="source" color={p.slate} numberOfLines={2} layout={{ flex: 1 }}>{line.source}</T>
        </View>
      </View>
      <View layout={{ paddingHorizontal: 16, paddingTop: 10 }}>
        <T t="target" color={p.ink} numberOfLines={3}>{line.text || ' '}</T>
      </View>
      {take ? (
        <>
          <Pressable onPress={toggle} style={{ background: p.paper, borderColor: p.plum, cornerRadius: 18 }} layout={{ borderWidth: 1.5, marginHorizontal: 12, marginTop: 10, height: 60, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 7 }}>
            <PlayCircle isPlaying={isPlaying} onPress={toggle} size={46} />
            <Wave levels={audio.waveform(take)} height={40} progress={progress} layout={{ flex: 1 }} />
            <T t="meta" color={p.slate}>{progress >= 0 ? `${(progress * len).toFixed(1)} of ${len.toFixed(1)} s` : `${len.toFixed(1)} s`}</T>
          </Pressable>
          <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 4 }}>
            <Pressable
              onPress={() => {
                const was = audio.approvedByMe(take)
                const why = was ? undefined : audio.whyNotApprove(take)
                if (why) return uiStore.toast(why)
                audio.setApproved(take.id, !was)
              }}
              layout={{ flex: 1, height: 44, justifyContent: 'center', paddingHorizontal: 10 }}
            >
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                {approvedBy.length ? <Icon name="check" size={18} color={p.plum} /> : null}
                <T t="metaStrong" color={p.plum} numberOfLines={1}>{approvalWords}</T>
              </View>
            </Pressable>
            {action('scissors', '', () => nav.navigate('Station', { takeId: take.id }), !audio.canRecord)}
            {action('mic', '', () => nav.navigate('Record', { lineId: line.id }), !audio.canRecord)}
            {action('ellipsis', takes.length === 1 ? '1 take' : `${takes.length} takes`, () => nav.navigate('Takes', { lineId: line.id }))}
          </View>
        </>
      ) : (
        <Pressable
          onPress={() => nav.navigate('Record', { lineId: line.id })}
          isDisabled={!audio.canRecord}
          style={{ borderColor: p.quiet, cornerRadius: 18 }}
          layout={{ borderWidth: 1.5, margin: 12, height: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}
        >
          <Icon name="mic" size={20} color={p.plum} />
          <T t="metaStrong" color={p.plum}>Record this line</T>
        </Pressable>
      )}
    </View>
  )
}
