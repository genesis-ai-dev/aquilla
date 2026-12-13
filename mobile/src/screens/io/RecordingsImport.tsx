'use no memo'
// Area 9, recordings into a file (m-io-rec-match, m-io-rec-done): What → Pick → Check → Done, in plum. The phone's
// own picker copies the chosen audio files into the takes folder; each finds its line by its name (data/importAudio.ts)
// and says how, with Change before anything is added; two on one line ask which one plays. Each becomes a new take on
// its line through the audio store, unapproved ("To approve"), and is sent like a recorded take (the outbox uploads
// it when online). One Undo takes them all back.

import { useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useAudio, useProject, useSession, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { clashes, howWords, matchRecordings, type RecLine, type RecMatch } from '../../data/importAudio'
import { sizeWords, type AudioUndo } from '../../data/audio'
import { audio as nativeAudio, filePeaks, player, usePlayback } from '../../native/audio'
import { Icon } from '../../ui/Icon'
import { BigButton, Pressable, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { Header, Page, Panel, Radio } from '../../ui/frame'
import { Hint, Row } from '../../ui/sheet'
import { openChoice } from '../../ui/choice'
import { openPlace } from '../getin/open'
import { ToastView } from '../common'
import { AudioButton, PlayCircle, Wave } from '../audio/parts'
import { StepBar } from './ImportScreen'

const STEPS = ['What', 'Pick', 'Check', 'Done'] as const

type Picked = { name: string; path: string; durationSec: number; sizeBytes: number; peaks: number[] }

export function RecordingsImport({ projectId, fileId: startFile, onBack }: { projectId: string; fileId?: string; onBack: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const store = useProject()
  const audio = useAudio()
  const playback = usePlayback()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const files = Object.values(store.project.files)
  const [into, setInto] = useState<string | undefined>(startFile ?? (files.length === 1 ? files[0]!.id : undefined))
  const [step, setStep] = useState(1)
  const [picked, setPicked] = useState<Picked[]>([])
  const [matches, setMatches] = useState<RecMatch[]>([])
  const [plays, setPlays] = useState<Record<string, number>>({})
  const [reading, setReading] = useState(false)
  const [done, setDone] = useState<{ added: { lineId: string; takeId: string; index: number }[]; left: string[]; undo: AudioUndo[] } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? store.project.name
  const target = into ? store.project.files[into] : undefined

  const lines: RecLine[] = target
    ? target.chapterIds.flatMap((c) => {
        const ch = store.chapter(c)
        return store.chapterLines(c).filter((l) => l.kind === 'verse').map((l) => ({ id: l.id, chapter: ch.number, verse: Number(l.verse) || 0, label: `${target.book} ${ch.number}:${l.verse}` }))
      })
    : []
  const labelOf = (lineId?: string) => lines.find((l) => l.id === lineId)?.label ?? ''

  const pick = async () => {
    const a = nativeAudio()
    if (!a) return uiStore.toast('This phone can’t open audio files in the app yet.')
    let got: { name: string; path: string }[]
    try {
      got = await a.pickAudioFiles()
    } catch {
      return uiStore.toast('Those files couldn’t be opened.')
    }
    if (!got.length) return
    setReading(true)
    const out: Picked[] = []
    const unreadable: string[] = []
    for (const f of got) {
      try {
        const durationSec = await a.duration(f.path)
        out.push({ name: f.name, path: f.path, durationSec, sizeBytes: a.fileSize(f.path), peaks: (await filePeaks(f.path, 96)) ?? [] })
      } catch {
        unreadable.push(f.name)
        a.deleteFile(f.path)
      }
    }
    setReading(false)
    if (unreadable.length) uiStore.toast(`${unreadable.length === 1 ? unreadable[0] : `${unreadable.length} files`} couldn’t be read as audio.`)
    if (!out.length) return
    const m = matchRecordings(out.map((f) => f.name), lines)
    setPicked(out)
    setMatches(m)
    setPlays(Object.fromEntries(clashes(m).map((c) => [c.lineId, c.plays])))
    setStep(2)
  }

  const change = (i: number) =>
    openChoice(
      nav,
      { title: 'Which line?', sub: picked[i]!.name, value: matches[i]!.lineId ?? 'none', options: [{ key: 'none', label: 'Leave it out', icon: 'ban' }, ...lines.map((l) => ({ key: l.id, label: l.label, icon: 'audio-lines' as const }))] },
      (k) => {
        const next = matches.map((m, j) => (j === i ? { ...m, lineId: k === 'none' ? undefined : k, how: (k === 'none' ? 'none' : 'chosen') as RecMatch['how'] } : m))
        setMatches(next)
        setPlays((now) => ({ ...Object.fromEntries(clashes(next).map((c) => [c.lineId, c.plays])), ...Object.fromEntries(Object.entries(now).filter(([l]) => clashes(next).some((c) => c.lineId === l && c.items.includes(now[l]!)))) }))
      },
    )

  const toggle = (key: string, f: Picked) => {
    if (playback.key === key && playback.isPlaying) player.pause()
    else void player.play({ key, source: f.path, from: 0, to: 0, label: f.name })
  }

  const placed = matches.map((m, i) => ({ m, i })).filter((x) => x.m.lineId)
  const clashList = clashes(matches)
  const totalBytes = picked.reduce((n, f) => n + f.sizeBytes, 0)

  const add = () => {
    const undo: AudioUndo[] = []
    const added: { lineId: string; takeId: string; index: number }[] = []
    // A line's other takes first, the one that plays last (keeping a take makes it play)
    const order = [...placed].sort((a, b) => Number(plays[a.m.lineId!] === a.i) - Number(plays[b.m.lineId!] === b.i))
    for (const { m, i } of order) {
      const f = picked[i]!
      const r = audio.keep(m.lineId!, { file: f.path, format: /\.wav$/i.test(f.path) ? 'wav' : 'm4a', durationSec: f.durationSec, sizeBytes: f.sizeBytes, peaks: f.peaks }, { unapproved: true, text: store.line(m.lineId!)?.target })
      undo.push(r.undo)
      added.push({ lineId: m.lineId!, takeId: r.take.id, index: i })
    }
    setDone({ added: added.sort((a, b) => a.index - b.index), left: matches.filter((m) => !m.lineId).map((m) => m.name), undo })
    setStep(3)
  }

  const back = () => (step === 1 || step === 3 ? onBack() : setStep(step - 1))
  const sub = target ? `${target.book} · ${name}` : name

  return (
    <Page>
      <Header title="Add recordings" sub={sub} onBack={step === 3 ? undefined : back} right={step === 3 ? <Pressable onPress={() => nav.goBack()} layout={{ paddingHorizontal: 12, paddingVertical: 10 }}><T t="rowRightStrong" color={p.blue}>Close</T></Pressable> : undefined} />
      <StepBar steps={STEPS} at={step} color={p.plum} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 24 }}>
          {step === 1 ? (
            <>
              {files.length > 1 ? (
                <>
                  <T t="agentTitle" color={p.ink} layout={{ marginHorizontal: 10, marginTop: 6, marginBottom: 12 }}>Into which file?</T>
                  <Panel inset={56}>
                    {files.map((f) => (
                      <Row key={f.id} icon="file-text" label={f.book} sub={`${f.chapterIds.length} chapter${f.chapterIds.length === 1 ? '' : 's'}`} trailing={<Radio on={into === f.id} />} onPress={() => setInto(f.id)} />
                    ))}
                  </Panel>
                </>
              ) : null}
              <T t="agentTitle" color={p.ink} layout={{ marginHorizontal: 10, marginTop: 16, marginBottom: 12 }}>Which recordings?</T>
              <Panel inset={56}>
                <Row icon="folder-open" tint={p.plum} label={reading ? 'Reading the files…' : 'Choose audio files on this phone'} sub="MP3, M4A, WAV and the rest; pick several at once" rightIcon="chevron-right" disabledWhy={!target ? 'Choose the file they go into first.' : reading ? 'Reading the files you picked.' : undefined} onPress={() => void pick()} />
              </Panel>
              <Hint>Each finds its line by its name: chapter and verse (“Ruth 1-9”), or a number. You can change any before they are added.</Hint>
            </>
          ) : null}

          {step === 2 && target ? (
            <>
              <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ padding: 16 }}>
                <T t="row" color={p.ink}>{`${picked.length} recording${picked.length === 1 ? '' : 's'} · ${sizeWords(totalBytes)} · into ${target.book}`}</T>
              </View>
              {clashList.map((c) => (
                <View key={c.lineId} style={{ background: p.paper, cornerRadius: 22 }} layout={{ padding: 16, marginTop: 10, gap: 10 }}>
                  <T t="bodyStrong" color={p.ink}>{`${labelOf(c.lineId)} has ${c.items.length} recordings. Which one plays?`}</T>
                  <Segmented options={c.items.map((i) => ({ key: String(i), label: picked[i]!.name.replace(/\.[a-z0-9]{2,5}$/i, '') }))} value={String(plays[c.lineId] ?? c.plays)} onChange={(k) => setPlays((now) => ({ ...now, [c.lineId]: Number(k) }))} />
                  <T t="rowSub" color={p.quiet}>Both are added; the other stays as a take.</T>
                </View>
              ))}
              <View layout={{ flexDirection: 'row', alignItems: 'center', marginTop: 16, marginBottom: 8, marginHorizontal: 10 }}>
                <T t="section" color={p.quiet} layout={{ flex: 1 }}>Where each one goes</T>
                <Pressable onPress={() => void pick()} layout={{ paddingVertical: 6, paddingLeft: 10 }}>
                  <T t="rowRightStrong" color={p.blue}>Pick again</T>
                </Pressable>
              </View>
              <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ overflow: 'hidden' }}>
                {matches.map((m, i) => {
                  const f = picked[i]!
                  const key = `import|${f.path}`
                  const clash = m.lineId ? clashList.find((c) => c.lineId === m.lineId) : undefined
                  const note = !m.lineId ? howWords(m) : clash ? ((plays[m.lineId] ?? clash.plays) === i ? 'Plays for this line' : 'Added as another take') : howWords(m)
                  return (
                    <View key={f.path} layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingLeft: 14, paddingRight: 8 }}>
                      {i ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 80, right: 0, height: 1 }} /> : null}
                      <PlayCircle soft size={46} isPlaying={playback.key === key && playback.isPlaying} onPress={() => toggle(key, f)} />
                      <View layout={{ flex: 1, minWidth: 0 }}>
                        <T t="listTitle" color={p.ink} numberOfLines={1}>{f.name}</T>
                        <T t="rowStrong" color={m.lineId ? p.plum : p.amber}>{m.lineId ? `→ ${labelOf(m.lineId)}` : 'No line'}</T>
                        <T t="rowSub" color={p.quiet}>{note}</T>
                      </View>
                      <Pressable onPress={() => change(i)} layout={{ paddingHorizontal: 10, paddingVertical: 10 }}>
                        <T t="rowRightStrong" color={p.blue}>Change</T>
                      </Pressable>
                    </View>
                  )
                })}
              </View>
            </>
          ) : null}

          {step === 3 && done ? (
            <>
              <View layout={{ alignItems: 'center', paddingTop: 20, gap: 8, paddingHorizontal: 16 }}>
                <View style={{ background: p.plumSoft, cornerRadius: 34 }} layout={{ width: 68, height: 68, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="check" size={30} color={p.plum} />
                </View>
                <T t="agentTitle" color={p.ink} align="center">{`${done.added.length} recording${done.added.length === 1 ? '' : 's'} added`}</T>
                <T t="body" color={p.quiet} align="center">Each one is a new take that plays for its line and needs approving. They send when online.</T>
              </View>
              <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ overflow: 'hidden', marginTop: 16 }}>
                {done.added.map((a, i) => {
                  const take = audio.take(a.takeId)
                  const key = `import-done|${a.takeId}`
                  const playsHere = audio.playing(a.lineId)?.id === a.takeId
                  const several = done.added.filter((x) => x.lineId === a.lineId).length > 1
                  return (
                    <View key={a.takeId} layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14 }}>
                      {i ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 14, right: 14, height: 1 }} /> : null}
                      <PlayCircle soft size={46} isPlaying={playback.key === key && playback.isPlaying} onPress={() => (playback.key === key && playback.isPlaying ? player.pause() : take && void player.play({ key, source: audio.source(take) ?? '', from: take.trim[0], to: take.trim[1], label: take.name }))} />
                      <View layout={{ width: 120 }}>
                        <T t="lineTarget" color={p.ink} numberOfLines={1}>{labelOf(a.lineId)}</T>
                        <T t="rowStrong" color={p.plum} numberOfLines={1}>{several ? `${take?.name ?? 'Take'}${playsHere ? ', plays' : ''}` : 'To approve'}</T>
                      </View>
                      <Wave levels={take ? audio.waveform(take) : []} height={36} layout={{ flex: 1 }} />
                    </View>
                  )
                })}
              </View>
              {done.left.length ? (
                <>
                  <T t="section" color={p.quiet} layout={{ marginTop: 16, marginBottom: 8, marginHorizontal: 10 }}>Left out</T>
                  <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ padding: 16, gap: 8 }}>
                    {done.left.map((n) => (
                      <View key={n} layout={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                        <Icon name="circle-alert" size={20} color={p.blue} />
                        <T t="row" color={p.ink} layout={{ flex: 1 }}>{`${n}: no line chosen, left out`}</T>
                      </View>
                    ))}
                  </View>
                </>
              ) : null}
            </>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
      {step === 2 ? (
        <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row' }}>
          <AudioButton label={placed.length ? `Add ${placed.length} recording${placed.length === 1 ? '' : 's'}` : 'Choose a line for each'} tone="plum" isDisabled={!placed.length} onPress={add} />
        </View>
      ) : null}
      {step === 3 && done ? (
        <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row', gap: 10 }}>
          <BigButton
            label="Undo"
            icon="undo-2"
            onPress={() => {
              for (const u of [...done.undo].reverse()) u.run()
              uiStore.toast('Taken back.')
              onBack()
            }}
            layout={{ flex: 0.8 }}
          />
          <AudioButton
            label="Open it"
            tone="plum"
            onPress={() => {
              nav.goBack()
              const first = done.added[0]
              const line = first ? store.line(first.lineId) : undefined
              if (target) void openPlace(nav, session, uiStore, { projectId, fileId: target.id, chapterId: line?.chapterId ?? target.chapterIds[0] })
            }}
            layout={{ flex: 1.2 }}
          />
        </View>
      ) : null}
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}
