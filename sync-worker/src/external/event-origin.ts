import { toolOriginOf } from '../events/tool-provenance'

export type EventOrigin = 'agent' | 'tool' | 'human'

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value) as unknown)
    } catch {
      return {}
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * Who made an event, from its stored `payload` and `provenance` columns.
 * 'human' means "no machine marker": imports and migrations carry none either.
 */
export function eventOrigin(payload: unknown, provenance: unknown): EventOrigin {
  const p = asRecord(payload)
  const prov = asRecord(provenance)
  // "Import as proposals" commits through the shared changeset engine, which
  // stamps origin 'agent', but the text is a file a signed-in person brought in.
  if (prov.channel === 'app' && p.imported_origin) return 'human'
  // The in-app agent's own apply path writes only `agent_run_id`.
  if (prov.origin === 'agent' || p.agent_run_id) return 'agent'
  // The payload claim is written with the event; the stamp lands just after it.
  if (prov.origin === 'tool' || toolOriginOf(p)) return 'tool'
  return 'human'
}

/**
 * True when a structural agent edit (SplitCell) moved a person's words without
 * changing them. Read only beside an 'agent' stamp: those payloads are compiled
 * by the server, so a client that sends the marker itself gains nothing.
 */
export function carriesHumanText(payload: unknown, provenance: unknown): boolean {
  return asRecord(payload).human_text === true && asRecord(provenance).origin === 'agent'
}

/** True when an AI wrote the text, whoever pressed save. */
export function isMachineText(payload: unknown, provenance: unknown): boolean {
  if (carriesHumanText(payload, provenance)) return false
  const p = asRecord(payload)
  return p.ai_suggestion === true || eventOrigin(p, provenance) === 'agent'
}
