'use no memo'
// The React Compiler would cache what this reads from the session store, whose objects never change identity; it
// re-renders on every store change instead (useSession subscribes).

// Another project's source, shared into this one (Dec 16), the website's "From another project" on a phone
// (src/components/ProjectSettings/LinkSourceFlow.tsx): Project → Check → Done. The person picks a project they can
// open; the check says how many files arrive and which share a name with one already here (both are kept; nothing is
// replaced), then the link is made, live: the files keep up with the other project's source. Needs Project lead here,
// as on the website; anyone else sees why.
//
// Left on a computer: following only some of the other project's files, putting its source into a file already here,
// and taking its translations (not its source) as this project's source.

import { LegendList } from '@legendapp/list/react-native'
import { Button, Card, Spinner } from 'heroui-native'
import { ChevronRight, CloudOff, FolderKanban, Link2, TriangleAlert } from 'lucide-react-native'
import { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { sourceLink } from '../../data/projectSetup'
import { aRole, atLeast, type FileSummary, type ProjectSummary } from '../../data/server'
import { useSession } from '../../state/app'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { SearchBox } from '../settings/parts'
import { useLoad } from '../settings/useLoad'
import { notify } from '../toast'
import { plural } from './logic'
import { DoneMessage, Footer, ImportHeader, StepBar, StepTitle, useHardwareBack } from './StepBar'

const STEPS = ['Project', 'Check', 'Done'] as const

export const LINK_NEEDS_LEAD = 'Sharing another project’s source needs Project lead on this project.'

/** A project already following another's source can't take a second one (the website hides this import then too). */
export function alreadyLinkedWords(linkedName: string): string {
  return `This project already shares ${linkedName}’s source. To share a different one, unlink it first in Project settings → Source project.`
}

export function LinkProjectImport({ projectId, onBack }: { projectId: string; onBack: () => void }) {
  const session = useSession()
  const [step, setStep] = useState(0)
  const [typed, setTyped] = useState('')
  const [upstream, setUpstream] = useState<ProjectSummary | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ filesIn: boolean; shown: boolean } | undefined>(undefined)
  const me = session.projectById(projectId)
  const name = me?.name ?? ''
  const isLead = !!me && atLeast(me.role, 'project_lead')
  const files = useLoad(`link:files:${upstream?.id ?? ''}`, () => (upstream ? session.server.projectFiles(upstream.id) : Promise.resolve([] as FileSummary[])))
  // Whether it already follows another project's source, read before anything is chosen (the website's alreadyLinked)
  const existing = useLoad(`link:existing:${projectId}`, () => sourceLink(session.server, projectId))
  const linkedTo = existing.data ? (session.projectById(existing.data)?.name ?? 'another project') : undefined

  const back = () => (step === 0 || step === 2 ? onBack() : setStep(step - 1))
  useHardwareBack(!busy, back)

  const q = typed.trim().toLowerCase()
  const choices = session.projects.filter((p) => p.id !== projectId && !p.archived && (!q || `${p.name} ${p.orgName} ${p.sourceLanguage} ${p.targetLanguage}`.toLowerCase().includes(q)))
  const here = new Set(session.filesOf(projectId).map((f) => f.name.trim().toLowerCase()))
  const incoming = files.data ?? []
  const sameName = incoming.filter((f) => here.has(f.name.trim().toLowerCase()))

  const link = async () => {
    if (!upstream) return
    setBusy(true)
    try {
      const r = await session.linkSource(projectId, upstream.id)
      setResult(r)
      setStep(2)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'The source wasn’t shared.')
    } finally {
      setBusy(false)
    }
  }
  const tryAgain = async () => {
    setBusy(true)
    const r = await session.bringLinkedFiles(projectId)
    setBusy(false)
    setResult(r)
    if (!r.filesIn) notify('The files still haven’t arrived. Try again in a moment.')
  }

  const header = (
    <>
      <ImportHeader title="Another project" sub={name} onBack={busy ? undefined : back} />
      <StepBar steps={STEPS} at={step} />
    </>
  )

  if (!isLead)
    return (
      <View className="flex-1 bg-background">
        {header}
        <View className="px-4 pt-2">
          <Hint>{`${LINK_NEEDS_LEAD} You’re ${me ? aRole(me.role) : 'not a member'} here.`}</Hint>
        </View>
      </View>
    )

  if (step < 2 && (linkedTo || (existing.data === undefined && !existing.error)))
    return (
      <View className="flex-1 bg-background">
        {header}
        <View className="px-4 pt-2">{linkedTo ? <Hint icon={Link2}>{alreadyLinkedWords(linkedTo)}</Hint> : <Spinner size="sm" />}</View>
      </View>
    )

  if (step === 0)
    return (
      <View className="flex-1 bg-background">
        {header}
        <View className="gap-3 px-4 pb-2">
          <StepTitle>Which project?</StepTitle>
          <SearchBox value={typed} onChange={setTyped} placeholder="Find a project" />
          {!session.canReach ? <Hint icon={CloudOff}>Sharing a source needs a connection.</Hint> : null}
        </View>
        <LegendList
          data={choices}
          keyExtractor={(p) => p.id}
          estimatedItemSize={72}
          contentContainerStyle={{ paddingBottom: 24 }}
          ListEmptyComponent={<Hint>No other projects you can open.</Hint>}
          renderItem={({ item: p }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setUpstream(p)
                setStep(1)
              }}
              className="mx-4 mb-2 flex-row items-center gap-3 rounded-3xl bg-surface px-4 py-3 shadow-surface active:opacity-70"
            >
              <Icon icon={FolderKanban} size={20} tone="accent" />
              <View className="min-w-0 flex-1">
                <Text className="font-sans text-base font-semibold leading-6 text-foreground" numberOfLines={1}>
                  {p.name}
                </Text>
                <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
                  {`${p.orgName} · ${plural(p.files.length, 'file')}`}
                </Text>
              </View>
              <Icon icon={ChevronRight} size={18} tone="muted" />
            </Pressable>
          )}
        />
      </View>
    )

  if (step === 2 && result)
    return (
      <View className="flex-1 bg-background">
        {header}
        {result.filesIn ? (
          <DoneMessage title="Source shared">{`${upstream?.name}’s files are in ${name}${result.shown ? '' : ' on the server; they show here once this phone’s changes have gone out'}. They keep up with its source.`}</DoneMessage>
        ) : (
          <View className="px-4 pt-6">
            <Hint icon={TriangleAlert}>The link is saved, but its files haven’t arrived yet.</Hint>
          </View>
        )}
        <View className="flex-1" />
        <Footer>
          {result.filesIn ? (
            <Button size="lg" className="flex-1" onPress={onBack}>
              Done
            </Button>
          ) : (
            <Button size="lg" className="flex-1" isDisabled={busy} onPress={() => void tryAgain()}>
              {busy ? <Spinner size="sm" /> : null}
              <Button.Label>Bring the files in</Button.Label>
            </Button>
          )}
        </Footer>
      </View>
    )

  return (
    <View className="flex-1 bg-background">
      {header}
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-8 pt-1">
        <Card className="flex-row items-center gap-3.5">
          <Icon icon={Link2} size={24} tone="accent" />
          <View className="min-w-0 flex-1">
            <Card.Title numberOfLines={1}>{upstream?.name}</Card.Title>
            <Card.Description>{files.loading && !files.data ? 'Reading its files…' : `${plural(incoming.length, 'file')}, kept up to date`}</Card.Description>
          </View>
        </Card>
        {files.error ? <Hint icon={CloudOff}>{files.error}</Hint> : null}
        {sameName.length ? <Hint icon={TriangleAlert}>{`${plural(sameName.length, 'file')} share a name with one here (${sameName.map((f) => f.name).slice(0, 3).join(', ')}${sameName.length > 3 ? '…' : ''}). Both are kept.`}</Hint> : null}
        {incoming.length ? (
          <Group label="Its files">
            {incoming.slice(0, 40).map((f) => (
              <Row key={f.id} title={f.name} right={plural(f.lines, 'line')} />
            ))}
          </Group>
        ) : null}
        <Hint>Added beside this project’s own files; nothing here changes.</Hint>
      </ScrollView>
      <Footer>
        <Button size="lg" className="flex-1" isDisabled={busy || !session.canReach || (files.loading && !files.data)} onPress={() => void link()}>
          {busy ? <Spinner size="sm" /> : null}
          <Button.Label>{!session.canReach ? 'Needs a connection' : busy ? 'Sharing…' : 'Share its source'}</Button.Label>
        </Button>
      </Footer>
    </View>
  )
}
