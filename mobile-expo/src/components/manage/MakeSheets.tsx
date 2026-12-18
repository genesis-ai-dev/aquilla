'use no memo'
// Making a project and an organization on the phone (lane A, Dec 16), in bottom sheets with the button kept above
// the keyboard. The same server calls as the website's dialogs (data/manage.ts). Both need a connection and say so;
// what was typed stays in the sheet until it goes through, and a retry after a dropped answer never makes two.

import { useRouter } from 'expo-router'
import { Button, type BottomSheetRef } from 'heroui-native'
import { Building2, Languages, Layers, ShieldCheck } from 'lucide-react-native'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { canMakeProjectIn } from '../../data/manage'
import { uuidv7 } from '../../data/net'
import { DELIVERS_NAME, ROLE_NAME, type Delivers } from '../../data/server'
import { useSession } from '../../state/app'
import { OrgAvatar } from '../Avatar'
import { Group, Hint, Row } from '../rows'
import { Field, useChoice } from '../settings/parts'
import { Sheet } from '../Sheet'
import { notify } from '../toast'

/** New project: its name, where it lives, its languages and what it delivers. Opens the project when it's made. */
export function NewProjectSheet({ sheetRef, orgId }: { sheetRef: RefObject<BottomSheetRef | null>; orgId?: string }) {
  const session = useSession()
  const router = useRouter()
  const choice = useChoice()
  const allowed = session.orgs.filter(canMakeProjectIn)
  const pick = (id?: string) => (allowed.some((o) => o.id === id) ? id : (allowed.find((o) => o.id === session.org?.id) ?? allowed.find((o) => !o.personal) ?? allowed[0])?.id)
  const [where, setWhere] = useState<string | undefined>(() => pick(orgId))
  const [name, setName] = useState('')
  const [source, setSource] = useState('English')
  const [target, setTarget] = useState('')
  const [delivers, setDelivers] = useState<Delivers>('text')
  const [busy, setBusy] = useState(false)
  // One id per draft: trying again after a dropped answer finishes the same project (the server knows it's ours)
  const draft = useRef(uuidv7())
  useEffect(() => {
    setWhere(pick(orgId))
  }, [orgId]) // eslint-disable-line react-hooks/exhaustive-deps
  const org = session.orgs.find((o) => o.id === (where ?? pick(orgId)))
  const ready = !!org && name.trim().length > 0 && target.trim().length > 0

  const make = async () => {
    if (!org) return
    if (!session.canReach) return notify('Making a project needs a connection. What you typed stays here.')
    setBusy(true)
    try {
      const id = draft.current
      const r = await session.server.manage.createProject(id, { name: name.trim(), orgId: org.id, sourceLanguage: source, targetLanguage: target, delivers })
      await session.refresh()
      if (org.id !== session.org?.id && session.prefs.homeShow !== 'all') session.setOrg(org.id)
      void sheetRef.current?.dismiss()
      notify(r.languagesFailed ? `${name.trim()} is made. Its languages didn’t all save; set them in Project settings.` : `${name.trim()} is made. Bring in its source text next.`)
      draft.current = uuidv7()
      setName('')
      setTarget('')
      router.push({ pathname: '/project/[id]', params: { id } })
    } catch (e) {
      notify(e instanceof Error ? e.message : 'The project wasn’t made.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Sheet
        sheetRef={sheetRef}
        title="New project"
        sub={org ? `In ${org.personal ? 'your personal space' : org.name}` : undefined}
        footer={
          <Button className="flex-1" isDisabled={!ready || busy} onPress={() => void make()}>
            {busy ? 'Making it…' : 'Make the project'}
          </Button>
        }
      >
        {allowed.length === 0 ? (
          <Hint>Making a project needs Maintainer or Owner in an organization. Ask an organization’s Owner, or make a new organization of your own.</Hint>
        ) : (
          <>
            <Field label="Name" value={name} onChange={setName} placeholder="Mark · Orrin" />
            <Group label="Where">
              <Row
                icon={Building2}
                lead={org ? <OrgAvatar name={org.name} imageUrl={org.imageUrl} personal={org.personal} size="sm" /> : undefined}
                title={org ? (org.personal ? `${org.name} (personal)` : org.name) : 'Choose'}
                sub={org ? `You are ${ROLE_NAME[org.role].toLowerCase()} there` : undefined}
                next
                onPress={() =>
                  choice.open(
                    {
                      title: 'Where the project lives',
                      value: where,
                      options: session.orgs.map((o) => ({
                        key: o.id,
                        lead: <OrgAvatar name={o.name} imageUrl={o.imageUrl} personal={o.personal} />,
                        label: o.personal ? `${o.name} (personal)` : o.name,
                        sub: ROLE_NAME[o.role],
                        disabledWhy: canMakeProjectIn(o) ? undefined : `You are ${ROLE_NAME[o.role].toLowerCase()} in ${o.name}. Its Maintainers and Owners make projects.`,
                      })),
                    },
                    setWhere,
                  )
                }
              />
            </Group>
            <Field label="Source language" value={source} onChange={setSource} placeholder="English" />
            <Field label="Translation language" value={target} onChange={setTarget} placeholder="The language you translate into" />
            <Group label="It delivers">
              <Row
                icon={Layers}
                title={DELIVERS_NAME[delivers]}
                next
                onPress={() =>
                  choice.open(
                    {
                      title: 'What the project delivers',
                      value: delivers,
                      options: [
                        { key: 'text', label: 'Text', sub: 'A written translation' },
                        { key: 'audio', label: 'Audio', sub: 'Recordings of each line' },
                        { key: 'both', label: 'Text and audio', sub: 'Both, line by line' },
                      ],
                    },
                    (k) => setDelivers(k as Delivers),
                  )
                }
              />
            </Group>
            <Hint icon={Languages}>More languages, teams and a linked source project are added in Project settings.</Hint>
          </>
        )}
      </Sheet>
      {choice.sheet}
    </>
  )
}

/** New organization: a name. You are its Owner; it opens on Home. */
export function NewOrgSheet({ sheetRef }: { sheetRef: RefObject<BottomSheetRef | null> }) {
  const session = useSession()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const make = async () => {
    if (!session.canReach) return notify('Making an organization needs a connection. What you typed stays here.')
    setBusy(true)
    try {
      const o = await session.server.manage.createOrg(name.trim())
      await session.refresh()
      session.setOrg(o.id)
      if (session.prefs.homeShow === 'all') session.setPrefs({ homeShow: 'org' })
      void sheetRef.current?.dismiss()
      notify(`${o.name} is made. You are its Owner.`)
      setName('')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'The organization wasn’t made.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      sheetRef={sheetRef}
      title="New organization"
      sub="You’ll be its Owner"
      footer={
        <Button className="flex-1" isDisabled={!name.trim() || busy} onPress={() => void make()}>
          {busy ? 'Making it…' : 'Make the organization'}
        </Button>
      }
    >
      <Field label="Name" value={name} onChange={setName} placeholder="River Translation Team" />
      <Group>
        <Row icon={ShieldCheck} title="Owner" sub="You: invite people and make projects next" />
      </Group>
    </Sheet>
  )
}
