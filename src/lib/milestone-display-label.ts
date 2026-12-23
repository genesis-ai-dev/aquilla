// The importer stores the names it makes up ("Story 3", "Part 2", "Untimed") in
// English. This translates them on screen. A name that came from the file, or
// that a person gave, is returned as it is.

import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { ImportMilestone } from "../../shared/import-contract"

export function milestoneDisplayLabel(
  milestone: Pick<ImportMilestone, "key" | "kind" | "label">,
  t: TFunction,
): string {
  const { key, kind, label } = milestone
  if (key === "section:start" && label === "Start") return t("editor.milestone.vocab.startLabel")
  if (key === "time:untimed") return t("editor.timeline.laneUntimed")
  if (kind === "story") {
    const number = /^Story (\d+)$/.exec(label)?.[1]
    if (number) return t("editor.milestone.label.story", { number })
  }
  if (kind === "part") {
    const number = /^Part (\d+)$/.exec(label)?.[1]
    if (number) return t("editor.milestone.label.part", { number })
  }
  if (kind === "slide") {
    const match = /^Slide (\d+)(?:: (.+))?$/.exec(label)
    if (match) {
      const [, number, title] = match
      return title
        ? t("editor.milestone.label.slideTitled", { number, title })
        : t("editor.milestone.label.slide", { number })
    }
  }
  return label
}
