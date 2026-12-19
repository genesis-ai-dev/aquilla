import { ArrowLeftRight, BookMarked, FileSearch, Shapes, UsersRound, type LucideIcon } from "lucide-react"
import { useT } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import type { RightRailPanel } from "@/lib/editor/right-rail-panels"
import { cn } from "@/lib/utils"

const TAB: Record<
  RightRailPanel,
  { icon: LucideIcon; label: MessageKey; testId: string }
> = {
  parallels: {
    icon: ArrowLeftRight,
    label: "parallels.title",
    testId: "parallels-edge-tab",
  },
  bibles: {
    icon: BookMarked,
    label: "editor.bibles.edgeTab",
    testId: "bibles-edge-tab",
  },
  resources: {
    icon: Shapes,
    label: "editor.resources.edgeTab",
    testId: "resources-edge-tab",
  },
  people: {
    icon: UsersRound,
    label: "bibleData.whosWho.panel.edgeTab",
    testId: "whos-who-edge-tab",
  },
  preview: {
    icon: FileSearch,
    label: "common.preview",
    testId: "document-preview-edge-tab",
  },
}

interface ScriptureSideRailProps {
  tabs: RightRailPanel[]
  openPanel: RightRailPanel | null
  /** Clicking the open panel's button closes it; any other button opens that panel. */
  onSelect: (panel: RightRailPanel | null) => void
}

/** One slim rail of buttons that switches between the scripture side panels.
 *  `pt-10` matches the chapter row (`min-h-10`) so the first tab sits on the
 *  Source / Target rule. It stays put — it does not track that row. */
export function ScriptureSideRail({ tabs, openPanel, onSelect }: ScriptureSideRailProps) {
  const t = useT()
  return (
    <div className="hidden h-full w-9 shrink-0 flex-col items-center border-s bg-background pt-10 sm:flex">
      {tabs.map((tab) => {
        const { icon: Icon, label, testId } = TAB[tab]
        const active = tab === openPanel
        // Each button's word names it: no hover (AQU-2260).
        return (
          <button
            key={tab}
            type="button"
            onClick={() => onSelect(active ? null : tab)}
            aria-label={t(label)}
            aria-pressed={active}
            data-testid={testId}
            className={cn(
              // The rail is wider than the button. The pseudo fills that gutter
              // so the accent stays while the pointer is in the side padding.
              "relative flex w-8 flex-col items-center gap-1.5 rounded-md py-1 text-muted-foreground hover:bg-accent hover:text-foreground before:absolute before:inset-y-0 before:-inset-x-0.5 before:content-['']",
              active && "bg-accent text-foreground",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span className="text-sm font-semibold tracking-wide [writing-mode:vertical-rl]">
              {t(label)}
            </span>
          </button>
        )
      })}
    </div>
  )
}
