// Which of a migrated Codex project's lanes take Codex's language names, and
// which are left alone. Shared by /migrate/ingest (sync-worker), so a
// re-migration fills lanes by exactly the rules the one-time repair uses
// (scripts/neon-repair-codex-migration.ts): only a blank lane is filled, and
// never with a name another lane already has. A person's lane name or
// language always wins.
import type { AskedLane } from "../../../db/shared/lanes"
import { laneDisplayName } from "../lanes/lane-display"
import { BLANK_LANE_PLACEHOLDER, SOURCE_LANE_PLACEHOLDER } from "../lanes/backfill-plan"
import type { CodexProjectLanguages } from "./languages"

/** A `lanes` row, as much of it as the decision reads. */
export interface LaneRow {
  id: string
  role: string
  language: string | null
  name: string | null
  legacy_tag: string | null
}

export interface LaneChange {
  lane: "source" | "default target"
  /** "fill" a blank lane, or "create" one the project lacks. */
  action: "fill" | "create"
  language: string
}

export interface LaneRepair {
  /** Asks for `ensureProjectLanes(db, projectId, { lanes })`. Empty: nothing to write. */
  asks: AskedLane[]
  changes: LaneChange[]
  /** Why a lane Codex has a language for was left alone. */
  notes: string[]
}

/**
 * A lane names no language: none typed, and no name other than a placeholder.
 * "None typed" is exactly what the lane upsert in db/shared/lanes.ts fills
 * (NULL or '', and on a target lane its own id or an 8-hex id), so a dry run
 * never reports a fill the write would not make.
 */
export function laneIsBlank(lane: LaneRow): boolean {
  const name = (lane.name ?? "").trim()
  const personName = name && name !== BLANK_LANE_PLACEHOLDER && name !== SOURCE_LANE_PLACEHOLDER ? name : null
  if (personName) return false
  const language = lane.language ?? ""
  if (language === "") return true
  return lane.role === "target" && (language === lane.id || /^[0-9a-f]{8}$/.test(language))
}

/**
 * The lane languages to fill, the way `/migrate/ingest` fills them: the source
 * lane and the `''` default target lane (where every migrated translation
 * lands) take Codex's language names while they are blank. A lane is created
 * only where the migration would have made it and the project has none of its
 * kind: a missing source lane, or a `''` lane when there is no target lane at
 * all (the editor then asks "Set target language").
 */
export function decideLaneRepair(
  lanes: readonly LaneRow[],
  laneLanguages: CodexProjectLanguages["laneLanguages"],
): LaneRepair {
  const asks: AskedLane[] = []
  const changes: LaneChange[] = []
  const notes: string[] = []
  const sourceLanguage = laneLanguages?.source?.trim()
  const targetLanguage = laneLanguages?.target?.trim()

  if (sourceLanguage) {
    const source = lanes.find((l) => l.role === "source")
    if (!source) {
      asks.push({ role: "source", language: sourceLanguage })
      changes.push({ lane: "source", action: "create", language: sourceLanguage })
    } else if (laneIsBlank(source)) {
      asks.push({ role: "source", language: sourceLanguage })
      changes.push({ lane: "source", action: "fill", language: sourceLanguage })
    }
  }

  if (targetLanguage) {
    const targets = lanes.filter((l) => l.role === "target")
    const bridge = targets.find((l) => l.legacy_tag === "")
    const others = targets.filter((l) => l !== bridge)
    const sameName = others.find(
      (l) => laneDisplayName({ role: "target", language: l.language, name: l.name }).trim().toLowerCase()
        === targetLanguage.toLowerCase(),
    )
    if (bridge && !laneIsBlank(bridge)) {
      // Named already: nothing to do, and nothing worth a note.
    } else if (sameName) {
      notes.push(`target "${targetLanguage}" left alone: another lane is already called that`)
    } else if (bridge) {
      asks.push({ role: "target", language: targetLanguage, legacyTag: "" })
      changes.push({ lane: "default target", action: "fill", language: targetLanguage })
    } else if (targets.length === 0) {
      asks.push({ role: "target", language: targetLanguage, legacyTag: "" })
      changes.push({ lane: "default target", action: "create", language: targetLanguage })
    } else {
      notes.push(`target "${targetLanguage}" left alone: the project has target lanes but no default lane`)
    }
  }
  return { asks, changes, notes }
}
