'use no memo'
// The agent's Document tab: the project's instructions (settings.translationInstructions), the text the agent and
// every draft read before they write, as the website's Instructions pane keeps it. Maintainers and Owners edit it;
// everyone else reads it, with why. Save reads the newest copy first: when someone else saved other words meanwhile,
// both are shown and the person picks (Use theirs, or Save mine anyway). The words being typed are kept on the phone
// until they are saved, so a dropped connection or a closed app never loses them.

import { Button, Input, TextField } from 'heroui-native'
import { CloudOff, FileText } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { instructionsOf, saveInstructions } from '../../data/agentSettings'
import { atLeast, ROLE_NAME, ServerError } from '../../data/server'
import type { ProjectStore } from '../../data/store'
import { useAdmin, useSession } from '../../state/app'
import { Card } from 'heroui-native'
import { Hint } from '../rows'
import { notify } from '../toast'

const DRAFT_KEY = 'aquilla.agent.instructionsDraft'

type Draft = { text: string; from: string }

export function AgentDocument({ store }: { store: ProjectStore }) {
  const session = useSession()
  const admin = useAdmin()
  const insets = useSafeAreaInsets()
  const projectId = store.project.id
  useEffect(() => {
    void admin.load(projectId)
  }, [admin, projectId])
  const saved = instructionsOf({ translationInstructions: admin.setting(projectId, 'translationInstructions', '') })
  const [draft, setDraftState] = useState<Draft | undefined>(() => store.readExtra<Draft>(DRAFT_KEY))
  const [theirs, setTheirs] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const setDraft = (d: Draft | undefined) => {
    setDraftState(d)
    store.writeExtra(DRAFT_KEY, d ?? null)
  }
  const canEdit = atLeast(store.me.role, 'maintainer')
  const why = `Maintainers and Owners write the instructions. You are ${ROLE_NAME[store.me.role].toLowerCase()} here.`
  const api = session.server.admin

  const save = async (force = false) => {
    if (!draft) return
    if (!session.canReach) return notify('Saving the instructions needs a connection. Your words stay here until then.')
    setSaving(true)
    try {
      const r = await saveInstructions(api, projectId, draft.text, draft.from, force)
      if (r.kind === 'conflict') {
        setTheirs(r.theirs)
        return
      }
      setTheirs(undefined)
      setDraft(undefined)
      void admin.load(projectId)
      notify('Instructions saved. The agent reads them before every answer.')
    } catch (e) {
      notify(e instanceof ServerError ? `${e.message} Your words stay here.` : 'The instructions couldn’t be saved. Your words stay here.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <View className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pt-2" contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <Hint icon={FileText}>The project’s instructions. The agent and every AI draft read them before they write.</Hint>
        {theirs !== undefined ? (
          <Card className="gap-2">
            <Text className="font-sans text-base font-semibold leading-6 text-warning">Someone saved other words while you were writing</Text>
            <Text className="font-sans text-sm leading-5 text-muted">Theirs:</Text>
            <Text className="font-serif-text text-[16px] leading-6 text-foreground">{theirs || '(empty)'}</Text>
            <View className="flex-row gap-2">
              <Button
                size="sm"
                variant="secondary"
                className="flex-1"
                onPress={() => {
                  setDraft({ text: theirs, from: theirs })
                  setTheirs(undefined)
                }}
              >
                Load theirs
              </Button>
              <Button size="sm" className="flex-1" isDisabled={saving} onPress={() => void save(true)}>
                Save mine anyway
              </Button>
            </View>
          </Card>
        ) : null}
        {canEdit ? (
          <TextField>
            <Input
              value={draft?.text ?? saved}
              onChangeText={(text) => setDraft({ text, from: draft?.from ?? saved })}
              placeholder="Keep sentences short; use “Yahweh” for LORD…"
              multiline
              textAlignVertical="top"
              className="min-h-64 font-serif-text text-[17px] leading-7"
            />
          </TextField>
        ) : (
          <Card>
            <Text className="font-serif-text text-[17px] leading-7 text-foreground">{saved || 'No instructions yet.'}</Text>
          </Card>
        )}
        {!canEdit ? <Hint>{why}</Hint> : null}
        {draft && !session.canReach ? <Hint icon={CloudOff}>Not saved yet: saving needs a connection. Your words stay on this phone.</Hint> : null}
      </ScrollView>
      {canEdit && draft && draft.text !== saved ? (
        <View className="flex-row gap-2 border-t border-separator bg-background px-4 pt-2" style={{ paddingBottom: insets.bottom + 8 }}>
          <Button variant="secondary" className="flex-1" onPress={() => setDraft(undefined)}>
            Discard
          </Button>
          <Button className="flex-1" isDisabled={saving} onPress={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </View>
      ) : null}
    </View>
  )
}
