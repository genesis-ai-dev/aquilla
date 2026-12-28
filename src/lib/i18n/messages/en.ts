/**
 * English base catalog (AQU-511) — the source of truth for message keys.
 *
 * `MessageKey` is derived from this object, so every `t(key)` call is
 * type-checked and other locales are `Partial` catalogs that fall back here.
 * Keep keys namespaced (`area.thing`) and values English; translated catalogs
 * live alongside in `messages/` and only override the keys they cover.
 *
 * This file is a barrel: the strings themselves are authored one namespace at a
 * time under `../namespaces/`, alongside that namespace's context block and
 * screenshot surfaces. Add a namespace by adding its module to
 * `../namespaces/index.ts` and spreading it here.
 *
 * The modules are imported and spread individually on purpose — reducing over
 * `NAMESPACES` widens the result to `Record<string, MessageValue>`, which
 * destroys the `MessageKey` literal union every `t()` call is checked against.
 *
 * A value is either a plain string or a `plural({ … })` record of CLDR plural
 * category → string; `translate()` selects the category for the active locale.
 */

import { common } from "../namespaces/common"
import { nav } from "../namespaces/nav"
import { error } from "../namespaces/error"
import { language } from "../namespaces/language"
import { dialog } from "../namespaces/dialog"
import { editor } from "../namespaces/editor"
import { comments } from "../namespaces/comments"
import { auth } from "../namespaces/auth"
import { search } from "../namespaces/search"
import { audio } from "../namespaces/audio"
import { fileDetails } from "../namespaces/fileDetails"
import { autopilot } from "../namespaces/autopilot"
import { org } from "../namespaces/org"
import { onboarding } from "../namespaces/onboarding"
import { importExport } from "../namespaces/importExport"
import { projectSettings } from "../namespaces/projectSettings"
import { rules } from "../namespaces/rules"
import { terminology } from "../namespaces/terminology"
import { agentWorkspace } from "../namespaces/agentWorkspace"
import { billing } from "../namespaces/billing"
import { knowledgeBase } from "../namespaces/knowledgeBase"
import { settings } from "../namespaces/settings"
import { agent } from "../namespaces/agent"
import { agentDraftReview } from "../namespaces/agentDraftReview"
import { workspace } from "../namespaces/workspace"
import { segmentation } from "../namespaces/segmentation"
import { smartEdits } from "../namespaces/smartEdits"
import { langquest } from "../namespaces/langquest"
import { harmonizer } from "../namespaces/harmonizer"
import { bibleData } from "../namespaces/bibleData"
import { extensions } from "../namespaces/extensions"
import { languageProfile } from "../namespaces/languageProfile"
import { projectDecisions } from "../namespaces/projectDecisions"
import { bibleAlignment } from "../namespaces/bibleAlignment"
import { bibleChecks } from "../namespaces/bibleChecks"
import { bibleHelps } from "../namespaces/bibleHelps"
import { bibleParticipants } from "../namespaces/bibleParticipants"
import { bibleVoices } from "../namespaces/bibleVoices"
import { transcribe } from "../namespaces/transcribe"
import { recordingsUpload } from "../namespaces/recordingsUpload"
import { paratextBridge } from "../namespaces/paratextBridge"
import { bibleDocument } from "../namespaces/bibleDocument"
import { documentPreview } from "../namespaces/documentPreview"
import { parallels } from "../namespaces/parallels"
import type { MessageValue } from "../plurals"

export const en = {
  ...common.keys,
  ...nav.keys,
  ...error.keys,
  ...language.keys,
  ...dialog.keys,
  ...editor.keys,
  ...comments.keys,
  ...auth.keys,
  ...search.keys,
  ...audio.keys,
  ...fileDetails.keys,
  ...autopilot.keys,
  ...org.keys,
  ...onboarding.keys,
  ...importExport.keys,
  ...projectSettings.keys,
  ...rules.keys,
  ...terminology.keys,
  ...agentWorkspace.keys,
  ...billing.keys,
  ...knowledgeBase.keys,
  ...settings.keys,
  ...agent.keys,
  ...agentDraftReview.keys,
  ...workspace.keys,
  ...segmentation.keys,
  ...smartEdits.keys,
  ...langquest.keys,
  ...harmonizer.keys,
  ...bibleData.keys,
  ...extensions.keys,
  ...languageProfile.keys,
  ...projectDecisions.keys,
  ...bibleAlignment.keys,
  ...bibleChecks.keys,
  ...bibleHelps.keys,
  ...bibleParticipants.keys,
  ...bibleVoices.keys,
  ...transcribe.keys,
  ...recordingsUpload.keys,
  ...paratextBridge.keys,
  ...bibleDocument.keys,
  ...documentPreview.keys,
  ...parallels.keys,
} as const

export type MessageKey = keyof typeof en

/**
 * A translated catalog: any subset of the base keys; missing keys fall back.
 *
 * Values are `MessageValue` rather than `string` so a locale can supply its own
 * plural forms for a count-governed key — Arabic needs six where English wrote
 * two, so the translated value is not always the same shape as a plain string.
 */
export type Catalog = Partial<Record<MessageKey, MessageValue>>
