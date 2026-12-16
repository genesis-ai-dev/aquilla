// Experimental feature-flag registry.
//
// `ProjectRecord.experimentalFlags` (src/lib/parsers/types.ts) forward-references
// this module: keys stored on the project record are defined here; unknown keys
// are ignored on read, and a project without the field falls back to each
// flag's registry default. Flags are DEVICE-LOCAL by design — they live on the
// IDB project record, never in ProjectWideSettings, so enabling an experiment
// on one machine never changes a collaborator's app.

import type { ProjectRecord } from "@/lib/parsers/types"
import type { MessageKey } from "@/lib/i18n/messages/en"

export interface FeatureFlagDefinition {
  /** Typed key for the short user-facing name shown next to the settings toggle. */
  labelKey: MessageKey
  /** Typed key for the plain-language explanation shown below the toggle. */
  descriptionKey: MessageKey
  /** Value used when the project record has no stored entry for the key. */
  default: boolean
  /**
   * AQU-1246: this key is READ-ONLY — still honoured for projects that stored
   * it, never offered as a toggle. `ExperimentalFlagsSection` skips legacy
   * entries, so nobody can newly switch one on from this device-local
   * registry; the replacement gate lives elsewhere (see `isAutopilotVisible`).
   */
  legacy?: boolean
}

export const FLAGS: Record<string, FeatureFlagDefinition> = {
  communityChecking: {
    labelKey: "projectSettings.checking.flagLabel",
    descriptionKey: "projectSettings.checking.flagDescription",
    default: false,
  },
  publishedBibles: {
    labelKey: "projectSettings.published.flagLabel",
    descriptionKey: "projectSettings.published.flagDescription",
    default: false,
  },
  contextualTranslation: {
    labelKey: "autopilot.settings.controlsLabel",
    descriptionKey: "autopilot.settings.controlsDescription",
    // AQU-1246 — LEGACY / GRANDFATHER ONLY. This device-local switch used to be
    // the whole gate, which is the bug: any member of any project could reveal
    // an experimental surface with one click, and the choice never left their
    // browser. The gate that governs visibility now is the project-wide,
    // server-stored `autopilotEnabled` setting, writable only at
    // project_lead(500)+ and enforced by auth-worker. This entry survives so a
    // device that already stored `true` keeps its Autopilot exactly as it was —
    // no run is stranded, nothing disappears mid-flight — but it is no longer
    // rendered as a toggle, so it cannot spread to anyone new.
    // AQU-1103 — DEFAULT OFF, for everyone. Autopilot was always intended to be
    // opt-in, and shipping it default-on put its surfaces in front of every
    // project in production: the overview panel reporting "Needs attention" on
    // work nobody asked it to do. Discoverability was the argument for ON (the
    // flag gates whether the play button is visible, and a run costs nothing
    // until someone clicks it) — but an unrequested status claim on a PM's
    // overview is not discovery, and an experiment that turns itself on for
    // people who never opted in is the wrong default whatever it costs.
    //
    // This is the ONLY thing that enables Autopilot for a project that has
    // never stored a value: flags are device-local (see the module header) and
    // nothing server-side auto-enables a project — the auth-worker cron only
    // resumes runs that a person already started. So flipping this line turns
    // the surfaces off everywhere except where someone explicitly switched
    // them on in Project settings → Experimental, whose stored `true` still
    // wins (isFlagEnabled prefers the stored value over the default).
    default: false,
    legacy: true,
  },
  agentModes: {
    labelKey: "agent.mode.flagLabel",
    descriptionKey: "agent.mode.flagDescription",
    // Default ON for the same reason as contextualTranslation: this gates
    // DISCOVERY of the autonomy control, not autonomy itself. The stored mode
    // is all-off until a human moves a switch, so a visible control costs
    // nothing — while a hidden one would leave the react loop and the
    // next-passage button findable only by someone who already knew.
    default: true,
  },
  harmonizer: {
    labelKey: "harmonizer.flagLabel",
    descriptionKey: "harmonizer.flagDescription",
    // Off until checked against real passages: it asks Jev about every passage
    // where a quotation is left open, and its suggestions sit beside smart
    // edits in the editor (it rides the same passage request, so it also needs
    // smart edits on for the project — see `isSmartEditsEnabled`).
    default: false,
  },
  smartEditsLlm: {
    labelKey: "smartEdits.llmFlagLabel",
    descriptionKey: "smartEdits.llmFlagDescription",
    // Opt-in by design: an LLM suggestion spends real credits, so it is only
    // ever offered to someone who switched this on.
    default: false,
  },
  bibleData: {
    labelKey: "bibleData.experiment.label",
    descriptionKey: "bibleData.experiment.description",
    // AQU-1685: off until someone opts in on their device. Every Bible data
    // surface (the enrichment rows in the Bible data card, Voices, Who's Who,
    // the Context tab, Bible data checks) reads it through
    // src/lib/bible-data/experiment.ts, and shows only while a Bible is open.
    default: false,
  },
}

/**
 * AQU-1246: the project-wide, server-stored key that governs whether the
 * Autopilot surface exists for a project at all. Lives in
 * `ProjectWideSettings` (src/lib/sync/project-settings.ts) so an owner or lead
 * opts the whole project in once, for every member and every device, and so
 * the gate can be flipped without a client deploy.
 */
export const AUTOPILOT_SETTING_KEY = "autopilotEnabled"

/**
 * Should ANY Autopilot surface render for this project — the run pill, the
 * lane draft plumbing, the PM overview panel?
 *
 * Absent both signals the answer is no, and "no" means *absent*, not
 * "present but disabled": an experiment nobody opted into should not be
 * discoverable, and a status claim about work nobody asked for is not
 * discovery (the AQU-1103 argument, carried forward).
 *
 * Two ways to be in:
 *   1. `autopilotEnabled === true` — the project-wide opt-in an owner/lead
 *      made in Project settings → Experimental. Server-stored, server-gated.
 *   2. The legacy device-local flag, stored `true` before AQU-1246 moved the
 *      gate. Honoured so an already-running autopilot is never stranded and
 *      the people using it do not lose the UI out from under them.
 */
export function isAutopilotVisible(
  project: Pick<ProjectRecord, "autopilotEnabled" | "experimentalFlags">,
): boolean {
  if (project.autopilotEnabled === true) return true
  return isFlagEnabled(project, "contextualTranslation")
}

/**
 * Smart edits are a PROJECT-WIDE setting, on unless a maintainer turned them
 * off (`ProjectWideSettings.smartEditsEnabled`, stored with the project's other
 * shared settings). They were a device-local flag in the registry above, which
 * meant the suggestions a team had earned with its own corrections showed only
 * to whoever found the switch, one browser at a time.
 */
export function isSmartEditsEnabled(project: Pick<ProjectRecord, "smartEditsEnabled">): boolean {
  return project.smartEditsEnabled !== false
}

/**
 * Read a flag for a project. Unknown keys always read as `false` (they are
 * ignored — a stored value for a key the registry no longer defines has no
 * effect). A known key absent from the record reads as its registry default.
 */
export function isFlagEnabled(
  project: Pick<ProjectRecord, "experimentalFlags">,
  key: string,
): boolean {
  const def = FLAGS[key]
  if (!def) return false
  const stored = project.experimentalFlags?.[key]
  return typeof stored === "boolean" ? stored : def.default
}
