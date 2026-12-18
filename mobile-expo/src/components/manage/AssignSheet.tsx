'use no memo'
// Assign work (lane A, Dec 16): one bottom sheet, the website's Assign work dialog phone-shaped. Who, which file (and
// which chapters, a step that opens as a sheet on top, q301), which language when the project has several, translate
// or validate, and a deadline (a date row that opens the phone's own date picker, q303). Sent as the website sends it: an assignment.create event to the sync worker, awaited (data/manage.ts), so
// the person sees it in their Assigned to you. Needs a connection and says so; the choices stay until it goes through.

import { Button, type BottomSheetRef } from 'heroui-native'
import { BookOpen, Calendar, CheckCheck, FolderOpen, Languages, Pencil, User } from 'lucide-react-native'
import { useEffect, useState, type RefObject } from 'react'
import { Pressable, Text, View } from 'react-native'
import { quickDeadlines, type AssignKind, type Lane } from '../../data/manage'
import { roleLevel } from '../../data/admin'
import { atLeast, ROLE_NAME, ROLE_ORDER } from '../../data/server'
import { useSession } from '../../state/app'
import { Group, Hint, Row } from '../rows'
import { DateRow, useDatePick } from '../settings/DatePick'
import { dayOf, displayName, useChoice } from '../settings/parts'
import { invalidate, useLoad } from '../settings/useLoad'
import { Sheet, StepSheets, useSteps } from '../Sheet'
import { notify } from '../toast'
import { Tick } from '../choice'

/** `projectId` fixes the project (a project's ⋯ or overview); without it the sheet asks which, from `orgId`'s. */
export function AssignSheet({ sheetRef, projectId, orgId }: { sheetRef: RefObject<BottomSheetRef | null>; projectId?: string; orgId?: string }) {
  const session = useSession()
  const choice = useChoice()
  const steps = useSteps<'form' | 'chapters'>('form')
  const [pid, setPid] = useState(projectId)
  const [who, setWho] = useState<string>()
  const [fileId, setFileId] = useState<string>()
  const [chapters, setChapters] = useState<string[]>([])
  const [laneId, setLaneId] = useState<string>()
  const [kind, setKind] = useState<AssignKind>('translate')
  // The deadline day (YYYY-MM-DD), or null for none
  const [deadline, setDeadline] = useState<string | null>(null)
  const datePick = useDatePick('Deadline')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setPid(projectId)
    steps.reset()
  }, [projectId]) // eslint-disable-line react-hooks/exhaustive-deps
  // A new project starts its choices again
  useEffect(() => {
    setWho(undefined)
    setFileId(undefined)
    setChapters([])
    setLaneId(undefined)
  }, [pid])
  useEffect(() => setChapters([]), [fileId])

  const project = pid ? session.projectById(pid) : undefined
  const leadRole = !!project && atLeast(project.role, 'project_lead')
  // The organization's floor for handing out work (orgPolicy.assignmentMinRole on the project's settings), so a lead
  // in an organization that keeps it for Maintainers is told before filling the form, not after
  const assignFloor = useLoad(`assign-floor:${pid ?? ''}`, () => (pid && leadRole ? session.server.admin.settings(pid).then((r) => r.orgPolicy?.assignmentMinRole ?? roleLevel('project_lead')) : Promise.resolve(roleLevel('project_lead'))))
  const floorLevel = assignFloor.data ?? (assignFloor.error ? roleLevel('project_lead') : undefined)
  const lead = leadRole && floorLevel !== undefined && roleLevel(project.role) >= floorLevel
  // The form shows from the first draw for anyone whose project role can hand out work, while the organization's
  // floor is still being asked (Assign waits for it). Swapping a short "Checking…" line for the whole form as the
  // sheet rose left Android's sheet footer where the short sheet's bottom had been: the Assign button sat over the
  // Translate row on the first open of each project (phone-round2, bug-assign-overlap). Only a floor that turns out
  // higher swaps the form for the hint.
  const showForm = leadRole && (floorLevel === undefined || lead)
  const floorName = floorLevel !== undefined ? (ROLE_ORDER[floorLevel / 100 - 1] ?? 'project_lead') : 'project_lead'
  const choosable = session.projects.filter((x) => !x.archived && (!orgId || x.orgId === orgId) && atLeast(x.role, 'project_lead'))
  // Asked alongside the floor, not after it. (They used to wait for it under the same key, so the empty answer given
  // before the floor came in was kept: the first open of a project found nobody to hand work to.)
  const members = useLoad(`assign-people:${pid ?? ''}:${leadRole ? 'lead' : '-'}`, () => (pid && leadRole ? session.server.admin.members(pid) : Promise.resolve([])))
  const lanes = useLoad(`assign-lanes:${pid ?? ''}:${leadRole ? 'lead' : '-'}`, () => (pid && leadRole ? session.server.manage.lanes(pid) : Promise.resolve([] as Lane[])))
  const chapterList = useLoad(`assign-chapters:${pid ?? ''}:${fileId ?? ''}`, () => (pid && fileId ? session.server.manage.chapters(pid, fileId) : Promise.resolve([] as string[])))
  const files = pid ? session.filesOf(pid) : []
  useEffect(() => {
    if (pid && files.length === 0 && session.canReach) void session.loadProgress(pid)
  }, [pid]) // eslint-disable-line react-hooks/exhaustive-deps
  const targets = (lanes.data ?? []).filter((l) => l.role === 'target')
  const lane = targets.length === 1 ? targets[0] : targets.find((l) => l.id === laneId)
  const floor = kind === 'validate' ? 'reviewer' : 'contributor'
  const people = (members.data ?? []).filter((m) => atLeast(m.role, floor))
  const person = people.find((m) => m.userId === who)
  const file = files.find((f) => f.id === fileId)
  const ready = !!project && lead && !!person && !!file && (targets.length <= 1 || !!lane)
  const close = () => void sheetRef.current?.dismiss()

  const assign = async () => {
    if (!project || !person || !file) return
    if (!session.canReach) return notify('Handing out work needs a connection. Your choices stay here.')
    setBusy(true)
    try {
      await session.server.manage.assign({
        projectId: project.id,
        fileId: file.id,
        fileName: file.name,
        assigneeUserId: person.userId,
        chapters,
        lane,
        deadline,
        kind,
      })
      invalidate(`work:${project.orgId}`)
      void session.refresh()
      close()
      notify(`${kind === 'validate' ? 'Validating' : 'Translating'} ${file.name}${chapters.length ? ` ${chapters.join(', ')}` : ''} is handed to ${displayName(person.username)}.`)
      setWho(undefined)
      setChapters([])
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It wasn’t handed out.')
    } finally {
      setBusy(false)
    }
  }

  const chaptersBody = (
    <>
      <Group>
        {(chapterList.data ?? []).map((c) => {
          const on = chapters.includes(c)
          const flip = () => setChapters((x) => (on ? x.filter((y) => y !== c) : (chapterList.data ?? []).filter((y) => y === c || x.includes(y))))
          return (
            <Pressable key={c} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={flip} className="min-h-12 flex-row items-center gap-3 px-4 py-2 active:opacity-70">
              <View pointerEvents="none">
                <Tick on={on} />
              </View>
              <Text className="flex-1 font-sans text-base leading-6 text-foreground">{`Chapter ${c}`}</Text>
            </Pressable>
          )
        })}
      </Group>
      {chapterList.loading && !chapterList.data ? <Hint>Getting the chapters…</Hint> : null}
      {chapterList.error ? <Hint>{chapterList.error}</Hint> : null}
      <Hint>None ticked hands out the whole file.</Hint>
    </>
  )
  const render = (step: 'form' | 'chapters', ref: RefObject<BottomSheetRef | null>) => {
  const onChapters = step === 'chapters'
  return (
      <Sheet
        sheetRef={ref}
        closeX
        title={onChapters ? 'Chapters' : 'Assign work'}
        sub={onChapters ? file?.name : project?.name}
        detents={onChapters ? [0.7, 1] : ['auto']}
        footer={
          onChapters ? (
            <Button className="flex-1" onPress={steps.back}>
              {chapters.length ? `Use ${chapters.length} chapter${chapters.length === 1 ? '' : 's'}` : 'The whole file'}
            </Button>
          ) : (
            <Button className="flex-1" isDisabled={!ready || busy} onPress={() => void assign()}>
              {busy ? 'Handing it out…' : 'Assign'}
            </Button>
          )
        }
      >
        {onChapters ? chaptersBody : null}
        {!onChapters && !projectId ? (
          <Group label="Project">
            <Row
              icon={FolderOpen}
              title={project?.name ?? 'Choose a project'}
              next
              onPress={() =>
                choosable.length
                  ? choice.open({ title: 'Which project', value: pid, options: choosable.map((x) => ({ key: x.id, label: x.name, sub: x.targetLanguage })) }, setPid)
                  : notify('You lead no project here. Project leads and up hand out work.')
              }
            />
          </Group>
        ) : null}
        {!onChapters && project && !showForm ? (
          <Hint>{`${leadRole ? 'This organization keeps handing out work for ' : ''}${ROLE_NAME[floorName as keyof typeof ROLE_NAME]}s and up${leadRole ? '.' : ' hand out work.'} You are ${ROLE_NAME[project.role].toLowerCase()} here.`}</Hint>
        ) : null}
        {!onChapters && project && showForm ? (
          <>
            <Group label="Work">
              <Row
                icon={kind === 'validate' ? CheckCheck : Pencil}
                title={kind === 'validate' ? 'Validate' : 'Translate'}
                sub={kind === 'validate' ? 'Approve lines others wrote' : 'Write the translation'}
                next
                onPress={() =>
                  choice.open(
                    {
                      title: 'What they do',
                      value: kind,
                      options: [
                        { key: 'translate', label: 'Translate', sub: 'Write the translation' },
                        { key: 'validate', label: 'Validate', sub: 'Approve lines; counts their own approvals' },
                      ],
                    },
                    (k) => setKind(k as AssignKind),
                  )
                }
              />
              <Row
                icon={User}
                title={person ? displayName(person.username) : 'Who'}
                // No "Getting the people…" line under it: a line that comes and goes changes the sheet's height
                sub={person ? ROLE_NAME[person.role] : undefined}
                next
                onPress={() =>
                  people.length
                    ? choice.open({ title: 'Who does it', value: who, options: people.map((m) => ({ key: m.userId, label: `${displayName(m.username)}${m.isMe ? ' (you)' : ''}`, sub: ROLE_NAME[m.role] })) }, setWho)
                    : notify(members.loading ? 'Getting the people…' : (members.error ?? (kind === 'validate' ? 'Nobody here can validate yet: it needs Reviewer or above.' : 'Nobody here can translate yet: it needs Contributor or above.')))
                }
              />
            </Group>
            <Group label="Where">
              <Row
                icon={BookOpen}
                title={file?.name ?? 'Which file'}
                next
                onPress={() => (files.length ? choice.open({ title: 'Which file', value: fileId, options: files.map((f) => ({ key: f.id, label: f.name, sub: `${f.lines} lines` })) }, setFileId) : notify('This project has no files yet.'))}
              />
              {file ? <Row icon={BookOpen} title="Chapters" right={chapters.length ? chapters.join(', ') : 'The whole file'} next onPress={() => steps.go('chapters')} /> : null}
              {targets.length > 1 ? (
                <Row icon={Languages} title={lane?.name ?? 'Which language'} next onPress={() => choice.open({ title: 'Which language', value: laneId, options: targets.map((l) => ({ key: l.id, label: l.name })) }, setLaneId)} />
              ) : null}
            </Group>
            <Group label="When">
              <DateRow icon={Calendar} title="Deadline" value={deadline} onOpen={() => datePick.open(deadline ?? quickDeadlines(new Date())[0]!.day, setDeadline)} onClear={() => setDeadline(null)} quick={quickDeadlines(new Date()).map((q) => ({ label: `${q.label} (${dayOf(q.day)})`, day: q.day }))} onQuick={setDeadline} />
            </Group>
            <Hint>They see it in Assigned to you, and it opens at the first line still to do.</Hint>
          </>
        ) : null}
      </Sheet>
  )
  }

  return (
    <>
      <StepSheets steps={steps} sheetRef={sheetRef} render={render} />
      {choice.sheet}
      {datePick.picker}
    </>
  )
}
