import { useCallback, useState } from "react"
import {
  HelpCircle,
  ExternalLink,
  Mail,
  BookOpen,
  GraduationCap,
  Map,
  MessageSquarePlus,
  ChevronDown,
  Home,
} from "lucide-react"
import { Discord } from "@/components/icons/Discord"
import { cn } from "@/lib/utils"
import { useProductTourContext } from "@/context/ProductTourContext"
import { ReportProblemDialog } from "@/components/ReportProblemButton/ReportProblemDialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useT } from "@/lib/i18n/I18nProvider"

// Configured at build time with sane defaults so help links always work.
const DOCS_URL =
  (import.meta.env.VITE_DOCS_URL as string | undefined)?.trim() ||
  "https://help.aquilla.app"
const DISCORD_URL =
  (import.meta.env.VITE_DISCORD_INVITE_URL as string | undefined)?.trim() ||
  "https://discord.gg/T2EndwXe4W"
const SUPPORT_EMAIL =
  (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined)?.trim() ||
  "support@aquilla.app"

/** Match NavHistoryControls recent-item row height (px-2 py-1.5, gap-2). */
const HELP_ITEM_CLASS = "gap-2 px-2 py-1.5 text-sm"

interface HelpMenuProps {
  /** Icon-only trigger for the collapsed dock rail. */
  compact?: boolean
  /** Org-level tour entry; hidden in the project editor dock. */
  showTour?: boolean
}

/**
 * Global help + community affordance. Docs, community, contact, and feedback
 * live here so the left rail stays uncluttered.
 *
 * AQU-1548: feedback is reachable only from this menu again. AQU-1028 had
 * promoted it to a labelled footer button because testers did not find
 * "Report" in here; the menu item is now labelled "Feedback" and carries that
 * button's message-plus icon, so the one surviving entry point is the one
 * people were looking for. The item kept its position (last) — it is a rename,
 * not a second way to open the same dialog.
 */
export function HelpMenu({ compact = false, showTour = true }: HelpMenuProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const { openTour } = useProductTourContext()

  const handleTour = useCallback(() => {
    setOpen(false)
    openTour()
  }, [openTour])

  const handleFeedback = useCallback(() => {
    setOpen(false)
    setReportOpen(true)
  }, [])

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={t("nav.help.menuLabel")}
              className={cn(
                // Same rest wash as settings NavRow; open fill stays full accent.
                "flex items-center gap-2 rounded-md text-sm font-normal text-muted-foreground hover:bg-accent/40 hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground",
                compact ? "size-8 justify-center" : "w-full px-2 py-1.5",
              )}
            />
          }
        >
          <HelpCircle className="size-4 shrink-0" aria-hidden />
          {!compact && (
            <>
              {t("nav.help.menuLabel")}
              {/* AQU-699: advertise that the trigger expands, so the Tour housed
                  inside it stays discoverable. Omitted when collapsed to an icon. */}
              <ChevronDown
                className="ms-auto size-4 opacity-50"
                aria-hidden
              />
            </>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className={cn("rounded-lg text-sm", compact ? "w-56" : "w-(--anchor-width)")}
          side="top"
          align="start"
          sideOffset={4}
        >
          <DropdownMenuGroup>
            {showTour ? (
              <DropdownMenuItem onClick={handleTour} className={HELP_ITEM_CLASS}>
                <Map />
                {t("nav.help.tour")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              className={HELP_ITEM_CLASS}
              render={
                // Hard <a>: /homepage is the separate marketing entry point.
                <a
                  href="/homepage"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpen(false)}
                />
              }
            >
              <Home />
              {t("workspace.helpMenu.homepage")}
              <ExternalLink className="ml-auto opacity-60" />
            </DropdownMenuItem>
            <DropdownMenuItem
              className={HELP_ITEM_CLASS}
              render={
                // Hard <a>: /courses/ is served by the standalone aquilla-courses Worker.
                <a href="/courses/" onClick={() => setOpen(false)} />
              }
            >
              <GraduationCap />
              {t("nav.help.courses")}
            </DropdownMenuItem>
            <DropdownMenuItem
              className={HELP_ITEM_CLASS}
              render={
                <a
                  href={DOCS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpen(false)}
                />
              }
            >
              <BookOpen />
              {t("nav.help.docs")}
              <ExternalLink className="ms-auto opacity-60" />
            </DropdownMenuItem>
            <DropdownMenuItem
              className={HELP_ITEM_CLASS}
              render={
                <a
                  href={DISCORD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpen(false)}
                />
              }
            >
              <Discord className="size-4 shrink-0" />
              {t("nav.help.discord")}
              <ExternalLink className="ms-auto opacity-60" />
            </DropdownMenuItem>
            <DropdownMenuItem
              className={HELP_ITEM_CLASS}
              render={
                <a href={`mailto:${SUPPORT_EMAIL}`} onClick={() => setOpen(false)} />
              }
            >
              <Mail />
              {t("nav.help.contactSupport")}
              <ExternalLink className="ms-auto opacity-60" />
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleFeedback} className={HELP_ITEM_CLASS}>
              <MessageSquarePlus />
              {t("nav.feedback.buttonLabel")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ReportProblemDialog open={reportOpen} onOpenChange={setReportOpen} />
    </>
  )
}
