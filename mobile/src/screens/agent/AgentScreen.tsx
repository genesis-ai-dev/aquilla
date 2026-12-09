'use no memo'
// Area 7, the agent: a chat for the project (starters when empty; each step listed while it works; Stop ends it and
// nothing changes), Drafts to check (one card per AI draft, grouped by chapter, "1 of 2", what the phone found, Throw
// away · change · Keep), and Memory (proposals a project lead accepts or turns down; a person's note is marked and
// the agent can't change it). The ⋯ holds chats, the next passage, what it does by itself and where the AI comes from.

import { useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useApp, useProject, useSession, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { atLeast, ROLE_NAME } from '../../data/server'
import { finding, MODE_LINE, MODE_NAME, type AgentMsg, type AgentMode } from '../../data/agent'
import { lineState, shortRef, type Line } from '../../data/types'
import { copyText } from '../../native/phone'
import { Icon } from '../../ui/Icon'
import { BigButton, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { Field, Header, Page } from '../../ui/frame'
import { Group, GroupLabel, Hint, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { openChoice } from '../../ui/choice'
import { ToastView } from '../common'
import { showChapter } from '../getin/open'
import { nameOf } from '../comments/Thread'
import { agentFor, useAgent } from './agentState'

type Tab = 'chat' | 'review' | 'memory'

// Which tab is open survives a trip to the editor and back
let lastTab: Tab = 'chat'

function Info({ text }: { text: string }) {
  const p = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable onPress={() => setOpen(!open)} layout={{ padding: 4 }}>
        <Icon name="info" size={19} color={p.quiet} />
      </Pressable>
      {open ? <T t="rowSub" color={p.slate} layout={{ position: 'absolute', top: 30, left: -140, width: 260 }}>{text}</T> : null}
    </View>
  )
}

export function AgentScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const store = useProject()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const agent = useAgent(store)
  const [tab, setTabState] = useState<Tab>(lastTab)
  const [text, setText] = useState('')
  const setTab = (t: Tab) => {
    lastTab = t
    setTabState(t)
  }
  const offline = store.status.kind === 'offline'
  const hasWaiting = agent.msgs.some((m) => m.waiting)
  // A question asked offline is answered when the connection is back
  useEffect(() => {
    if (!offline && hasWaiting && !agent.working) agent.run(ui.chapterId || undefined)
  }, [offline, hasWaiting, agent, ui.chapterId])

  const drafts = Object.values(store.project.files).flatMap((f) => f.chapterIds.flatMap((c) => store.chapterLines(c).filter((l) => lineState(l) === 'ai')))
  const flagged = drafts.filter((l) => finding(l)).length
  const send = (q?: string) => {
    const body = (q ?? text).trim()
    if (!body) return
    agent.ask(body, ui.chapterId || undefined)
    if (q === undefined) setText('')
    setTab('chat')
  }
  const openChapterId = ui.chapterId && store.project.chapters[ui.chapterId] ? ui.chapterId : Object.values(store.project.files)[0]?.chapterIds[0]
  const firstChapter = openChapterId ? store.chapter(openChapterId) : undefined
  const sampleLine = firstChapter ? store.chapterLines(firstChapter.id).find((l) => l.kind === 'verse' && l.target) : undefined
  const starters = [
    'Draft the untranslated lines',
    firstChapter ? `Check ${firstChapter.title} for consistent wording` : 'Check this chapter for consistent wording',
    sampleLine && firstChapter ? `Show other ways to say ${firstChapter.title}:${sampleLine.verse}` : 'Show other ways to say a line',
    'Summarize this chapter',
    'Summarize this book',
    'What’s left to do in this project?',
  ]

  return (
    <Page>
      <Header title="Agent" sub={store.project.name} onBack={() => nav.goBack()} right={<RoundButton icon="ellipsis" onPress={() => nav.navigate('AgentMenu')} />} />
      <View layout={{ paddingHorizontal: 12, paddingBottom: 4 }}>
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { key: 'chat', label: 'Chat', flex: 0.8 },
            { key: 'review', label: `Drafts to check${drafts.length ? ` (${drafts.length})` : ''}`, flex: 1.5 },
            { key: 'memory', label: 'Memory' },
          ]}
        />
      </View>
      {flagged > 0 ? (
        <Pressable onPress={() => setTab('review')} layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, height: 44 }}>
          <View style={{ background: p.quiet, cornerRadius: 4 }} layout={{ width: 8, height: 8 }} />
          <T t="rowSub" color={p.quiet}>Waiting for you ·</T>
          <T t="rowRightStrong" color={p.amber} layout={{ flex: 1 }}>{`${flagged} flagged`}</T>
          <Icon name="chevron-right" size={18} color={p.quiet} />
        </Pressable>
      ) : null}
      {tab === 'chat' ? (
        <ChatTab starters={starters} onAsk={send} />
      ) : tab === 'review' ? (
        <ReviewTab drafts={drafts} />
      ) : (
        <MemoryTab />
      )}
      {tab === 'chat' ? (
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 8, paddingBottom: insets.bottom + 12 }}>
          <RoundButton icon="paperclip" onPress={() => uiStore.toast('Attaching a file for the agent is done on a computer for now.')} />
          <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ flex: 1, minWidth: 0, height: 50, paddingHorizontal: 14, justifyContent: 'center' }}>
            <Field value={text} onChange={setText} placeholder={agent.working ? 'It answers this next' : offline ? 'Asks when you’re back online' : 'Ask the agent'} layout={{ height: 46 }} />
          </View>
          {agent.working && !text.trim() ? (
            <Pressable onPress={() => agent.stop()} style={{ background: p.ink, cornerRadius: 22 }} layout={{ height: 50, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name="square" size={16} color={p.paper} />
              <T t="buttonSmall" color={p.paper}>Stop</T>
            </Pressable>
          ) : (
            <Pressable onPress={() => send()} style={{ background: p.blue, cornerRadius: 22, opacity: text.trim() ? 1 : 0.6 }} layout={{ width: 50, height: 50, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="send" size={20} color={p.onBlue} />
            </Pressable>
          )}
        </View>
      ) : null}
      <ToastView ui={ui} uiStore={uiStore} />
      {void session}
    </Page>
  )
}

function ChatTab({ starters, onAsk }: { starters: string[]; onAsk: (q: string) => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const agent = useAgent(store)
  const [steps, setSteps] = useState<Record<string, boolean>>({})
  const msgs = agent.msgs
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 24 }}>
        {msgs.length === 0 ? (
          <View layout={{ paddingHorizontal: 8 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 18 }}>
              <Icon name="sparkles" size={28} color={p.violet} />
              <T t="agentTitle" color={p.ink} layout={{ flex: 1 }}>{`Ask about ${store.project.name}`}</T>
            </View>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8, marginBottom: 16 }}>
              <T t="listSub" color={p.quiet}>It suggests; you decide.</T>
              <Info text="The agent reads the project and suggests. Nothing changes until someone taps Apply, it never writes over a person’s words, and anything it does can be undone." />
            </View>
            <View style={{ background: p.paper, cornerRadius: 24, boxShadow: shadows.card }} layout={{ overflow: 'hidden' }}>
              {starters.map((s, i) => (
                <Pressable key={s} onPress={() => onAsk(s)} layout={{ minHeight: 54, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                  {i ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 52, right: 0, height: 1 }} /> : null}
                  <Icon name="sparkles" size={22} color={p.violet} />
                  <T t="row" color={p.ink} layout={{ flex: 1 }}>{s}</T>
                  <Icon name="chevron-right" size={18} color={p.quiet} />
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
        {msgs.map((m) => (
          <View key={m.id} layout={{ marginBottom: 12 }}>
            {m.who === 'me' ? (
              <View layout={{ alignItems: 'flex-end' }}>
                <View style={{ background: p.blue, cornerRadius: 22 }} layout={{ maxWidth: '86%', paddingVertical: 11, paddingHorizontal: 15 }}>
                  <T t="body" color={p.onBlue}>{m.text}</T>
                </View>
                {m.waiting ? (
                  <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center', marginTop: 6 }}>
                    <Icon name="clock" size={15} color={p.amber} />
                    <T t="rowSub" color={p.amber}>{store.status.kind === 'offline' ? 'Waits on this phone; asked when you’re back online' : 'Waits its turn'}</T>
                  </View>
                ) : null}
              </View>
            ) : (
              <AgentReply m={m} isTraceOpen={!!steps[m.id]} onTrace={() => setSteps({ ...steps, [m.id]: !steps[m.id] })} onAsk={onAsk} />
            )}
          </View>
        ))}
        {agent.working ? (
          <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ alignSelf: 'flex-start', maxWidth: '86%', paddingVertical: 12, paddingHorizontal: 15, gap: 6 }}>
            <T t="bodyStrong" color={p.violet}>Working…</T>
            {agent.working.map((s, i) => (
              <View key={s} layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Icon name={i < agent.working!.length - 1 ? 'check' : 'circle-dot'} size={14} color={p.quiet} />
                <T t="rowSub" color={p.quiet}>{s}</T>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  )
}

function AgentReply({ m, isTraceOpen, onTrace, onAsk }: { m: AgentMsg; isTraceOpen: boolean; onTrace: () => void; onAsk: (q: string) => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const agent = agentFor(store)
  const card = m.card
  const open = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    const ch = store.chapter(line.chapterId)
    showChapter(session, ui, store, ch.fileId, ch.id, lineId)
    nav.navigate('Work')
  }
  const say = (r: string | undefined, ok: string) => ui.toast(r ?? ok)
  const ids = card?.kind === 'drafts' ? card.lineIds : card?.kind === 'changes' ? card.changes.map((c) => c.lineId) : []
  const blocked = card?.kind === 'drafts' ? store.draftBlocked : undefined
  const title = !card || card.kind === 'wording' ? '' : card.state === 'applied' ? (card.kind === 'drafts' ? card.title.replace(/^Add/, 'Added') : `Applied: ${card.title}`) : card.state === 'discarded' ? `${card.title}: discarded` : card.title
  return (
    <View>
      <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ alignSelf: 'flex-start', maxWidth: '86%', paddingVertical: 11, paddingHorizontal: 15 }}>
        <T t="body" color={m.stopped ? p.quiet : p.ink}>{m.text}</T>
      </View>
      {m.steps?.length ? (
        <Pressable onPress={onTrace} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 44, marginLeft: 4 }}>
          <Icon name={isTraceOpen ? 'chevron-down' : 'chevron-right'} size={16} color={p.blue} />
          <T t="rowRightStrong" color={p.blue}>{`What it did (${m.steps.length} step${m.steps.length === 1 ? '' : 's'})`}</T>
        </Pressable>
      ) : null}
      {isTraceOpen && m.steps ? (
        <View layout={{ marginLeft: 8, gap: 4, marginBottom: 6 }}>
          {m.steps.map((s) => (
            <View key={s} layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
              <Icon name="check" size={14} color={p.quiet} />
              <T t="rowSub" color={p.quiet} layout={{ flex: 1 }}>{s}</T>
            </View>
          ))}
        </View>
      ) : null}
      {card ? (
        <View style={{ background: p.paper, cornerRadius: 20, boxShadow: shadows.card }} layout={{ marginTop: 8, overflow: 'hidden' }}>
          {card.kind === 'drafts' || card.kind === 'changes' ? (
            <>
              <View layout={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingTop: 12, paddingHorizontal: 14, paddingBottom: 6 }}>
                <Icon name="file-text" size={22} color={p.violet} />
                <View layout={{ flex: 1, minWidth: 0 }}>
                  <T t="listTitle" color={p.ink}>{title}</T>
                  <T t="rowSub" color={p.quiet} layout={{ marginTop: 3 }}>{card.refs}</T>
                  {card.kind === 'changes' && card.notOnPhone > 0 ? <T t="rowSub" color={p.amber} layout={{ marginTop: 6 }}>{`${card.notOnPhone} more change${card.notOnPhone === 1 ? '' : 's'} can only be applied on a computer.`}</T> : null}
                  {card.state === 'open' ? <T t="rowSub" color={p.blue} layout={{ marginTop: 6 }}>{`Suggested ${new Date(card.at).toDateString() === new Date().toDateString() ? 'today' : 'earlier'} · open 7 days`}</T> : null}
                  {card.state === 'open' && blocked ? <T t="rowSub" color={p.amber} layout={{ marginTop: 6 }}>{blocked}</T> : null}
                </View>
              </View>
              {card.state === 'open' ? (
                <View layout={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>
                  <BigButton label="Read them" small isDisabled={!ids.length} onPress={() => ids[0] && open(ids[0])} />
                  <BigButton label="Discard" small onPress={() => agent.discard(m.id)} />
                  <BigButton label="Apply" icon="check" tone="primary" small isDisabled={!!blocked || (card.kind === 'changes' && !card.changes.length)} onPress={() => say(agent.apply(m.id), card.kind === 'changes' && !card.changes.some((c) => c.ai) ? 'Applied. A person still validates each line.' : 'Applied. Each draft needs a person to check it.')} />
                </View>
              ) : card.state === 'applied' ? (
                <View layout={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>
                  <BigButton label="Undo" icon="rotate-ccw" small onPress={() => say(agent.undo(m.id), 'Undone.')} />
                  <BigButton label="See them" small onPress={() => ids[0] && open(ids[0])} />
                </View>
              ) : null}
            </>
          ) : (
            <WordingCard msgId={m.id} />
          )}
        </View>
      ) : null}
      {m.follow?.length ? (
        <View style={{ background: p.paper, cornerRadius: 20, boxShadow: shadows.card }} layout={{ marginTop: 8, overflow: 'hidden' }}>
          {m.follow.map((f, i) => (
            <Pressable key={f} onPress={() => onAsk(f)} layout={{ minHeight: 52, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              {i ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 50, right: 0, height: 1 }} /> : null}
              <Icon name="arrow-right" size={20} color={p.violet} />
              <T t="row" color={p.ink} layout={{ flex: 1 }}>{f}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** Another wording for a person's line: their words as they are, first; the agent's below, each with Use this. */
function WordingCard({ msgId }: { msgId: string }) {
  const p = usePalette()
  const store = useProject()
  const { ui } = useApp()
  const agent = useAgent(store)
  const m = agent.msgs.find((x) => x.id === msgId)
  const card = m?.card
  if (!card || card.kind !== 'wording') return null
  const line = store.line(card.lineId)
  if (!line) return null
  const ch = store.chapter(line.chapterId)
  const author = line.history.find((h) => h.author !== 'ai')?.author
  const who = author ? nameOf(store, author).split(' ')[0] : 'the person'
  const changed = line.target !== card.current && card.state === 'open'
  return (
    <View layout={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 12, gap: 8 }}>
      <T t="listTitle" color={p.ink}>{`${shortRef(ch, line)}: other wordings`}</T>
      <View style={{ background: p.wash, cornerRadius: 14 }} layout={{ padding: 12 }}>
        <T t="small" color={p.quiet}>{`${who}’s words, as they are`}</T>
        <T t="lineTarget" color={p.ink} layout={{ marginTop: 4 }}>{card.current}</T>
      </View>
      {changed ? (
        <View layout={{ gap: 6 }}>
          <T t="rowSub" color={p.amber}>The line changed since this was suggested.</T>
          <BigButton label="Refresh" icon="refresh-cw" small onPress={() => agent.refresh(msgId)} layout={{ flex: 0 }} />
        </View>
      ) : card.state === 'open' ? (
        <>
          <BigButton label={`Keep ${who}’s words`} tone="primary" small onPress={() => agent.discard(msgId)} layout={{ flex: 0 }} />
          {card.options.map((o, i) => (
            <View key={i} style={{ borderColor: p.line, cornerRadius: 14 }} layout={{ borderWidth: 1, padding: 12, gap: 8 }}>
              <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Icon name="sparkles" size={15} color={p.violet} />
                <T t="small" color={p.violet}>The agent’s suggestion</T>
              </View>
              <T t="lineTarget" color={p.ink}>{o}</T>
              <BigButton label="Use the suggestion" small onPress={() => ui.toast(agent.apply(msgId, i) ?? 'Used. It is an AI draft on the line now, for someone to check.')} layout={{ flex: 0 }} />
            </View>
          ))}
        </>
      ) : card.state === 'applied' ? (
        <View layout={{ flexDirection: 'row', gap: 8 }}>
          <T t="rowSub" color={p.quiet} layout={{ flex: 1 }}>The suggestion is on the line now.</T>
          <BigButton label="Undo" icon="rotate-ccw" small onPress={() => ui.toast(agent.undo(msgId) ?? 'Undone.')} layout={{ flex: 0, paddingHorizontal: 16 }} />
        </View>
      ) : (
        <T t="rowSub" color={p.quiet}>{`Kept ${who}’s words.`}</T>
      )}
    </View>
  )
}

function ReviewTab({ drafts }: { drafts: Line[] }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const clean = drafts.filter((l) => !finding(l))
  const byChapter: { chapterId: string; lines: Line[] }[] = []
  for (const l of drafts) {
    const g = byChapter.find((x) => x.chapterId === l.chapterId)
    if (g) g.lines.push(l)
    else byChapter.push({ chapterId: l.chapterId, lines: [l] })
  }
  const keep = (ids: string[]) => {
    const r = store.keepDrafts(ids)
    if (!r.ok) return ui.toast(r.reason)
    ui.toast(`Kept ${r.count === 1 ? 'it' : `${r.count} drafts`}. ${r.count === 1 ? 'It' : 'Each'} still needs validating.`, { label: 'Undo', run: () => store.undo() })
  }
  const edit = (l: Line) => {
    const ch = store.chapter(l.chapterId)
    showChapter(session, ui, store, ch.fileId, ch.id, l.id)
    nav.navigate('Work')
    nav.navigate('Editor', { lineId: l.id })
  }
  let index = 0
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 120 }}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, minHeight: 44 }}>
          <T t="rowSub" color={p.quiet}>Keeping isn’t validating.</T>
          <Info text="Keep takes the AI’s words as a person’s choice. The line then shows “Not validated yet” until someone validates it." />
          <View layout={{ flex: 1 }} />
          <Pressable onPress={() => { void store.syncNow(); ui.toast('Up to date.') }} layout={{ height: 44, justifyContent: 'center' }}>
            <T t="rowRightStrong" color={p.blue}>Refresh</T>
          </Pressable>
        </View>
        {drafts.length === 0 ? <Hint icon="check-check">No AI drafts are waiting. Drafts the agent writes show up here, one card each.</Hint> : null}
        {clean.length > 0 && clean.length < drafts.length ? (
          <Pressable onPress={() => keep(clean.map((l) => l.id))} style={{ background: p.paper, cornerRadius: 20 }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingHorizontal: 16, marginBottom: 8 }}>
            <Icon name="check" size={22} color={p.blue} />
            <View layout={{ flex: 1, minWidth: 0 }}>
              <T t="rowStrong" color={p.blue}>{`Keep the ${clean.length} with no problems found`}</T>
              <T t="rowSub" color={p.quiet}>Each still needs validating</T>
            </View>
          </Pressable>
        ) : null}
        {drafts.length > 1 ? (
          <Pressable onPress={() => keep(drafts.map((l) => l.id))} style={{ background: p.paper, cornerRadius: 20 }} layout={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, paddingHorizontal: 16, marginBottom: 8 }}>
            <Icon name="check" size={22} color={p.blue} />
            <View layout={{ flex: 1, minWidth: 0 }}>
              <T t="rowStrong" color={p.blue}>{`Keep all ${drafts.length} remaining`}</T>
              <T t="rowSub" color={p.quiet}>Only after reading them; each still needs validating</T>
            </View>
          </Pressable>
        ) : null}
        {byChapter.map(({ chapterId, lines }) => (
          <View key={chapterId}>
            <View layout={{ flexDirection: 'row', paddingHorizontal: 8, paddingTop: 16, paddingBottom: 8 }}>
              <T t="section" color={p.quiet} layout={{ flex: 1 }}>{store.chapter(chapterId).title}</T>
              <T t="section" color={p.quiet}>{`${lines.length} draft${lines.length === 1 ? '' : 's'}`}</T>
            </View>
            {lines.map((l) => {
              index += 1
              const f = finding(l)
              const ch = store.chapter(l.chapterId)
              return (
                <View key={l.id} style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ marginBottom: 12, overflow: 'hidden' }}>
                  <View style={{ background: p.wash }} layout={{ paddingTop: 12, paddingBottom: 12, paddingHorizontal: 16 }}>
                    <T t="small" color={p.quiet}>{`${index} of ${drafts.length}`}</T>
                    <View layout={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                      <T t="resultRef" color={p.blue}>{shortRef(ch, l)}</T>
                      <T t="source" color={p.slate} layout={{ flex: 1 }}>{l.source}</T>
                    </View>
                  </View>
                  <View layout={{ paddingTop: 12, paddingHorizontal: 16, paddingBottom: 12, gap: 6 }}>
                    <T t="target" color={p.ink}>{l.target}</T>
                    <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                      <Icon name="sparkles" size={17} color={p.violet} />
                      <T t="state" color={p.violet}>AI draft</T>
                    </View>
                    <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                      <Icon name={f ? 'circle-alert' : 'circle-check'} size={16} color={f ? p.amber : p.quiet} />
                      <T t="rowSub" color={f ? p.amber : p.quiet} layout={{ flex: 1 }}>{f ?? 'No problems found.'}</T>
                    </View>
                    <View layout={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
                      <BigButton label="Throw away" icon="x" small onPress={() => {
                        const r = store.throwAwayDraft(l.id)
                        ui.toast(r.ok ? 'Thrown away.' : r.reason, r.ok ? { label: 'Undo', run: () => store.undo() } : undefined)
                      }} />
                      <Pressable onPress={() => edit(l)} style={{ background: p.chip, cornerRadius: 18 }} layout={{ width: 54, height: 50, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="pencil" size={20} color={p.ink} />
                      </Pressable>
                      <BigButton label="Keep" icon="check" tone="primary" small onPress={() => keep([l.id])} />
                    </View>
                  </View>
                </View>
              )
            })}
          </View>
        ))}
      </ScrollViewContent>
    </ScrollView>
  )
}

function MemoryTab() {
  const p = usePalette()
  const store = useProject()
  const { ui } = useApp()
  const agent = useAgent(store)
  const [note, setNote] = useState('')
  const lead = atLeast(store.me.role, 'project_lead')
  const proposed = agent.state.memory.filter((m) => !m.accepted)
  const kept = agent.state.memory.filter((m) => m.accepted)
  const why = 'Project leads decide what the agent remembers.'
  // Real servers: the project's agent memory, read when the tab opens (the last copy shows offline)
  useEffect(() => {
    void agent.loadMemory()
  }, [agent])
  const tell = (p: Promise<string | undefined>, ok?: string) => void p.then((err) => (err ? ui.toast(err) : ok ? ui.toast(ok) : undefined))
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: 120 }}>
        <Hint icon="brain">What the agent has learned about this project. It reads these before every answer.</Hint>
        {agent.memoryError ? <Hint icon="cloud-off">{agent.memoryError}</Hint> : null}
        {proposed.length ? <GroupLabel>Proposed by the agent</GroupLabel> : null}
        {proposed.map((m) => (
          <View key={m.id} style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 8, padding: 14, gap: 8 }}>
            <T t="body" color={p.ink}>{m.text}</T>
            {lead ? (
              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <BigButton label="Turn down" small onPress={() => {
                  const before = agent.state.memory.map((x) => ({ ...x }))
                  void agent.remember(m.id, false).then((err) => {
                    if (err) return ui.toast(err)
                    ui.toast('Proposal turned down.', agent.canUndoMemory ? { label: 'Undo', run: () => agent.restoreMemory(before) } : undefined)
                  })
                }} />
                <BigButton label="Remember it" tone="primary" small onPress={() => tell(agent.remember(m.id, true), 'Remembered. The agent reads it before every answer.')} />
              </View>
            ) : (
              <T t="rowSub" color={p.quiet}>{why}</T>
            )}
          </View>
        ))}
        <GroupLabel>Remembered</GroupLabel>
        <Group>
          {kept.length === 0 ? <Row label="Nothing yet" sub="Notes people add, and proposals a lead accepts, show here." /> : null}
          {kept.map((m) => (
            <Row key={m.id} icon={m.by === 'agent' ? 'sparkles' : 'user'} label={m.text} sub={m.by === 'agent' ? 'Learned by the agent; accepted by a lead' : `A person’s note (${nameOf(store, m.by)}): the agent can’t change it`} />
          ))}
        </Group>
        {lead ? (
          <View layout={{ flexDirection: 'row', gap: 8, marginHorizontal: 14, marginTop: 10, alignItems: 'center' }}>
            <View style={{ background: p.paper, borderColor: p.line, cornerRadius: 16 }} layout={{ flex: 1, minWidth: 0, minHeight: 50, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' }}>
              <Field value={note} onChange={setNote} placeholder="Add a note for the agent" layout={{ minHeight: 46 }} />
            </View>
            <BigButton label="Add" tone="primary" small isDisabled={!note.trim()} onPress={() => { tell(agent.addNote(note.trim(), store.me.id)); setNote('') }} layout={{ flex: 0, paddingHorizontal: 18 }} />
          </View>
        ) : (
          <Hint>{why}</Hint>
        )}
      </ScrollViewContent>
    </ScrollView>
  )
}

/** The agent's ⋯: chats, the next passage, what it does by itself, Draft as you read, where the AI comes from. */
export function AgentMenuSheet() {
  const store = useProject()
  const { ui } = useApp()
  const nav = useNav()
  const agent = useAgent(store)
  const lead = atLeast(store.me.role, 'project_lead')
  const maintainer = atLeast(store.me.role, 'maintainer')
  const askedThisWeek = agent.state.chats.flatMap((c) => c.msgs).filter((m) => m.who === 'me' && m.at > Date.now() - 7 * 86_400_000).length
  return (
    <SheetScreen title="Agent" sub={store.project.name} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="plus" label="New chat" onPress={() => { agent.newChat(); nav.goBack() }} />
        {store.can('editTranslation') ? (
          <Row icon="arrow-right" label="Start the next passage" sub="Drafts the next chapter that has empty lines, as a card to Apply" onPress={() => { nav.goBack(); agent.ask('Start the next passage', ui.get().chapterId || undefined) }} />
        ) : (
          <Row icon="arrow-right" label="Start the next passage" disabledWhy={`Contributors and above. You are ${ROLE_NAME[store.me.role].toLowerCase()}.`} />
        )}
        <Row icon="history" label="Past chats" sub={agent.state.chats.length > 1 ? `${agent.state.chats.length} chats on this phone` : 'Only this one so far'} rightIcon="chevron-right" onPress={() => openChoice(nav, { title: 'Past chats', value: agent.state.current, options: agent.state.chats.map((c) => ({ key: c.id, label: c.title, sub: `${c.msgs.length} message${c.msgs.length === 1 ? '' : 's'} · ${new Date(c.at).toDateString().slice(4, 10)}` })) }, (id) => agent.openChat(id))} />
        <Row icon="copy" label="Copy this chat" onPress={() => {
          copyText(agent.msgs.map((m) => `${m.who === 'me' ? 'Me' : 'Agent'}: ${m.text}`).join('\n\n'))
          nav.goBack()
          ui.toast('Chat copied.')
        }} />
      </Group>
      <GroupLabel>What it does by itself</GroupLabel>
      <Group>
        {lead ? (
          <Row icon="sliders-horizontal" label="What it does by itself" sub={MODE_NAME[agent.state.mode]} rightIcon="chevron-right" onPress={() => openChoice(nav, {
            title: 'What it does by itself',
            value: agent.state.mode,
            options: [
              ...(Object.keys(MODE_NAME) as AgentMode[]).map((k) => ({ key: k, label: MODE_NAME[k], sub: MODE_LINE[k] })),
              { key: 'autopilot', label: 'Autopilot', sub: 'Drafts and checks on its own', disabledWhy: 'Autopilot is set on a computer, where its runs can be watched.' },
            ],
            hint: 'On this phone only for now: the desktop’s agent settings are kept on the server and changed on a computer.',
          }, (k) => agent.setMode(k as AgentMode))} />
        ) : (
          <Row icon="sliders-horizontal" label="What it does by itself" sub={MODE_NAME[agent.state.mode]} disabledWhy="Project leads choose this." />
        )}
        <SwitchRow icon="book-open" label="Draft as you read" sub="Empty lines get a draft as you scroll" value={store.settings.draftAsYouRead} onChange={(v) => store.updateSettings({ draftAsYouRead: v })} info="Pauses offline and on servers where drafting from the phone isn’t available yet." />
      </Group>
      <GroupLabel>Where the AI comes from</GroupLabel>
      <Group>
        <Row icon="sparkles" label="Aquilla AI" sub="The team’s AI provider" disabledWhy={maintainer ? 'Changing the provider, keys and endpoints is done on a computer.' : 'The team’s AI provider is chosen by a Maintainer.'} />
        <Row icon="gauge" label="Asked this week, on this phone" right={String(askedThisWeek)} />
        <Row icon="smartphone" label="AI on this phone, offline" disabledWhy="Not on phones: the models are 1 to 4 GB. Offline, questions wait on the phone and are answered when the connection is back." />
      </Group>
    </SheetScreen>
  )
}
