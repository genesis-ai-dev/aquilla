// The agent's project-wide settings, as the website keeps them in the shared project settings blob
// (GET/PUT /api/v2/projects/:id/settings, a WHOLE-blob write with ifMatchVersion):
//   - translationInstructions: the text every draft and the agent read (the website's Instructions pane).
//   - autopilotEnabled: whether the project shows Autopilot (Project lead and up may change only this key).
//   - agentMode: the autonomy dial {initiative, react, scope} with the website's five presets
//     (src/lib/agent/agent-mode.ts; ported because that module imports the website's settings client).
//   - draftingSettings: where drafts come from (provider, model, endpoint). Keys are never stored on the server.
// Plain logic, so the tests can run it.

import { RETIRED_LANE_SETTINGS_KEYS } from '../../../db/shared/retired-lane-settings'

export type Settings = Record<string, unknown>

/** The server refuses a write that carries the retired lane keys (400); a stored blob may still hold them. */
export function writableSettings(settings: Settings): Settings {
  const out = { ...settings }
  for (const k of RETIRED_LANE_SETTINGS_KEYS) delete out[k]
  return out
}

// ---------------------------------------------------------------- instructions

export function instructionsOf(settings: Settings | undefined): string {
  const v = settings?.translationInstructions
  return typeof v === 'string' ? v : ''
}

export type InstructionsSave =
  | { kind: 'saved'; text: string; version: number }
  /** Someone else saved other words since this person started: theirs, and the version to write over if they choose. */
  | { kind: 'conflict'; theirs: string; version: number }

export type SettingsApi = {
  settings(projectId: string): Promise<{ settings: Settings; version: number }>
  saveSettings(projectId: string, settings: Settings, version: number): Promise<{ settings: Settings; version: number }>
}

/**
 * Saves the instructions as the website does: read the newest blob, and when its text is no longer what this person
 * started from (someone else saved meanwhile), hand back theirs instead of writing over it, unless `force` (Save mine
 * anyway). A 409 at the write (a change in between) is a conflict too. The person's words are never dropped here.
 */
export async function saveInstructions(api: SettingsApi, projectId: string, text: string, startedFrom: string, force = false): Promise<InstructionsSave> {
  const latest = await api.settings(projectId)
  const theirs = instructionsOf(latest.settings)
  if (!force && theirs !== startedFrom && theirs !== text) return { kind: 'conflict', theirs, version: latest.version }
  try {
    const saved = await api.saveSettings(projectId, writableSettings({ ...latest.settings, translationInstructions: text }), latest.version)
    return { kind: 'saved', text: instructionsOf(saved.settings) || text, version: saved.version }
  } catch (e) {
    if ((e as { status?: number }).status === 409) {
      const now = await api.settings(projectId)
      return { kind: 'conflict', theirs: instructionsOf(now.settings), version: now.version }
    }
    throw e
  }
}

// ---------------------------------------------------------------- the autonomy dial

export type AgentModeScope = 'full' | 'qa' | 'draft'
export type ServerAgentMode = { initiative: boolean; react: boolean; scope: AgentModeScope }
export type PresetId = 'fullAutopilot' | 'reactOnly' | 'qaOnly' | 'draftOnly' | 'off'

/** The website's presets, most autonomous first, in its words. */
export const AGENT_PRESETS: { id: PresetId; mode: ServerAgentMode; name: string; line: string }[] = [
  { id: 'fullAutopilot', mode: { initiative: true, react: true, scope: 'full' }, name: 'Autopilot', line: 'Takes on new passages by itself and responds when you edit.' },
  { id: 'reactOnly', mode: { initiative: false, react: true, scope: 'full' }, name: 'Reacting', line: 'Waits for your edits, then follows up on what they imply elsewhere.' },
  { id: 'qaOnly', mode: { initiative: false, react: true, scope: 'qa' }, name: 'QA only', line: 'Responds to your edits by checking the work; it won’t redraft.' },
  { id: 'draftOnly', mode: { initiative: true, react: false, scope: 'draft' }, name: 'Draft only', line: 'Keeps drafting ahead on its own and stays out of your edits.' },
  { id: 'off', mode: { initiative: false, react: false, scope: 'full' }, name: 'Manual', line: 'Nothing starts unless you start it. This is the default.' },
]

export const DEFAULT_AGENT_MODE: ServerAgentMode = { initiative: false, react: false, scope: 'full' }

/** The stored mode, read leniently (anything missing or odd is the default: everything off). */
export function agentModeOf(settings: Settings | undefined): ServerAgentMode {
  const raw = settings?.agentMode as Partial<ServerAgentMode> | undefined
  if (!raw || typeof raw !== 'object') return DEFAULT_AGENT_MODE
  const scope = raw.scope === 'qa' || raw.scope === 'draft' ? raw.scope : 'full'
  return { initiative: raw.initiative === true, react: raw.react === true, scope }
}

/** Which preset the stored mode is, or 'custom' for a combination set elsewhere (shown honestly, not forced). */
export function presetOf(mode: ServerAgentMode): PresetId | 'custom' {
  return AGENT_PRESETS.find((p) => p.mode.initiative === mode.initiative && p.mode.react === mode.react && p.mode.scope === mode.scope)?.id ?? 'custom'
}

export function presetName(mode: ServerAgentMode): string {
  const id = presetOf(mode)
  if (id === 'custom') return `Custom: ${[mode.initiative && 'takes on work', mode.react && 'responds to edits'].filter(Boolean).join(', ') || 'off'}`
  return AGENT_PRESETS.find((p) => p.id === id)!.name
}

// ---------------------------------------------------------------- where drafts come from

export type Drafting = { provider: 'frontier' | 'custom'; model: string; endpoint: string }

export function draftingOf(settings: Settings | undefined): Drafting {
  const d = (settings?.draftingSettings ?? {}) as Record<string, unknown>
  return {
    provider: d.provider === 'custom' ? 'custom' : 'frontier',
    model: typeof d.model === 'string' ? d.model : '',
    endpoint: typeof d.endpoint === 'string' ? d.endpoint : '',
  }
}

/** The whole draftingSettings value with only these fields changed (its other fields kept as stored). */
export function withDrafting(settings: Settings | undefined, patch: Partial<Drafting>): Record<string, unknown> {
  const d = { ...((settings?.draftingSettings ?? {}) as Record<string, unknown>) }
  for (const [k, v] of Object.entries(patch)) {
    const s = typeof v === 'string' ? v.trim() : v
    if (s === '' || s === undefined) delete d[k]
    else d[k] = s
  }
  return d
}

/** In plain words: where drafts come from. */
export function draftingWords(d: Drafting): string {
  if (d.provider === 'custom') return d.model ? `Your team’s provider · ${d.model}` : 'Your team’s provider'
  return d.model ? `Aquilla AI · ${d.model}` : 'Aquilla AI'
}

/** An endpoint must be a web address (the website's own check); blank is allowed while choosing. */
export function endpointProblem(endpoint: string): string | undefined {
  const e = endpoint.trim()
  if (!e) return undefined
  return /^https?:\/\/[^\s]+$/i.test(e) ? undefined : 'Start the address with https://'
}
