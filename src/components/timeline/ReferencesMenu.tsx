// The References button: a link icon beside History in the editor's top bar,
// opening the open file's reference cards (with their Check menu) in a
// dropdown. Question 279 (Sam, Dec 10): not a panel, because a panel only
// exists in the Media view; the button is in the same place in every view and
// only shows when the open file is joined to another. The link mark in the
// files list opens the same dropdown, anchored at the mark.

/* eslint-disable react-refresh/only-export-components -- the button and the context the files list opens it through belong together */
import { createContext, useContext, type ReactNode } from "react"
import { Link2 } from "lucide-react"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { AppTooltip } from "@/components/ui/tooltip"
import { useStableCallback } from "@/hooks/useStableCallback"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"
import { ReferencesPanel, type ReferencesPanelProps } from "./ReferencesPanel"

/** Where the dropdown is open: closed, at the top bar's button (anchor null),
 *  or at a link mark in the files list. */
export interface ReferencesMenuState {
  open: boolean
  anchor: Element | null
}

export const CLOSED_REFERENCES_MENU: ReferencesMenuState = { open: false, anchor: null }

/** The dropdown, for the file it was opened on. */
export type FileReferencesMenuState = ReferencesMenuState & { fileId: string | null }

export const CLOSED_FILE_REFERENCES_MENU: FileReferencesMenuState = { ...CLOSED_REFERENCES_MENU, fileId: null }

/**
 * The dropdown once the open file or its references have moved: closed when
 * another file is open than the one it was opened on, or when the open file
 * is no longer joined (its button is gone). Otherwise unchanged (same object).
 */
export function referencesMenuFor(
  menu: FileReferencesMenuState,
  activeFileId: string | null,
  joined: boolean,
): FileReferencesMenuState {
  return menu.open && (menu.fileId !== activeFileId || !joined) ? CLOSED_FILE_REFERENCES_MENU : menu
}

type OpenReferencesMenu = (fileId: string, anchor: Element) => void

const ReferencesMenuContext = createContext<OpenReferencesMenu | null>(null)

/**
 * The files list opens the dropdown through this: for `fileId` (opening that
 * file first when it is not the open one), anchored at the mark clicked.
 *
 * Every file row reads the context, and a changed context value re-renders its
 * readers whatever `FileRowSlot`'s memo says. The workspace builds `onOpen` in
 * its render, so it is held stable here (AQU-2655).
 */
export function ReferencesMenuProvider({ onOpen, children }: { onOpen: OpenReferencesMenu; children: ReactNode }) {
  const open = useStableCallback(onOpen)
  return <ReferencesMenuContext.Provider value={open}>{children}</ReferencesMenuContext.Provider>
}

export function useOpenReferencesMenu() {
  return useContext(ReferencesMenuContext)
}

export function ReferencesButton({
  panel,
  state,
  onStateChange,
}: {
  panel: ReferencesPanelProps
  state: ReferencesMenuState
  onStateChange(next: ReferencesMenuState): void
}) {
  const t = useT()
  return (
    <Popover
      open={state.open}
      onOpenChange={(open) => onStateChange({ open, anchor: open ? null : state.anchor })}
    >
      <AppTooltip content={t("editor.references.title")}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={t("editor.references.title")}
              data-testid="references-menu-trigger"
              className={cn(
                // History's own square, so the two read as a pair.
                "flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                state.open && state.anchor === null && "bg-accent text-foreground",
              )}
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>
          }
        />
      </AppTooltip>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={6}
        {...(state.anchor ? { anchor: state.anchor } : {})}
        className="flex max-h-[min(560px,calc(100vh-6rem))] w-[420px] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0"
        data-testid="references-menu"
      >
        <h3 className="shrink-0 px-3 pt-3 text-xs text-muted-foreground">{t("editor.references.title")}</h3>
        <ReferencesPanel {...panel} />
      </PopoverContent>
    </Popover>
  )
}
