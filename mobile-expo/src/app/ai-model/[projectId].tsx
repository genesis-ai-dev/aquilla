'use no memo'
// Where drafts come from: the website's Project settings → Advanced LLM, its provider and model
// (settings.draftingSettings, Maintainers and Owners). Aquilla AI with an optional model name, or the team's own
// provider (a web address and a model). The provider's key is never kept on the server: each device that drafts with it
// pastes its own, as on the website. The agent's own answers use the model the server picks, whatever is set here.
// Typed words stay on the page until Save; Save works offline (it is sent when the connection is back).

import { Stack, useLocalSearchParams } from 'expo-router'
import { Button } from 'heroui-native'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Group, Hint } from '../../components/rows'
import { Field, RadioCard, SettingsPage, useMyRole } from '../../components/settings/parts'
import { notify } from '../../components/toast'
import { draftingOf, draftingWords, endpointProblem, withDrafting, type Drafting } from '../../data/agentSettings'
import { atLeast, ROLE_NAME } from '../../data/server'
import { useAdmin, useSession } from '../../state/app'

export default function AiModelPage() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const admin = useAdmin()
  const mine = useMyRole(projectId)
  useEffect(() => {
    void admin.load(projectId)
  }, [admin, projectId])
  const stored = admin.setting<Record<string, unknown>>(projectId, 'draftingSettings', {})
  const now = draftingOf({ draftingSettings: stored })
  const [form, setForm] = useState<Drafting | undefined>()
  const f = form ?? now
  const why = atLeast(mine, 'maintainer') ? undefined : `Maintainers and Owners choose where drafts come from. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  const problem = f.provider === 'custom' ? (endpointProblem(f.endpoint) ?? (!f.endpoint.trim() ? 'Your provider’s web address is needed.' : undefined)) : undefined
  const changed = !!form && (form.provider !== now.provider || form.model.trim() !== now.model || form.endpoint.trim() !== now.endpoint)
  const save = () => {
    if (why) return notify(why)
    if (problem) return notify(problem)
    const patch: Partial<Drafting> = f.provider === 'custom' ? { provider: 'custom', model: f.model, endpoint: f.endpoint } : { provider: 'frontier', model: f.model, endpoint: '' }
    const undo = admin.changeSetting(projectId, 'draftingSettings', withDrafting({ draftingSettings: stored }, patch))
    setForm(undefined)
    notify(session.canReach ? `Drafts come from ${draftingWords({ ...f, model: f.model.trim() })}.` : 'Saved on this phone. It’s sent when you’re back online.', { label: 'Undo', run: undo })
  }
  return (
    <SettingsPage
      footer={
        why ? undefined : (
          <Button className="flex-1" isDisabled={!changed || !!problem} onPress={save}>
            Save
          </Button>
        )
      }
    >
      <Stack.Screen options={{ headerShown: true, title: 'AI model' }} />
      <Group label="Where drafts come from">
        <RadioCard
          value={f.provider}
          options={[
            { key: 'frontier', label: 'Aquilla AI', sub: 'The team’s AI, nothing to set up', disabledWhy: why },
            { key: 'custom', label: 'Your team’s provider', sub: 'An AI service your team pays for', disabledWhy: why },
          ]}
          onChange={(k) => setForm({ ...f, provider: k })}
        />
      </Group>
      {why ? (
        <Hint>{`${draftingWords(now)}. ${why}`}</Hint>
      ) : (
        // The fields stand on the page as in the app's other forms: inside a card the label lost its inset
        <View className="gap-3">
          <Field label={f.provider === 'custom' ? 'Model' : 'Model (optional)'} value={f.model} onChange={(model) => setForm({ ...f, model })} placeholder={f.provider === 'custom' ? 'e.g. gpt-4o-mini' : 'Blank: Aquilla picks'} />
          {f.provider === 'custom' ? <Field label="Web address" value={f.endpoint} onChange={(endpoint) => setForm({ ...f, endpoint })} placeholder="https://api.example.com/v1" /> : null}
        </View>
      )}
      {problem && form ? <Hint>{problem}</Hint> : null}
      {f.provider === 'custom' ? <Hint>Your provider’s key isn’t kept on the server: each computer that drafts with it pastes its own key there.</Hint> : null}
      <Hint>This sets where drafts come from. The agent’s chat answers use the model the server picks.</Hint>
    </SettingsPage>
  )
}
