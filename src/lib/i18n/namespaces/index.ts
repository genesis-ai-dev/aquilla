/**
 * Registry of namespace modules (AQU-511 fan-out).
 *
 * `context.ts` and `screenshots.ts` are derived from this list, so a new
 * namespace's context block and surfaces land automatically once it is added
 * here.
 *
 * `messages/en.ts` is the exception and must be edited too: it imports and
 * spreads each module by hand, because reducing over `NAMESPACES` would widen
 * the result to `Record<string, string>` and destroy the `MessageKey` literal
 * union that every `t()` call is checked against. **Adding a namespace therefore
 * means editing two files, not one** — miss `messages/en.ts` and the new keys
 * silently fail to typecheck at their call sites.
 *
 * If you add a namespace that declares a screenshot surface, it also needs a
 * driver in `scripts/i18n-shots/<ns>.ts` registered in that directory's
 * `index.ts`, and a captured PNG from `pnpm i18n:shots`.
 */
import { common } from "./common"
import { nav } from "./nav"
import { error } from "./error"
import { language } from "./language"
import { dialog } from "./dialog"
import { editor } from "./editor"
import { comments } from "./comments"
import { auth } from "./auth"
import { search } from "./search"
import { audio } from "./audio"
import { fileDetails } from "./fileDetails"
import { autopilot } from "./autopilot"
import { org } from "./org"
import { onboarding } from "./onboarding"
import { importExport } from "./importExport"
import { projectSettings } from "./projectSettings"
import { rules } from "./rules"
import { terminology } from "./terminology"
import { agentWorkspace } from "./agentWorkspace"
import { billing } from "./billing"
import { knowledgeBase } from "./knowledgeBase"
import { settings } from "./settings"
import { agent } from "./agent"
import { agentDraftReview } from "./agentDraftReview"
import { workspace } from "./workspace"
import { segmentation } from "./segmentation"
import { smartEdits } from "./smartEdits"
import { langquest } from "./langquest"
import { harmonizer } from "./harmonizer"
import { bibleData } from "./bibleData"
import { extensions } from "./extensions"
import { languageProfile } from "./languageProfile"
import { projectDecisions } from "./projectDecisions"
import { bibleAlignment } from "./bibleAlignment"
import { bibleChecks } from "./bibleChecks"
import { bibleHelps } from "./bibleHelps"
import { bibleParticipants } from "./bibleParticipants"
import { bibleVoices } from "./bibleVoices"
import { transcribe } from "./transcribe"
import { recordingsUpload } from "./recordingsUpload"
import { paratextBridge } from "./paratextBridge"
import { bibleDocument } from "./bibleDocument"
import { documentPreview } from "./documentPreview"
import { parallels } from "./parallels"

export const NAMESPACES = [
  common,
  nav,
  error,
  language,
  dialog,
  editor,
  comments,
  auth,
  search,
  audio,
  fileDetails,
  autopilot,
  org,
  onboarding,
  importExport,
  projectSettings,
  rules,
  terminology,
  agentWorkspace,
  billing,
  knowledgeBase,
  settings,
  agent,
  agentDraftReview,
  workspace,
  segmentation,
  smartEdits,
  langquest,
  harmonizer,
  bibleData,
  extensions,
  languageProfile,
  projectDecisions,
  bibleAlignment,
  bibleChecks,
  bibleHelps,
  bibleParticipants,
  bibleVoices,
  transcribe,
  recordingsUpload,
  paratextBridge,
  bibleDocument,
  documentPreview,
  parallels,
] as const
