import type { Editor as TiptapEditor } from "@tiptap/react"
import { Type } from "lucide-react"
import { FormattingMarkButtons } from "@/components/FormattingBubbleToolbar"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { AppTooltip } from "@/components/ui/tooltip"
import { useT } from "@/lib/i18n/I18nProvider"

interface CellFormattingMenuProps {
  /**
   * Resolves the focused cell's live TipTap instance. Read only while the menu
   * is open, so the rail never has to hold the editor in state (and nothing
   * here re-renders the row as the translator types).
   */
  getEditor: () => TiptapEditor | null
  /**
   * The cell is an IDML (InDesign) slot document, whose formatting is carried
   * by style segments rather than inline marks. The menu then explains that
   * instead of offering buttons that could not apply.
   */
  styleSegmentsOnly?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Keeps the caret and selection while a button inside the menu is pressed. */
const keepCaret = (event: React.MouseEvent) => event.preventDefault()

/**
 * AQU-2874: the formatting entry point for a focused cell.
 *
 * Bold and Italic used to exist only inside the selection bubble, so a
 * translator who never thought to select text had no way to find them — and in
 * an IDML file the bubble is not mounted at all, which reads as "formatting is
 * broken in this project". This rail button is the always-visible way in: with
 * a selection its buttons mark the selection, at a collapsed caret they set the
 * mark for what is typed next, and for an IDML cell it says in words where that
 * file's formatting actually lives.
 *
 * "Closed is unmounted" (decision 0013): nothing inside subscribes to the
 * editor until the menu is opened, so this adds no per-keystroke render.
 */
export function CellFormattingMenu({
  getEditor,
  styleSegmentsOnly = false,
  open,
  onOpenChange,
}: CellFormattingMenuProps) {
  const t = useT()
  const label = t("editor.format.menu")

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <AppTooltip content={label}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-tooltip={label}
              data-slot="cell-formatting-menu-trigger"
              aria-label={label}
              onClick={(e) => e.stopPropagation()}
              // AQU-2173's rule, for this button: the rail is chrome and must
              // not take the caret off the cell being edited. Without this the
              // browser moves focus here on mouse-down, which drops the
              // selection the mark buttons are about to act on.
              onMouseDown={keepCaret}
              className="text-muted-foreground/70 hover:text-foreground"
            >
              <Type className="h-3.5 w-3.5" />
            </Button>
          }
        />
      </AppTooltip>
      <PopoverContent
        align="end"
        side="bottom"
        data-testid="cell-formatting-menu"
        className={styleSegmentsOnly ? "w-64 p-2.5" : "w-auto flex-row items-center gap-0 p-1"}
        onMouseDown={keepCaret}
        // Same reasoning as the rail's `⋯` overflow: a mouse open must not
        // pull focus out of the editor, or the marks would have no selection
        // to land on. A keyboard open still focuses the first button.
        initialFocus={(openType) => openType === "keyboard"}
      >
        {styleSegmentsOnly
          ? (
            <p className="text-[11px] leading-snug text-muted-foreground">
              {t("editor.format.styleSegmentsOnly", {
                option: t("editor.view.visibleStyleSegments"),
              })}
            </p>
          )
          : <CellFormattingMarks getEditor={getEditor} />}
      </PopoverContent>
    </Popover>
  )
}

/**
 * Resolves the editor at open time. Split out so the mark buttons' editor
 * subscription lives in a component that only ever mounts with a real editor.
 */
function CellFormattingMarks({ getEditor }: { getEditor: () => TiptapEditor | null }) {
  const t = useT()
  const editor = getEditor()
  if (!editor || editor.isDestroyed) {
    return (
      <p className="px-1 text-[11px] leading-snug text-muted-foreground">
        {t("editor.format.unavailable")}
      </p>
    )
  }
  return <FormattingMarkButtons editor={editor} />
}
