// One line = one card: the source on the pale blue wash above, the translation on white below, each half with its
// own ⋯ (mock-up .card). Gestures, each with a visible fallback:
//   tap → the full-screen editor (⋯ → Edit translation)
//   long-press a half → that half's ⋯ sheet (the ⋯ buttons)
//   swipe right → validate / remove my validation (the state words in the footer)
//   swipe left → Comment (Dec 12: only Comment; each half already has its own ⋯)

import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import { AnimationCurve, View, type ViewRef } from 'nitro-ui-renderer'
import { metrics, usePalette, useShadows } from '../../design/aquilla'
import type { Line, LineState } from '../../data/types'
import { Icon, type IconName } from '../../ui/Icon'
import { NumberedText } from '../../ui/inlineNumber'
import { Pressable, Tick } from '../../ui/parts'
import { T } from '../../ui/T'
import { useLongPress, usePan, useTap } from '../../ui/gestures'
import { player } from '../../native/audio'
import { listenKey } from '../../data/listen'

export type CardData = {
  line: Line
  state: LineState
  /** "4" for verses; "Heading" for a heading. */
  number: string
  isTicking: boolean
  isTicked: boolean
  focus?: 'source' | 'target'
  isSwipedOpen: boolean
  scale: number
  showNumbers: boolean
  showLabels: boolean
  showBackTranslation: boolean
  highlightComments: boolean
  remoteBy?: string
  /** Someone else has this line open in their editor right now (Live). */
  editingBy?: string
  canValidate: boolean
  /** I validated it, so a swipe right removes my validation. */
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
  swipeOpen(lineId: string | undefined): void
  audio(lineId: string, what: 'play' | 'record'): void
}

export const CardActionsContext = createContext<CardActions | undefined>(undefined)

function useActions() {
  const a = useContext(CardActionsContext)
  if (!a) throw new Error('LineCard needs CardActionsContext')
  return a
}

const SWIPE_VALIDATE = 110
/** Comment's width (84) and its gap. */
const SWIPE_OPEN = 92

const STATE_WORDS: Record<LineState, { icon: IconName; words: string }> = {
  validated: { icon: 'check-check', words: 'Validated' },
  translated: { icon: 'circle', words: 'Not validated yet' },
  ai: { icon: 'sparkles', words: 'AI draft' },
  empty: { icon: 'sparkles', words: 'Draft with AI' },
}

export function LineCard({ d }: { d: CardData }) {
  const p = usePalette()
  const shadows = useShadows()
  const a = useActions()
  const card = useRef<ViewRef>(null)
  const line = d.line
  const id = line.id
  const isHeading = line.kind === 'heading'

  // Swiping: the card slides over a green "Validate" panel (right) or Comment and More (left)
  const pan = usePan('x', {
    onMove(dx) {
      if (d.isTicking) return
      const base = d.isSwipedOpen ? -SWIPE_OPEN : 0
      const x = Math.max(-SWIPE_OPEN - 30, Math.min(160, base + dx))
      card.current?.setTranslation(x, 0, 0)
    },
    onEnd(dx, _dy, vx, _vy, _view, cancelled) {
      const v = card.current
      if (!v || d.isTicking) return
      const base = d.isSwipedOpen ? -SWIPE_OPEN : 0
      const x = base + dx
      let to = 0
      if (!cancelled && x > SWIPE_VALIDATE && !isHeading) a.toggleValidation(id)
      else if (!cancelled && (x < -SWIPE_OPEN / 2 || vx < -700) && !isHeading) to = -SWIPE_OPEN
      v.animate(0.22, AnimationCurve.EaseOut, () => v.setTranslation(to, 0, 0)).startAnimation()
      a.swipeOpen(to === 0 ? undefined : id)
    },
  })

  // Close when another card opens, or the app closes this one
  useEffect(() => {
    const v = card.current
    if (!v) return
    const to = d.isSwipedOpen ? -SWIPE_OPEN : 0
    if (v.translation.x !== to) v.animate(0.2, AnimationCurve.EaseOut, () => v.setTranslation(to, 0, 0)).startAnimation()
  }, [d.isSwipedOpen])

  const onTap = () => {
    if (d.isSwipedOpen) return a.swipeOpen(undefined)
    if (d.isTicking) return a.tick(id)
    a.open(id)
  }
  const tapSource = useTap(onTap)
  const tapTarget = useTap(onTap)
  const holdSource = useLongPress(() => a.menu(id, 'source'))
  const holdTarget = useLongPress(() => a.menu(id, 'target'))

  const ring = d.isTicked || d.focus !== undefined
  const sourceFill = d.isTicked || d.focus === 'source' ? p.tint : p.wash
  const st = STATE_WORDS[d.state]
  const stateColor = d.state === 'validated' ? p.leaf : d.state === 'translated' ? p.amber : p.violet

  return (
    <View gestureRecognizers={[pan]} layout={{ marginBottom: metrics.cardGap }}>
      {/* What a swipe uncovers */}
      <View style={{ background: p.leaf, cornerRadius: metrics.cardRadius }} layout={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 132, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
        <Icon name="check-check" size={28} color="#FFFFFF" />
        <T t="state" color="#FFFFFF">{d.isMineValidated ? 'Remove' : 'Validate'}</T>
      </View>
      <View layout={{ position: 'absolute', right: 0, top: 0, bottom: 0, flexDirection: 'row', gap: 8 }}>
        <Pressable onPress={() => a.comments(id)} style={{ background: p.blue, cornerRadius: metrics.cardRadius }} layout={{ width: 84, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <Icon name="message-square-plus" size={24} color={p.onBlue} />
          <T t="state" color={p.onBlue}>Comment</T>
        </Pressable>
      </View>

      {/* The card */}
      <View
        ref={card}
        style={{ background: p.paper, cornerRadius: metrics.cardRadius, boxShadow: shadows.card }}
        layout={{ overflow: 'hidden' }}
      >
        {/* Source half */}
        <View gestureRecognizers={[tapSource, holdSource]} style={{ background: sourceFill }} layout={{ paddingTop: 14, paddingBottom: 14, paddingLeft: 18, paddingRight: 6 }}>
          {isHeading ? (
            <View layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              {d.isTicking ? <Tick on={d.isTicked} /> : null}
              <T t="label" color={p.quiet} layout={{ marginTop: 3 }}>Heading</T>
              <T t="headingSource" color={p.slate} scale={d.scale} layout={{ flex: 1 }}>{line.source}</T>
              <MoreButton onPress={() => a.menu(id, 'source')} />
            </View>
          ) : d.isTicking ? (
            <>
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 40, marginTop: -8, marginBottom: 2 }}>
                <Tick on={d.isTicked} />
                <T t="verseNumber" color={p.blue}>{d.number}</T>
                <View layout={{ flex: 1 }} />
                <MoreButton onPress={() => a.menu(id, 'source')} />
              </View>
              <T t="source" color={p.slate} scale={d.scale} layout={{ paddingRight: 12 }}>{line.source || 'No source text yet.'}</T>
            </>
          ) : (
            <>
              {d.showNumbers ? (
                <NumberedText number={d.number} text={line.source || 'No source text yet.'} t="source" numberT="verseNumber" color={p.slate} numberColor={p.blue} scale={d.scale} paddingRight={40} />
              ) : (
                <T t="source" color={p.slate} scale={d.scale} layout={{ paddingRight: 40 }}>{line.source}</T>
              )}
              <View layout={{ position: 'absolute', top: 6, right: 6 }}>
                <MoreButton onPress={() => a.menu(id, 'source')} />
              </View>
            </>
          )}
        </View>

        {/* Translation half */}
        <View
          gestureRecognizers={[tapTarget, holdTarget]}
          style={{ background: d.focus === 'target' ? p.tint : undefined }}
          layout={{ paddingTop: 14, paddingLeft: 18, paddingRight: 6, paddingBottom: isHeading ? 16 : 4 }}
        >
          {d.showLabels && line.label ? <T t="label" color={p.quiet} layout={{ marginBottom: 4 }}>{line.label}</T> : null}
          {isHeading ? (
            <View layout={{ flexDirection: 'row', alignItems: 'flex-start' }}>
              <T t="headingTarget" color={line.target ? p.ink : p.quiet} scale={d.scale} layout={{ flex: 1, paddingRight: 12 }}>{line.target || 'Tap to write the heading'}</T>
              <MoreButton onPress={() => a.menu(id, 'target')} />
            </View>
          ) : d.state === 'empty' ? (
            // .tt.empty — the mock-up's box is dashed; NitroUI borders are solid
            <View style={{ borderColor: p.track, cornerRadius: 16 }} layout={{ borderWidth: 1.5, padding: 16, marginRight: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Icon name="pencil" size={18} color={p.quiet} />
              <T t="body" color={p.quiet}>Tap to write the translation</T>
            </View>
          ) : (
            <T t="target" color={p.ink} scale={d.scale} layout={{ paddingRight: 12 }}>{line.target}</T>
          )}
          {d.showBackTranslation && !isHeading ? (
            <T t="backTranslation" color={p.quiet} layout={{ marginTop: 6, paddingRight: 12 }}>{line.backTranslation ?? 'No back-translation yet.'}</T>
          ) : null}

          {isHeading ? null : (
            // .ft — the state in coloured words (q184), comment count, someone else's change, then play, record, ⋯
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 46 }}>
              <Pressable onPress={() => (d.state === 'empty' ? a.draft(id) : a.toggleValidation(id))} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 44 }}>
                <Icon name={st.icon} size={d.state === 'translated' ? 16 : 18} color={stateColor} />
                <T t="state" color={stateColor}>{st.words}</T>
              </Pressable>
              {line.comments.length > 0 ? (
                <Pressable onPress={() => a.comments(id)} style={{ background: d.highlightComments && !line.commentsResolved ? p.tint : undefined, cornerRadius: 10 }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: 2 }}>
                  <Icon name="message-square" size={18} color={p.blue} />
                  <T t="state" color={p.blue}>{String(line.comments.length)}</T>
                </Pressable>
              ) : null}
              {d.editingBy ? (
                <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 44, flexShrink: 1 }}>
                  <Icon name="pencil" size={17} color={p.amber} />
                  <T t="state" color={p.amber} numberOfLines={1}>{`${d.editingBy} is editing`}</T>
                </View>
              ) : d.remoteBy ? (
                <Pressable onPress={() => a.history(id)} layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 44, flexShrink: 1 }}>
                  <Icon name="users" size={17} color={p.blue} />
                  <T t="state" color={p.blue} numberOfLines={1}>{`${d.remoteBy} changed this`}</T>
                </Pressable>
              ) : null}
              <View layout={{ flex: 1 }} />
              <CardPlay lineId={id} onPress={() => a.audio(id, 'play')} />
              <FooterIcon icon="mic" onPress={() => a.audio(id, 'record')} />
              <MoreButton onPress={() => a.menu(id, 'target')} />
            </View>
          )}
        </View>
        {/* The selected ring (Dec 12, note #4): drawn last, on top of both halves and following the card's rounded
            corners. As the card's own border it sat under the filled halves, whose square corners cut it off. */}
        {ring ? <View style={{ borderColor: p.blue, cornerRadius: metrics.cardRadius }} layout={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, borderWidth: 2.5 }} /> : null}
      </View>
    </View>
  )
}

/** .mo — a half's ⋯, 44 × 40. */
function MoreButton({ onPress }: { onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} pressedScale={0.9} layout={{ width: 44, height: 40, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
      <Icon name="ellipsis" size={22} color={p.quiet} />
    </Pressable>
  )
}

/** The card's play: plum with Pause while this line plays (through Listen's queue, so the slim player shows it). */
function CardPlay({ lineId, onPress }: { lineId: string; onPress: () => void }) {
  const p = usePalette()
  const isPlaying = useSyncExternalStore(player.subscribe, () => player.get().key === listenKey(lineId) && player.get().isPlaying)
  return (
    <Pressable onPress={onPress} pressedScale={0.9} style={{ background: isPlaying ? p.plumSoft : undefined, cornerRadius: 20, opacity: isPlaying ? 1 : 0.75 }} layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={isPlaying ? 'pause' : 'play'} size={20} color={isPlaying ? p.plum : p.quiet} />
    </Pressable>
  )
}

function FooterIcon({ icon, onPress }: { icon: IconName; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} pressedScale={0.9} style={{ opacity: 0.75 }} layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={icon} size={20} color={p.quiet} />
    </Pressable>
  )
}
