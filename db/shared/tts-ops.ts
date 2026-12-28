// One edit to a project's TTS settings, as a value. (AQU-2940)
//
// WHY. `ttsSettings` was written whole: renaming a voice sent the voice
// library and every cast assignment, wrapped in the whole settings document.
// A cast grows with the number of lines, so a large project crossed the size
// cap (AQU-1943) and from then on even a one-word rename was refused. The
// voices and the per-line maps now live in rows
// (`db/shared/tts-settings-rows.ts`), and an edit is one of the ops below:
// "put this voice", "cast this line", "star this default". The client sends
// the ops its edit amounts to (`diffTtsSettings`), and the server writes only
// the rows they name.
//
// Every op is a SET, never a delta: applying one twice gives the same result
// as applying it once. That is what lets the client re-send an op it is not
// sure landed, and what lets `compactTtsOps` keep only the last op per target.
//
// PURE + dependency-free, like its neighbours in this folder, so both workers
// and the SPA import the same rules.

/** The settings key all of this is about. */
export const TTS_SETTINGS_KEY = 'ttsSettings'

/** The voice library inside it: an ordered array of voices, each with an id. */
export const TTS_VOICES_KEY = 'voices'

/**
 * The maps inside `ttsSettings` that grow with the number of lines. Each is
 * stored one row per entry. `laneCastAssignments` is the only one with a
 * second level: lane tag, then entry.
 */
export const TTS_ENTRY_MAPS = [
  'castAssignments',
  'laneCastAssignments',
  'characterResolutions',
  'lineDelivery',
] as const

export type TtsEntryMap = (typeof TTS_ENTRY_MAPS)[number]

/** The one map keyed by lane tag first. */
export const TTS_LANE_ENTRY_MAP: TtsEntryMap = 'laneCastAssignments'

/** Maps whose values are a voice id (a string), not an object. */
const CAST_MAPS: ReadonlySet<TtsEntryMap> = new Set<TtsEntryMap>([
  'castAssignments',
  'laneCastAssignments',
])

/** Longest voice id, and longest cast value (which is a voice id). */
export const MAX_TTS_ID_CHARS = 200
/** Longest entry key. A character-resolution key is two cell ids and a space. */
export const MAX_TTS_ENTRY_KEY_CHARS = 512
/** Longest lane tag. */
export const MAX_TTS_LANE_TAG_CHARS = 100
/** Largest serialized value of one line-delivery or character-resolution entry. */
export const MAX_TTS_ENTRY_VALUE_BYTES = 2_048
/** Most ops one request may carry. A larger edit is sent in several requests. */
export const MAX_TTS_OPS_PER_REQUEST = 5_000

/**
 * Keys of `ttsSettings` an op may not set through `doc.set`: the parts that
 * are rows (they have their own ops) and the Gemini key, which is
 * device-local and must never reach a document every member reads.
 */
const DOC_KEYS_REFUSED: ReadonlySet<string> = new Set<string>([
  TTS_VOICES_KEY,
  ...TTS_ENTRY_MAPS,
  'apiKey',
])

/**
 * The one document key written per sub-key: the starred voice per lane. Two
 * people starring a voice on two different lanes must both keep their star.
 */
export const TTS_DOC_KEY_WITH_SUBKEYS = 'laneDefaultVoiceId'

export type TtsOp =
  /** Add this voice, or replace the stored voice with the same id in place. */
  | { op: 'voice.put'; voice: Record<string, unknown> }
  | { op: 'voice.delete'; id: string }
  /** Put the voices in this order. Voices not named keep their order, after. */
  | { op: 'voices.order'; ids: string[] }
  /** Set one entry of one per-line map. `lane` only for `laneCastAssignments`. */
  | { op: 'entry.put'; map: TtsEntryMap; lane?: string; key: string; value: unknown }
  | { op: 'entry.delete'; map: TtsEntryMap; lane?: string; key: string }
  /** Set a part that stays in the document: the engine, a default voice. */
  | { op: 'doc.set'; key: string; sub?: string; value: unknown }
  | { op: 'doc.unset'; key: string; sub?: string }

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `__proto__` as a key would set a prototype instead of storing an entry. */
function safeKey(key: string): boolean {
  return key !== '__proto__'
}

/**
 * Can this text be the key of a row? Not with a control character in it, and
 * not with half of a surrogate pair. Postgres text cannot hold U+0000 and
 * refuses a lone surrogate, so one such key would fail the whole write it is
 * part of, and the rows use U+0001 themselves to tell two voices with one id
 * apart. A voice or an entry keyed like that stays in the document, where it
 * has always been stored.
 */
export function plainRowKey(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit < 32) return false
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      i++
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false
    }
  }
  return true
}

function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return text.length
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** An object built from entries, safe for any key the entries carry. */
function fromEntries(entries: Iterable<readonly [string, unknown]>): Record<string, unknown> {
  return Object.fromEntries(entries) as Record<string, unknown>
}

/**
 * The id a voice is stored under, or null when it cannot be a row: not an
 * object, or no usable id. A voice that cannot be a row stays in the document.
 */
export function carriableVoiceId(raw: unknown): string | null {
  if (!isPlainObject(raw)) return null
  const id = raw.id
  if (typeof id !== 'string' || id === '' || id.length > MAX_TTS_ID_CHARS || !plainRowKey(id)) return null
  return id
}

export function carriableLaneTag(tag: string): boolean {
  return tag.length <= MAX_TTS_LANE_TAG_CHARS && safeKey(tag) && plainRowKey(tag)
}

/**
 * Can this entry be a row? A cast entry is a voice id (the empty string is the
 * stored "no voice" answer, so it counts). A line-delivery or
 * character-resolution entry is a small object. Anything else stays in the
 * document, where the document's size cap still bounds it.
 */
export function carriableEntry(map: TtsEntryMap, key: string, value: unknown): boolean {
  if (key === '' || key.length > MAX_TTS_ENTRY_KEY_CHARS || !safeKey(key) || !plainRowKey(key)) return false
  if (CAST_MAPS.has(map)) return typeof value === 'string' && value.length <= MAX_TTS_ID_CHARS
  if (!isPlainObject(value)) return false
  let json: string | undefined
  try {
    json = JSON.stringify(value)
  } catch {
    return false
  }
  return json !== undefined && utf8Bytes(json) <= MAX_TTS_ENTRY_VALUE_BYTES
}

function isEntryMap(value: unknown): value is TtsEntryMap {
  return typeof value === 'string' && (TTS_ENTRY_MAPS as readonly string[]).includes(value)
}

/**
 * Why this op cannot be applied, or null when it can. The message is for the
 * caller of the route, so it names the op and the limit.
 */
export function ttsOpProblem(op: unknown): string | null {
  if (!isPlainObject(op) || typeof op.op !== 'string') return 'each op must be an object with an "op" name'
  switch (op.op) {
    case 'voice.put':
      return carriableVoiceId(op.voice) === null
        ? `voice.put needs a voice object with an id of 1 to ${MAX_TTS_ID_CHARS} characters`
        : null
    case 'voice.delete':
      return typeof op.id === 'string' && op.id !== '' && op.id.length <= MAX_TTS_ID_CHARS && plainRowKey(op.id)
        ? null
        : 'voice.delete needs the voice id'
    case 'voices.order':
      return Array.isArray(op.ids) && op.ids.every((id) => typeof id === 'string' && id !== '')
        ? null
        : 'voices.order needs a list of voice ids'
    case 'entry.put':
    case 'entry.delete': {
      if (!isEntryMap(op.map)) return `${op.op} needs a map: ${TTS_ENTRY_MAPS.join(', ')}`
      if (op.map === TTS_LANE_ENTRY_MAP) {
        if (typeof op.lane !== 'string' || !carriableLaneTag(op.lane)) {
          return `${op.op} on ${TTS_LANE_ENTRY_MAP} needs a lane tag of at most ${MAX_TTS_LANE_TAG_CHARS} characters`
        }
      } else if (op.lane !== undefined) {
        return `${op.op} takes a lane only on ${TTS_LANE_ENTRY_MAP}`
      }
      if (
        typeof op.key !== 'string' || op.key === '' || op.key.length > MAX_TTS_ENTRY_KEY_CHARS
        || !safeKey(op.key) || !plainRowKey(op.key)
      ) {
        return `${op.op} needs a key of 1 to ${MAX_TTS_ENTRY_KEY_CHARS} characters`
      }
      if (op.op === 'entry.put' && !carriableEntry(op.map, op.key, op.value)) {
        return CAST_MAPS.has(op.map)
          ? `entry.put on ${op.map} needs a voice id of at most ${MAX_TTS_ID_CHARS} characters`
          : `entry.put on ${op.map} needs an object of at most ${MAX_TTS_ENTRY_VALUE_BYTES} bytes`
      }
      return null
    }
    case 'doc.set':
    case 'doc.unset': {
      if (typeof op.key !== 'string' || op.key === '' || op.key.length > MAX_TTS_ENTRY_KEY_CHARS || !safeKey(op.key)) {
        return `${op.op} needs a key`
      }
      if (DOC_KEYS_REFUSED.has(op.key)) return `${op.op} cannot write "${op.key}"`
      if (op.sub !== undefined) {
        if (op.key !== TTS_DOC_KEY_WITH_SUBKEYS) return `${op.op} takes a sub-key only on ${TTS_DOC_KEY_WITH_SUBKEYS}`
        if (typeof op.sub !== 'string' || !carriableLaneTag(op.sub)) return `${op.op} needs a lane tag as its sub-key`
      }
      if (op.op === 'doc.set' && op.value === undefined) return 'doc.set needs a value'
      return null
    }
    default:
      return `unknown op "${op.op}"`
  }
}

/** What an op writes to. Two ops with one target: the later one is the answer. */
function opTarget(op: TtsOp): string {
  switch (op.op) {
    case 'voice.put':
      return `v\u0000${carriableVoiceId(op.voice) ?? ''}`
    case 'voice.delete':
      return `v\u0000${op.id}`
    case 'voices.order':
      return 'o'
    case 'entry.put':
    case 'entry.delete':
      return `e\u0000${op.map}\u0000${op.lane ?? ''}\u0000${op.key}`
    case 'doc.set':
    case 'doc.unset':
      return op.sub === undefined ? `d\u0000${op.key}` : `d\u0000${op.key}\u0000${op.sub}`
  }
}

/**
 * The same edit in the fewest ops: for each target only its last op, in the
 * order those last ops were made. A whole-key `doc` op also drops the earlier
 * sub-key ops of that key, since it replaces what they wrote.
 */
export function compactTtsOps(ops: readonly TtsOp[]): TtsOp[] {
  const last = new Map<string, TtsOp>()
  for (const op of ops) {
    const target = opTarget(op)
    if ((op.op === 'doc.set' || op.op === 'doc.unset') && op.sub === undefined) {
      const prefix = `${target}\u0000`
      for (const key of [...last.keys()]) if (key.startsWith(prefix)) last.delete(key)
    }
    last.delete(target)
    last.set(target, op)
  }
  return [...last.values()]
}

function voicesOf(tts: Record<string, unknown>): unknown[] {
  return Array.isArray(tts[TTS_VOICES_KEY]) ? (tts[TTS_VOICES_KEY] as unknown[]) : []
}

/**
 * `tts` with the ops applied, in order. Never mutates its input.
 *
 * It follows what a JavaScript object does, on purpose, because the client's
 * own copy is one: a new key goes last, a changed key keeps its place. The
 * stored rows are read back in the same order (`tts-settings-rows.ts`), so
 * the server's view and a client that made the same edits stay equal as JSON.
 *
 * An op on a voice id is the answer for that id: where two voices share one
 * (a malformed library), `voice.put` leaves the one it was given and
 * `voice.delete` leaves none.
 *
 * Each array or object is copied once, the first time an op touches it, and
 * then edited in place. A request may carry thousands of ops against a cast
 * of tens of thousands of lines, and copying the cast per op is quadratic.
 */
export function applyTtsOps(tts: unknown, ops: readonly TtsOp[]): Record<string, unknown> {
  const next: Record<string, unknown> = isPlainObject(tts) ? { ...tts } : {}
  const mine = new WeakSet<object>()
  const ownVoices = (): unknown[] => {
    const current = next[TTS_VOICES_KEY]
    if (Array.isArray(current) && mine.has(current)) return current
    const copy = Array.isArray(current) ? [...(current as unknown[])] : []
    mine.add(copy)
    next[TTS_VOICES_KEY] = copy
    return copy
  }
  const ownObject = (holder: Record<string, unknown>, key: string): Record<string, unknown> => {
    const current = holder[key]
    if (isPlainObject(current) && mine.has(current)) return current
    const copy: Record<string, unknown> = isPlainObject(current) ? { ...current } : {}
    mine.add(copy)
    holder[key] = copy
    return copy
  }
  /** The entries an op addresses. `create` false: null when they are not there. */
  const entriesFor = (map: TtsEntryMap, lane: string | undefined, create: boolean): Record<string, unknown> | null => {
    if (map !== TTS_LANE_ENTRY_MAP) {
      return create || isPlainObject(next[map]) ? ownObject(next, map) : null
    }
    const tag = lane ?? ''
    if (!safeKey(tag)) return null
    const lanes = next[map]
    if (!create && !(isPlainObject(lanes) && isPlainObject(lanes[tag]))) return null
    return ownObject(ownObject(next, map), tag)
  }
  const has = (object: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(object, key)

  for (const op of ops) {
    switch (op.op) {
      case 'voice.put': {
        const id = carriableVoiceId(op.voice)
        if (id === null) break
        const voices = ownVoices()
        const at = voices.findIndex((voice) => carriableVoiceId(voice) === id)
        if (at < 0) {
          voices.push(op.voice)
          break
        }
        voices[at] = op.voice
        for (let i = voices.length - 1; i > at; i--) {
          if (carriableVoiceId(voices[i]) === id) voices.splice(i, 1)
        }
        break
      }
      case 'voice.delete': {
        if (!voicesOf(next).some((voice) => carriableVoiceId(voice) === op.id)) break
        const voices = ownVoices()
        for (let i = voices.length - 1; i >= 0; i--) {
          if (carriableVoiceId(voices[i]) === op.id) voices.splice(i, 1)
        }
        break
      }
      case 'voices.order': {
        if (voicesOf(next).length === 0) break
        const voices = ownVoices()
        const rank = new Map(op.ids.map((id, index) => [id, index]))
        // Only the first voice of an id is named by it; a second one with the
        // same id stays among the rest, as its row does.
        const named: { voice: unknown; rank: number }[] = []
        const rest: unknown[] = []
        const taken = new Set<string>()
        for (const voice of voices) {
          const id = carriableVoiceId(voice)
          const at = id === null || taken.has(id) ? undefined : rank.get(id)
          if (id === null || at === undefined) {
            rest.push(voice)
            continue
          }
          taken.add(id)
          named.push({ voice, rank: at })
        }
        named.sort((a, b) => a.rank - b.rank)
        voices.length = 0
        for (const entry of named) voices.push(entry.voice)
        for (const voice of rest) voices.push(voice)
        break
      }
      case 'entry.put': {
        if (!safeKey(op.key)) break
        const entries = entriesFor(op.map, op.lane, true)
        if (entries) entries[op.key] = op.value
        break
      }
      case 'entry.delete': {
        const entries = entriesFor(op.map, op.lane, false)
        if (entries && has(entries, op.key)) delete entries[op.key]
        break
      }
      case 'doc.set': {
        if (!safeKey(op.key)) break
        if (op.sub === undefined) next[op.key] = op.value
        else if (safeKey(op.sub)) ownObject(next, op.key)[op.sub] = op.value
        break
      }
      case 'doc.unset': {
        if (op.sub === undefined) {
          if (has(next, op.key)) delete next[op.key]
          break
        }
        const current = next[op.key]
        if (isPlainObject(current) && has(current, op.sub)) delete ownObject(next, op.key)[op.sub]
        break
      }
    }
  }
  return next
}

function diffEntries(
  out: TtsOp[],
  map: TtsEntryMap,
  lane: string | undefined,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): void {
  if (before === after) return
  const scope = lane === undefined ? {} : { lane }
  const was = before ?? {}
  const now = after ?? {}
  for (const key of Object.keys(was)) {
    if (!Object.prototype.hasOwnProperty.call(now, key)) out.push({ op: 'entry.delete', map, ...scope, key })
  }
  for (const [key, value] of Object.entries(now)) {
    if (Object.prototype.hasOwnProperty.call(was, key) && sameJson(was[key], value)) continue
    out.push({ op: 'entry.put', map, ...scope, key, value })
  }
}

/**
 * The ops that turn `before` into `after`: what ONE edit changed, and nothing
 * else. This is what makes a rename a one-voice write.
 *
 * An entry that cannot be an op (a malformed value, an over-long key) is left
 * out: it could not be stored as a row either, and the whole-document save is
 * still there for a client that has to send one.
 */
export function diffTtsSettings(before: unknown, after: unknown): TtsOp[] {
  const was = isPlainObject(before) ? before : {}
  const now = isPlainObject(after) ? after : {}
  const ops: TtsOp[] = []

  // The library. Deleted voices first, then each new or changed voice.
  const wasVoices = voicesOf(was)
  const nowVoices = voicesOf(now)
  if (wasVoices !== nowVoices) {
    const wasById = new Map<string, unknown>()
    for (const voice of wasVoices) {
      const id = carriableVoiceId(voice)
      if (id !== null && !wasById.has(id)) wasById.set(id, voice)
    }
    const nowIds: string[] = []
    const seen = new Set<string>()
    for (const voice of nowVoices) {
      const id = carriableVoiceId(voice)
      if (id === null || seen.has(id)) continue
      seen.add(id)
      nowIds.push(id)
    }
    for (const id of wasById.keys()) if (!seen.has(id)) ops.push({ op: 'voice.delete', id })
    // One put per id, for the first voice that has it. A second voice with
    // the same id cannot be named by an op; `ttsOpsCover` then says so and the
    // caller saves the whole value instead.
    const put = new Set<string>()
    for (const voice of nowVoices) {
      const id = carriableVoiceId(voice)
      if (id === null || put.has(id)) continue
      put.add(id)
      if (wasById.has(id) && sameJson(wasById.get(id), voice)) continue
      ops.push({ op: 'voice.put', voice: voice as Record<string, unknown> })
    }
    // The order those ops alone would give: the survivors as they were, then
    // the new voices as they come. Only a real reorder needs saying.
    const expected = [...wasById.keys()].filter((id) => seen.has(id))
    for (const id of nowIds) if (!wasById.has(id)) expected.push(id)
    if (!sameJson(expected, nowIds)) ops.push({ op: 'voices.order', ids: nowIds })
  }

  for (const map of TTS_ENTRY_MAPS) {
    const wasMap = isPlainObject(was[map]) ? (was[map] as Record<string, unknown>) : null
    const nowMap = isPlainObject(now[map]) ? (now[map] as Record<string, unknown>) : null
    if (wasMap === nowMap) continue
    if (map !== TTS_LANE_ENTRY_MAP) {
      diffEntries(ops, map, undefined, wasMap, nowMap)
      continue
    }
    const tags = new Set([...Object.keys(wasMap ?? {}), ...Object.keys(nowMap ?? {})])
    for (const tag of tags) {
      const wasLane = wasMap && isPlainObject(wasMap[tag]) ? (wasMap[tag] as Record<string, unknown>) : null
      const nowLane = nowMap && isPlainObject(nowMap[tag]) ? (nowMap[tag] as Record<string, unknown>) : null
      diffEntries(ops, map, tag, wasLane, nowLane)
    }
  }

  // The parts that stay in the document.
  const docKeys = new Set([...Object.keys(was), ...Object.keys(now)])
  for (const key of docKeys) {
    if (DOC_KEYS_REFUSED.has(key)) continue
    const a = was[key]
    const b = now[key]
    if (a === b || sameJson(a, b)) continue
    if (key === TTS_DOC_KEY_WITH_SUBKEYS && isPlainObject(a) && isPlainObject(b)) {
      for (const sub of Object.keys(a)) {
        if (!Object.prototype.hasOwnProperty.call(b, sub)) ops.push({ op: 'doc.unset', key, sub })
      }
      for (const [sub, value] of Object.entries(b)) {
        if (Object.prototype.hasOwnProperty.call(a, sub) && sameJson(a[sub], value)) continue
        ops.push({ op: 'doc.set', key, sub, value })
      }
      continue
    }
    if (b === undefined) ops.push({ op: 'doc.unset', key })
    else ops.push({ op: 'doc.set', key, value: b })
  }

  return ops.filter((op) => ttsOpProblem(op) === null)
}

/** Equal as data: arrays in order, objects whatever the order of their keys. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false
    return true
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false
  // A key whose value is `undefined` is not in the JSON, so it is not data.
  const keys = Object.keys(a).filter((key) => a[key] !== undefined)
  if (keys.length !== Object.keys(b).filter((key) => b[key] !== undefined).length) return false
  for (const key of keys) {
    if (b[key] === undefined || !sameData(a[key], b[key])) return false
  }
  return true
}

/**
 * Do `ops` say everything that changed between `before` and `after`?
 *
 * Almost every edit is covered by its `diffTtsSettings`. The ones that are not
 * are the ones no op can name: an entry or a voice that cannot be a row, a
 * second voice sharing an id, a map that was added or removed while empty. A
 * client checks this before it sends ops, and saves the whole value when the
 * answer is no, so an edit is never sent as less than it was.
 *
 * The Gemini key is left out on both sides: it is device-local and is never
 * sent either way.
 */
export function ttsOpsCover(before: unknown, after: unknown, ops: readonly TtsOp[]): boolean {
  const synced = (tts: Record<string, unknown>): Record<string, unknown> =>
    fromEntries(Object.entries(tts).filter(([key]) => key !== 'apiKey'))
  return sameData(synced(applyTtsOps(before, ops)), synced(isPlainObject(after) ? after : {}))
}
