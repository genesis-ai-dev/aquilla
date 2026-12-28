// The languages a Codex project records, in the two forms Aquilla stores them.
//
// Codex's metadata.json keeps them either as flat `sourceLanguage` /
// `targetLanguage` objects (older projects) or in a `languages` list marked by
// `projectStatus`; each entry has a code (`tag`, "eng") and the name Codex
// showed (`refName`, "English").
//
//   - The file's declared languages (`files.meta.declaredSourceLanguage` …),
//     import information, take the code, as the migration always wrote them.
//   - The project's lanes take the name, the way a person types it when they
//     create a project in Aquilla ("English", "French"). The editor reads the
//     target language from the lane row, so a migrated project whose lanes were
//     left blank asked "Set target language" although Codex knew it.
//
// Shared by scripts/migrate.ts, scripts/migrate-all.ts and the migrate daemon,
// so all three send the same languages.

export interface CodexProjectLanguages {
  /** Codes, for `MapOptions.sourceLanguage` / `targetLanguage`. */
  sourceTag?: string
  targetTag?: string
  /** Names, for the lane rows (`/migrate/ingest` body `laneLanguages`). */
  laneLanguages?: { source?: string; target?: string }
}

interface CodexLanguageEntry {
  tag?: unknown
  refName?: unknown
  projectStatus?: unknown
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function entryOf(value: unknown): CodexLanguageEntry | undefined {
  return typeof value === "object" && value !== null ? (value as CodexLanguageEntry) : undefined
}

/** Source and target as Codex records them; flat fields win over the list. */
export function codexProjectLanguages(meta: unknown): CodexProjectLanguages {
  const m = entryOf(meta) as Record<string, unknown> | undefined
  const flatSource = entryOf(m?.sourceLanguage)
  const flatTarget = entryOf(m?.targetLanguage)
  let listSource: CodexLanguageEntry | undefined
  let listTarget: CodexLanguageEntry | undefined
  const list = m?.languages
  if (Array.isArray(list)) {
    for (const raw of list) {
      const l = entryOf(raw)
      if (!l || !text(l.tag)) continue
      if (l.projectStatus === "source" && !listSource) listSource = l
      if (l.projectStatus === "target" && !listTarget) listTarget = l
    }
  }
  const source = text(flatSource?.tag) ? flatSource : listSource
  const target = text(flatTarget?.tag) ? flatTarget : listTarget
  const sourceTag = text(source?.tag)
  const targetTag = text(target?.tag)
  // A flat entry with a code and no name borrows the list's name for the same
  // code, so the lane reads "English" rather than "eng".
  const nameOf = (chosen?: CodexLanguageEntry, other?: CodexLanguageEntry) =>
    text(chosen?.refName)
    ?? (other && text(other.tag) === text(chosen?.tag) ? text(other.refName) : undefined)
    ?? text(chosen?.tag)
  const sourceName = nameOf(source, listSource)
  const targetName = nameOf(target, listTarget)
  return {
    ...(sourceTag ? { sourceTag } : {}),
    ...(targetTag ? { targetTag } : {}),
    ...(sourceName || targetName
      ? {
          laneLanguages: {
            ...(sourceName ? { source: sourceName } : {}),
            ...(targetName ? { target: targetName } : {}),
          },
        }
      : {}),
  }
}
