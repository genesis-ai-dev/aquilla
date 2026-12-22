'use no memo'
// One line = one card (mock-up .card): the source on the tinted half above, the translation below. Each half has its
// own menu, opened by holding that half (q302, Sam Dec 17: no ⋯ on the card; only the half you press reacts, since
// each half opens a different menu). Validation lives here (meeting Dec 14: not in the editor), in two places:
//   - the state words in the card's footer ("Not validated yet" → tap validates; "Validated" → tap removes mine)
//   - swipe right on the card → Validate / Remove (the panel says which)
// Swipe left → Comment. Tap → write the translation in place on the card (q324, components/file/InPlace.tsx; its
// expand button opens the full-screen editor). Long-press a half → that half's menu sheet. While selecting, a tap
// ticks the line. The swipe is gesture-handler's own Swipeable (no custom animation).
// A very long source scrolls inside its half (meeting Dec 14: large source lines must be readable in full).

import { useBibleType } from '../bibleFont'
import { CheckCheck, Circle, MessageSquare, MessageSquarePlus, Mic, Pause, Pencil, Play, Sparkles, Users } from 'lucide-react-native'
import { createContext, useContext, useRef, useSyncExternalStore } from 'react'
import { listenKey } from '../../data/listen'
import { player } from '../../platform/audio'
import { Pressable, ScrollView, Text, View } from 'react-native'
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'
import type { Line, LineState } from '../../data/types'
import { openThreads } from '../../data/types'
import { readable } from '../../data/footnotes'
import { Icon } from '../Icon'
import { ConflictNote } from './ConflictNote'
import { Tick } from '../choice'
import { holdMenu } from '../hold'
import { InPlaceHalf, useInPlace } from './InPlace'
import type { InPlaceHub } from './inPlaceHub'

export type CardData = {
  line: Line
  state: LineState
  /** "4" for verses; "Heading" for a heading. */
  number: string
  isTicking: boolean
  isTicked: boolean
  focus?: 'source' | 'target'
  scale: number
  showNumbers: boolean
  showLabels: boolean
  showBackTranslation: boolean
  /** Editor settings → Footnotes: Shown puts each note in brackets; otherwise a small mark. */
  showFootnotes?: boolean
  highlightComments: boolean
  remoteBy?: string
  /** Someone else has this line open in their editor right now (Live). */
  editingBy?: string
  canValidate: boolean
  /** I validated it, so validating again removes my validation. */
  isMineValidated: boolean
}

export type CardActions = {
  open(lineId: string): void
  menu(lineId: string, half: 'source' | 'target'): void
  toggleValidation(lineId: string): void
  draft(lineId: string): void
  comments(lineId: string): void
  history(lineId: string): void
  tick(lineId: string): void
  /** The card's play (this line's take, through Listen's queue) and mic (the recorder). */
  audio(lineId: string, what: 'play' | 'record'): void
  /** The card written in place, if any (q324). */
  inPlace?: InPlaceHub
}

export const CardActionsContext = createContext<CardActions | undefined>(undefined)

function useActions() {
  const a = useContext(CardActionsContext)
  if (!a) throw new Error('LineCard needs CardActionsContext')
  return a
}

const STATE: Record<LineState, { icon: typeof CheckCheck; words: string; tone: string; iconTone: 'success' | 'warning' | 'accent' }> = {
  validated: { icon: CheckCheck, words: 'Validated', tone: 'text-success', iconTone: 'success' },
  translated: { icon: Circle, words: 'Not validated yet', tone: 'text-warning', iconTone: 'warning' },
  ai: { icon: Sparkles, words: 'AI draft', tone: 'text-accent', iconTone: 'accent' },
  empty: { icon: Sparkles, words: 'Draft with AI', tone: 'text-accent', iconTone: 'accent' },
}

/** Sources longer than this scroll inside their half instead of making one card taller than the screen. */
const LONG_SOURCE = 420

export function LineCard({ d }: { d: CardData }) {
  const a = useActions()
  const bible = useBibleType()
  const swipe = useRef<SwipeableMethods>(null)
  const line = d.line
  const id = line.id
  const isHeading = line.kind === 'heading'
  // Bible text in Literata (or the interface's sans with Match interface on, q325): the source a size smaller in
  // slate, the translation larger; a heading's source in italic and its translation in the semibold
  const fontSize = 16.5 * d.scale
  const lineHeight = bible.line(Math.round(fontSize * 1.58))
  const targetSize = (isHeading ? 21 : 19.5) * d.scale
  const targetLine = bible.line(Math.round(targetSize * (isHeading ? 1.45 : 1.6)))
  const st = STATE[d.state]
  const open = () => (d.isTicking ? a.tick(id) : a.open(id))
  // Being written in place: the translation half is the text box (one card at a time; only this card re-renders)
  const inPlace = useInPlace(a.inPlace, id)
  const editing = inPlace && a.inPlace?.actions && !d.isTicking ? inPlace : undefined
  const ring = d.isTicked || (d.focus !== undefined && !editing)
  const sourceText = line.source || 'No source text yet.'

  const sourceBody = (
    <Text className={`${isHeading ? 'font-serif-italic' : 'font-serif'} text-slate`} style={[{ fontSize, lineHeight }, bible.font(sourceText, isHeading ? 'italic' : 'regular')]}>
      {d.showNumbers && !isHeading ? <Text className="font-sans font-bold text-accent" style={{ fontSize: 15 * d.scale }}>{`${d.number}  `}</Text> : null}
      {sourceText}
    </Text>
  )

  const card = (
    <View className={`overflow-hidden rounded-3xl bg-surface shadow-surface ${ring ? 'border-2 border-accent' : 'border-2 border-surface'}`}>
      {/* Source half */}
      <Pressable
        onPress={open}
        onLongPress={() => a.menu(id, 'source')}
        accessibilityRole="button"
        accessibilityHint="Hold for the source’s menu"
        {...holdMenu(() => a.menu(id, 'source'))}
        className={`flex-row gap-1 py-3 pl-4 pr-4 active:bg-default ${d.focus === 'source' || d.isTicked ? 'bg-default' : 'bg-line-source'}`}
      >
        {d.isTicking ? (
          <View className="pr-2 pt-0.5">
            <Tick on={d.isTicked} onChange={() => a.tick(id)} />
          </View>
        ) : null}
        <View className="min-w-0 flex-1">
          {isHeading ? <Text className="font-sans text-sm font-semibold leading-5 text-muted">Heading</Text> : null}
          {sourceText.length > LONG_SOURCE ? (
            <ScrollView nestedScrollEnabled style={{ maxHeight: lineHeight * 9 }} showsVerticalScrollIndicator>
              {sourceBody}
            </ScrollView>
          ) : (
            sourceBody
          )}
        </View>
      </Pressable>

      {/* Translation half */}
      {editing ? (
        <>
          <InPlaceHalf e={editing} actions={a.inPlace!.actions!} label={d.showLabels ? line.label : undefined} fontSize={targetSize} lineHeight={targetLine} isHeading={isHeading} />
          {line.conflict ? (
            <View className="px-4 pb-3">
              <ConflictNote lineId={id} compact onResolved={editing.reload} />
            </View>
          ) : null}
        </>
      ) : (
      <Pressable
        onPress={open}
        onLongPress={() => a.menu(id, 'target')}
        accessibilityRole="button"
        accessibilityHint="Hold for the translation’s menu"
        {...holdMenu(() => a.menu(id, 'target'))}
        className={`pl-4 pr-1 pt-3 active:bg-default ${d.focus === 'target' ? 'bg-default' : ''}`}
      >
        {d.showLabels && line.label ? <Text className="pb-1 font-sans text-xs font-medium leading-4 text-muted">{line.label}</Text> : null}
        <View className="flex-row">
          <View className="min-w-0 flex-1 pr-3">
            {d.state === 'empty' ? (
              <View className="flex-row items-center gap-2 rounded-2xl border border-dashed border-border px-4 py-4">
                <Icon icon={Pencil} size={18} />
                <Text className="font-sans text-base leading-6 text-muted">{isHeading ? 'Tap to write the heading' : 'Tap to write the translation'}</Text>
              </View>
            ) : (
              <Text className={`${isHeading ? 'font-serif-strong' : 'font-serif-text'} text-foreground`} style={[{ fontSize: targetSize, lineHeight: targetLine }, bible.font(line.target, isHeading ? 'strong' : 'text')]}>
                {readable(line.target, !!d.showFootnotes)}
              </Text>
            )}
            {d.showBackTranslation && !isHeading ? <Text className="pt-1.5 font-sans text-sm leading-5 text-muted">{line.backTranslation ?? 'No back-translation yet.'}</Text> : null}
          </View>
        </View>

        {line.conflict ? (
          <View className="pr-3 pt-2">
            <ConflictNote lineId={id} compact />
          </View>
        ) : null}
        {isHeading ? (
          <View className="h-3" />
        ) : (
          // The footer: the state in coloured words (tap to validate), comments, someone else's change, play, record
          <View className="h-12 flex-row items-center gap-3">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={d.state === 'empty' ? 'Draft with AI' : d.isMineValidated ? 'Remove my validation' : 'Validate'}
              onPress={() => (d.state === 'empty' ? a.draft(id) : a.toggleValidation(id))}
              className="h-11 flex-row items-center gap-1.5"
            >
              <Icon icon={st.icon} size={d.state === 'translated' ? 16 : 18} tone={st.iconTone} />
              <Text className={`font-sans text-sm font-medium leading-5 ${st.tone}`}>{st.words}</Text>
            </Pressable>
            {line.comments.length > 0 ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Comments" onPress={() => a.comments(id)} className={`h-11 flex-row items-center gap-1.5 rounded-lg px-1 ${d.highlightComments && openThreads(line) > 0 ? 'bg-default' : ''}`}>
                <Icon icon={MessageSquare} size={18} tone="accent" />
                <Text className="font-sans text-sm font-medium leading-5 text-accent">{String(line.comments.length)}</Text>
              </Pressable>
            ) : null}
            {d.editingBy ? (
              <View className="h-11 shrink flex-row items-center gap-1.5">
                <Icon icon={Pencil} size={16} tone="warning" />
                <Text className="shrink font-sans text-sm leading-5 text-warning" numberOfLines={1}>{`${d.editingBy} is editing`}</Text>
              </View>
            ) : d.remoteBy ? (
              <Pressable onPress={() => a.history(id)} className="h-11 shrink flex-row items-center gap-1.5">
                <Icon icon={Users} size={16} tone="accent" />
                <Text className="shrink font-sans text-sm leading-5 text-accent" numberOfLines={1}>{`${d.remoteBy} changed this`}</Text>
              </Pressable>
            ) : null}
            <View className="flex-1" />
            <CardPlay lineId={id} onPress={() => a.audio(id, 'play')} />
            <Pressable accessibilityRole="button" accessibilityLabel="Record this line" onPress={() => a.audio(id, 'record')} hitSlop={2} className="mr-2 h-10 w-10 items-center justify-center active:opacity-60">
              <Icon icon={Mic} size={20} />
            </Pressable>
          </View>
        )}
      </Pressable>
      )}
    </View>
  )

  // Written in place: no swipe (a sideways drag selects words)
  if (d.isTicking || isHeading || editing) return <View className="mx-3 mb-3">{card}</View>

  return (
    <View className="mx-3 mb-3">
      <ReanimatedSwipeable
        ref={swipe}
        friction={1.6}
        // A swipe starts only after a clearly sideways drag of 36 dp (the default is 10), so a slightly
        // slanted scroll is taken by the list, not the card. Opening also needs a longer pull than before.
        dragOffsetFromLeft={36}
        dragOffsetFromRight={-36}
        leftThreshold={120}
        rightThreshold={90}
        overshootLeft={false}
        overshootRight={false}
        containerStyle={{ borderRadius: 24 }}
        renderLeftActions={() => (
          <View className={`w-32 items-center justify-center gap-1.5 rounded-3xl ${d.canValidate || d.isMineValidated ? 'bg-success' : 'bg-muted'}`}>
            <Icon icon={CheckCheck} size={26} tone="success-foreground" />
            <Text className="font-sans text-sm font-medium leading-5 text-success-foreground">{d.isMineValidated ? 'Remove' : 'Validate'}</Text>
          </View>
        )}
        renderRightActions={() => (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              swipe.current?.close()
              a.comments(id)
            }}
            className="ml-2 w-24 items-center justify-center gap-1.5 rounded-3xl bg-accent"
          >
            <Icon icon={MessageSquarePlus} size={24} tone="accent-foreground" />
            <Text className="font-sans text-sm font-medium leading-5 text-accent-foreground">Comment</Text>
          </Pressable>
        )}
        onSwipeableOpen={(direction) => {
          // Swiping right (RIGHT: the row moved right, uncovering the left panel): validate, or remove mine, then close
          if (direction === SwipeDirection.RIGHT) {
            if (d.state === 'empty') a.draft(id)
            else a.toggleValidation(id)
            swipe.current?.close()
          }
        }}
      >
        {card}
      </ReanimatedSwipeable>
    </View>
  )
}

/** The card's play: Pause while this line plays (through Listen's queue, so the slim player shows it). */
function CardPlay({ lineId, onPress }: { lineId: string; onPress: () => void }) {
  const isPlaying = useSyncExternalStore(player.subscribe, () => player.get().key === listenKey(lineId) && player.get().isPlaying)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={isPlaying ? 'Pause' : 'Play this line'} onPress={onPress} hitSlop={2} className={`h-10 w-10 items-center justify-center rounded-full active:opacity-60 ${isPlaying ? 'bg-accent/15' : ''}`}>
      <Icon icon={isPlaying ? Pause : Play} size={20} tone={isPlaying ? 'accent' : 'muted'} />
    </Pressable>
  )
}
