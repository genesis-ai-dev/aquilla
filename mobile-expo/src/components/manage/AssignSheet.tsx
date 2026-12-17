'use no memo'
// Assign work (lane A, Dec 16): one bottom sheet, the website's Assign work dialog phone-shaped. Who, which file (and
// which chapters, a nested step with ‹), which language when the project has several, translate or validate, and a
// deadline (a quick one or an exact day from the phone's date picker, the same picker as the project deadline). Sent as the website sends it: an assignment.create event to the sync worker, awaited (data/manage.ts), so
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
import { useDatePick } from '../settings/DatePick'
import { day, displayName, useChoice } from '../settings/parts'
import { dayFrom } from '../settings/pick'
import { invalidate, useLoad } from '../settings/useLoad'
import { Sheet, useSteps } from '../Sheet'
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
  const floorName = floorLevel !== undefined ? (ROLE_ORDER[floorLevel / 100 - 1] ?? 'project_lead') : 'project_lead'
  const choosable = session.projects.filter((x) => !x.archived && (!orgId || x.orgId === orgId) && atLeast(x.role, 'project_lead'))
  const members = useLoad(`assign-people:${pid ?? ''}`, () => (pid && lead ? session.server.admin.members(pid) : Promise.resolve([])))
  const lanes = useLoad(`assign-lanes:${pid ?? ''}`, () => (pid && lead ? session.server.manage.lanes(pid) : Promise.resolve([] as Lane[])))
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
  const onChapters = steps.step === 'chapters'

  return (
    <>
      <Sheet
        sheetRef={sheetRef}
        title={onChapters ? 'Chapters' : 'Assign work'}
        sub={onChapters ? file?.name : project?.name}
        onBack={onChapters ? steps.back : undefined}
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
        {!onChapters && project && leadRole && floorLevel === undefined ? <Hint>Checking who hands out work here…</Hint> : null}
        {!onChapters && project && !lead && (!leadRole || floorLevel !== undefined) ? (
          <Hint>{`${leadRole ? 'This organization keeps handing out work for ' : ''}${ROLE_NAME[floorName as keyof typeof ROLE_NAME]}s and up${leadRole ? '.' : ' hand out work.'} You are ${ROLE_NAME[project.role].toLowerCase()} here.`}</Hint>
        ) : null}
        {!onChapters && project && lead ? (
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
                sub={person ? ROLE_NAME[person.role] : members.loading ? 'Getting the people…' : undefined}
                next
                onPress={() =>
                  people.length
                    ? choice.open({ title: 'Who does it', value: who, options: people.map((m) => ({ key: m.userId, label: `${displayName(m.username)}${m.isMe ? ' (you)' : ''}`, sub: ROLE_NAME[m.role] })) }, setWho)
                    : notify(members.error ?? (kind === 'validate' ? 'Nobody here can validate yet: it needs Reviewer or above.' : 'Nobody here can translate yet: it needs Contributor or above.'))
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
              <Row
                icon={Calendar}
                title={deadline ? `Due ${day(dayFrom(deadline).getTime())}` : 'No deadline'}
                next
                onPress={() => {
                  const quick = quickDeadlines(new Date())
                  choice.open(
                    {
                      title: 'Deadline',
                      value: deadline ?? 'none',
                      options: [
                        { key: 'pick', label: 'Pick a date…', sub: 'The phone’s calendar' },
                        { key: 'none', label: 'No deadline' },
                        ...quick.map((q) => ({ key: q.day, label: q.label, sub: day(dayFrom(q.day).getTime()) })),
                      ],
                    },
                    (k) => {
                      if (k === 'pick') datePick.open(deadline ?? quick[0]!.day, setDeadline)
                      else setDeadline(k === 'none' ? null : k)
                    },
                  )
                }}
              />
            </Group>
            <Hint>They see it in Assigned to you, and it opens at the first line still to do.</Hint>
          </>
        ) : null}
      </Sheet>
      {choice.sheet}
      {datePick.picker}
    </>
  )
}
