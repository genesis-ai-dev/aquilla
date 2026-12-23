/**
 * The headline on a card that asks a person to approve the agent's changes
 * (AQU-3025). The server also writes one, in English and with raw event names,
 * for the model to read; people get this one, built from the same structured
 * counts, in their own language.
 */

import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import type { AgentProposal } from "./protocol"
import type { ChangesetApprovalSummary } from "./changeset-api"

const KIND_KEYS: Record<string, MessageKey> = {
  "target.cell.commit": "agent.headline.targetEdit",
  "source.cell.create": "agent.headline.sourceCreate",
  "target.cell.create": "agent.headline.targetCreate",
  "comment.create": "agent.headline.commentCreate",
  "comment.edit": "agent.headline.commentEdit",
  "comment.delete": "agent.headline.commentDelete",
  "comment.resolve": "agent.headline.commentResolve",
  "cell.waive": "agent.headline.cellWaive",
  "cell.unwaive": "agent.headline.cellUnwaive",
  "cell.validate": "agent.headline.validate",
  "cell.unvalidate": "agent.headline.cellUnvalidate",
  "cell.backtranslation.set": "agent.headline.backtranslationSet",
  "target.cell.repin": "agent.headline.targetRepin",
  "file.rename": "agent.headline.fileRename",
  "file.delete": "agent.headline.fileDelete",
  "file.restore": "agent.headline.fileRestore",
  "assignment.create": "agent.headline.assignmentCreate",
  "assignment.reassign": "agent.headline.assignmentReassign",
  "assignment.unassign": "agent.headline.assignmentUnassign",
  "term.create": "agent.headline.termCreate",
  "term.update": "agent.headline.termUpdate",
  "term.delete": "agent.headline.termDelete",
  "term.approve": "agent.headline.termApprove",
  "term.reject": "agent.headline.termReject",
}

/** "Change 12 translations · GEN 1:1 – GEN 1:12 · Genesis" */
export function proposalHeadline(t: TFunction, proposal: Pick<AgentProposal, "events">): string {
  const counts = new Map<MessageKey, number>()
  for (const { kind } of proposal.events) {
    const key = KIND_KEYS[kind] ?? "agent.headline.other"
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const refs = proposal.events.flatMap((ev) => ev.display.canonicalRef || [])
  const files = new Set(proposal.events.flatMap((ev) => ev.display.fileName || []))
  const first = refs[0]
  const last = refs[refs.length - 1]
  return [
    ...[...counts].map(([key, count]) => t(key, { count })),
    ...(first ? [first === last ? first : t("agent.headline.refRange", { first, last })] : []),
    ...files,
  ].join(" · ")
}

const COUNT_KEYS: Record<string, MessageKey> = {
  filesCreated: "agent.headline.filesCreated",
  translationsAdded: "agent.headline.translationsAdded",
  translationsModified: "agent.headline.targetEdit",
  sourceCellsAdded: "agent.headline.sourceCreate",
  targetVariantsAdded: "agent.headline.variantsAdded",
  mediaLinked: "agent.headline.mediaLinked",
}

/** Summary fields that add no effect of their own to the headline. */
const SILENT_FIELDS = new Set(["warnings", "testimony", "artifactLinked"])

/**
 * Null when the summary has not loaded, or holds an effect this has no words
 * for: the card then shows the server's line, because a headline that leaves
 * out part of what is being approved is worse than an English one.
 */
export function changesetHeadline(
  t: TFunction,
  summary: ChangesetApprovalSummary | null | undefined,
): string | null {
  const parts: string[] = []
  for (const [field, value] of Object.entries(summary ?? {})) {
    if (value == null || SILENT_FIELDS.has(field)) continue
    if (COUNT_KEYS[field] && typeof value === "number") {
      if (value > 0) parts.push(t(COUNT_KEYS[field], { count: value }))
    } else if (field === "settingsChanges") {
      const count = Object.keys(value).length
      if (count > 0) parts.push(t("agent.headline.settingsChanged", { count }))
    } else if (field === "events" && Array.isArray(value)) {
      for (const { kind, count, label } of summary?.events ?? []) {
        if (count <= 0) continue
        if (KIND_KEYS[kind]) parts.push(t(KIND_KEYS[kind], { count }))
        else if (label) parts.push(label)
        else return null
      }
    } else {
      return null
    }
  }
  return parts.length > 0 ? parts.join(" · ") : null
}
