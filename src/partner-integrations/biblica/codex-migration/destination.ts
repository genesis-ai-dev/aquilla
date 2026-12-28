/**
 * Where a migrated study Bible lands: a new Aquilla project of its own.
 *
 * The general Codex migration pipeline already has a project for each of
 * these Codex repositories, holding the cells as Codex cut them. This
 * migration writes different cells for the same files, so it never goes into
 * one of those. It makes a project named for the language — "French BSB",
 * "Arabic BSB", "Hindi BSB" — whose id is derived from the Codex project id
 * under a seed the pipeline does not use.
 *
 * The id is derived rather than minted so that a second run (after an
 * interruption, or to add a file) finds the project the first one made
 * instead of creating another with the same name.
 */

import { v5 as uuidv5 } from "uuid"
import { languagesEqual } from "@/lib/language-normalize"
import { LANGUAGES, NAMED_VARIETY_LANGUAGES, nameForLanguageCode } from "@/lib/languages/catalog"
import { AQUILLA_MIGRATION_NS } from "@/lib/migrate/ids"

const BSB_TARGET_LANGUAGES: Readonly<Record<string, string>> = {
  fr: "French",
  fra: "French",
  fre: "French",
  ar: "Arabic",
  ara: "Arabic",
  arb: "Arabic",
  hi: "Hindi",
  hin: "Hindi",
}

const LANE_LANGUAGE_OVERRIDES: Readonly<Record<string, string>> = {
  en: "English",
  eng: "English",
  ...BSB_TARGET_LANGUAGES,
}

/** "French BSB" for `fra`, or nothing for a language this migration was not written for. */
export function bsbProjectName(targetLanguageTag: string | undefined): string | undefined {
  const primary = targetLanguageTag?.trim().toLowerCase().split(/[-_]/)[0]
  const language = primary ? BSB_TARGET_LANGUAGES[primary] : undefined
  return language ? `${language} BSB` : undefined
}

/**
 * The human-readable language label Aquilla stores on a lane row ("English",
 * "French", "Arabic", "Hindi") so `codeForLanguageLabel` derives its BCP 47
 * code on read and the UI shows a language name rather than a raw 639-3 tag.
 */
export function laneLanguageLabel(tag: string | undefined): string | undefined {
  const trimmed = tag?.trim()
  if (!trimmed) return undefined
  const byCode = nameForLanguageCode(trimmed)
  if (byCode) return byCode
  const primary = trimmed.toLowerCase().split(/[-_]/)[0]
  if (primary && LANE_LANGUAGE_OVERRIDES[primary]) return LANE_LANGUAGE_OVERRIDES[primary]
  const lower = trimmed.toLowerCase()
  const byName =
    NAMED_VARIETY_LANGUAGES.find((entry) => entry.name.toLowerCase() === lower) ??
    LANGUAGES.find((entry) => entry.name.toLowerCase() === lower)
  if (byName) return byName.name
  const normalized = LANGUAGES.find((entry) => languagesEqual(trimmed, entry.name))
  if (normalized) return normalized.name
  return trimmed
}

/**
 * The new project's id. `projectIdFor` in `src/lib/migrate/ids.ts` seeds the
 * pipeline's projects with `gitlab-project:` and `local-project:`; this seed
 * is neither, so the two can never name the same project.
 */
export function bsbProjectId(legacyProjectId: string): string {
  return uuidv5(`biblica-bsb-project:${legacyProjectId}`, AQUILLA_MIGRATION_NS)
}
