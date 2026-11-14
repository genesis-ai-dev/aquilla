// The Panels button and its menu. (Media redesign, layout — canvas board 23,
// "Lean chrome: your mix", Oct 24.)
//
// A folded panel leaves nothing behind, so this is the way back to every one
// of them: the timeline, the film and the text, each a row you click to show or hide (✓
// while it shows) with its key, where it sits in the row's tooltip; the way
// out of full screen; and Reset layout, with the shortcuts behind its (i).
// The (i) opens that note in place beneath Reset layout and closes it again
// (Sam, Oct 28: "this (i) button doesnt work correctly" — a hover card that
// covered the bar).
// ⌘\ opens it from anywhere in the media view.
//
// Sam, Oct 28 ("a little bit too much going on… redundancy with the status
// circle"): no status line — Live / Synced and the line counts are the top
// bar's status ring's. The Timeline row stays first: its corner's Fold folds
// it to nothing too, and this is the way back ("Why does the timeline not
// show up in panels?").

import { LayoutGrid, RotateCcw, Shrink } from "lucide-react"
import { EDITOR_SURFACE_OVERFLOW_TRIGGER_CLASS } from "@/components/editor-surface-toolbar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { AppTooltip } from "@/components/ui/tooltip"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { useT } from "@/lib/i18n/I18nProvider"
import { undoTargets, type DockPanel } from "./media-dock-layout"
import type { MediaFileKind } from "./media-layout-start"
import { dockKeys, usePanelNames } from "./MediaPanelChrome"
import type { MediaDock } from "./useMediaDock"

const START_KEY = {
  dub: "editor.dock.startDub",
  subtitles: "editor.dock.startSubtitles",
  scripture: "editor.dock.startScripture",
  plain: "editor.dock.startPlain",
} as const

export interface MediaPanelsMenuProps {
  dock: MediaDock
  /** The open file's name, for "your teammates keep their own arrangement of …". */
  fileName: string
  kind: MediaFileKind
  /** A film is linked but Free timing hides it: the Film row says so. */
  filmHiddenByTiming: boolean
}

export function MediaPanelsMenu({ dock, fileName, kind, filmHiddenByTiming }: MediaPanelsMenuProps) {
  const t = useT()
  const names = usePanelNames()
  const keys = dockKeys()
  const v = dock.view
  const full = dock.fullRegion

  const stateWords = (parts: Array<string | null | false>) => parts.filter(Boolean).join(" · ")

  const row = (id: DockPanel | "timeline", n: number) => {
    let where: string
    let showing: boolean
    let toggle: (() => void) | null = null
    if (id === "timeline") {
      showing = v.isOpen("tl")
      where = stateWords([
        t("editor.dock.whereTimeline"),
        !showing && t("editor.dock.stateFolded"),
        full === "tl" && t("editor.dock.stateFull"),
      ])
      toggle = showing ? () => dock.fold("tl") : () => dock.show("timeline")
    } else if (id === "film" && filmHiddenByTiming) {
      showing = false
      where = t("editor.dock.filmHiddenByTiming")
    } else {
      const area = v.areaOf(id)!
      const active = v.activeOf(area)
      showing = v.isShowing(id)
      // Where it sits, and why it is out of sight when it is — never "showing".
      where = stateWords([
        names.area(area),
        !v.isOpen(area)
          ? t("editor.dock.stateFolded")
          : active !== id && active && t("editor.dock.stateBehind", { panel: names.panel(active) }),
        full === area && t("editor.dock.stateFull"),
      ])
      // Hiding one of two tabs shows the other rather than folding the area
      // they share, which would hide both (as Sources › Hide film does).
      toggle = showing ? () => dock.hide(id) : () => dock.show(id)
    }
    return (
      <AppTooltip key={id} content={where} side="left" disabledTriggerClassName="flex w-full">
        <DropdownMenuCheckboxItem
          data-testid={`panels-row-${id}`}
          checked={showing}
          aria-description={where}
          disabled={!toggle}
          closeOnClick={false}
          onCheckedChange={() => toggle?.()}
          className="hover:bg-accent/40"
        >
          <span className="min-w-0 flex-1 truncate">{names.panel(id)}</span>
          <DropdownMenuShortcut className="tracking-normal">{keys.show(n)}</DropdownMenuShortcut>
        </DropdownMenuCheckboxItem>
      </AppTooltip>
    )
  }

  const foldedNames = undoTargets(dock.layout).map((u) =>
    u === "left"
      ? t("editor.dock.foldedLeftPanel")
      : u === "tl"
        ? t("editor.dock.foldedTimeline")
        : u === "ll"
          ? t("editor.dock.foldedBottomLeft")
          : t("editor.dock.foldedBottomRight"),
  )

  return (
    <DropdownMenu
      open={dock.panelsOpen}
      onOpenChange={dock.setPanelsOpen}
      // A row lights up from the keyboard, not from opening or from the pointer,
      // the same way the notification inbox does.
      highlightItemOnHover={false}
    >
      <AppTooltip content={t("editor.dock.panelsTip", { keys: keys.panels })} disabled={dock.panelsOpen}>
        <DropdownMenuTrigger
          render={
            // Same square as the ⋯ beside it. "Panels ⌘\" is its hover text.
            <Button
              type="button"
              variant="outline"
              size="icon"
              className={EDITOR_SURFACE_OVERFLOW_TRIGGER_CLASS}
              aria-label={t("editor.dock.panels")}
              data-testid="panels-button"
            >
              <LayoutGrid className="size-4" />
            </Button>
          }
        />
      </AppTooltip>
      <DropdownMenuContent
        align="end"
        className="w-64"
        data-testid="panels-menu"
      >
        {/* AQU-2497 (review, Nov 9): shown while anything full screen folded is
            still folded, not only while one region has the whole view: after
            ⌥1, or a reload that opened the left panel, Restore still brings
            back the rest. "Full screen is on" would be wrong with two open, and
            so would its Esc: Esc restores only while one region has the whole
            view. */}
        {dock.canRestore && (
          <FullScreenNote
            line={full ? t("editor.dock.fullOn") : t("editor.dock.stillFolded")}
            folded={t("editor.dock.fullNote", { folded: foldedNames.join(", ") })}
            restoreKeys={full ? keys.restore : null}
            onRestore={() => {
              dock.restore()
              dock.setPanelsOpen(false)
            }}
          />
        )}
        <DropdownMenuGroup>
          <DropdownMenuLabel data-testid="panels-heading">{t("editor.dock.panels")}</DropdownMenuLabel>
          {row("timeline", 1)}
          {(v.present.includes("film") || filmHiddenByTiming) && row("film", 2)}
          {row("text", 3)}
          {v.present.includes("station") && row("station", 4)}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <ResetRow
          onReset={dock.resetLayout}
          note={`${t("editor.dock.rememberedNote", { file: fileName })} ${t(START_KEY[kind])}`}
          keysLine={t("editor.dock.keysHint", { panels: keys.panels, full: keys.full, fold: keys.fold, restore: keys.restore })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The one short line while full screen is on, or some of what it folded still
 *  is (AQU-2497), with Restore. Its (i) opens what
 *  full screen folded beneath it, the same way Reset layout's (i) does: an (i)
 *  is a click, never a hover (Sam, Oct 28). */
function FullScreenNote({
  line,
  folded,
  restoreKeys,
  onRestore,
}: {
  line: string
  folded: string
  /** The key beside Restore, or null when no key restores right now. */
  restoreKeys: string | null
  onRestore: () => void
}) {
  const t = useT()
  const [infoOpen, toggleInfo] = useInfoOpen()
  return (
    <div className="flex flex-col rounded-md bg-sky-50 px-2 py-1 text-xs text-sky-900 dark:bg-sky-950/60 dark:text-sky-200">
      <div data-testid="panels-full-note" className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <span className="min-w-0 truncate">{line}</span>
          <InfoToggle
            open={infoOpen}
            onToggle={toggleInfo}
            label={t("editor.dock.fullInfoAria")}
            controls="panels-full-info"
            testId="panels-full-info-toggle"
          />
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="panels-restore"
          aria-label={t("editor.dock.restore")}
          onClick={onRestore}
        >
          <Shrink />
          {t("editor.dock.restoreShort")}
          {restoreKeys && <span className="font-normal text-muted-foreground">{restoreKeys}</span>}
        </Button>
      </div>
      <InfoReveal open={infoOpen} id="panels-full-info" testId="panels-full-info" className="leading-snug">
        <span className="block pb-0.5">{folded}</span>
      </InfoReveal>
    </div>
  )
}

/** Reset layout, and its (i) opening what Reset does and the keys beneath it.
 *  Drawn inside the menu, so the note starts shut each time the menu opens. */
function ResetRow({ onReset, note, keysLine }: { onReset: () => void; note: string; keysLine: string }) {
  const t = useT()
  const [infoOpen, toggleInfo] = useInfoOpen()
  return (
    <DropdownMenuItem closeOnClick={false} data-testid="panels-reset" onClick={onReset} className="hover:bg-accent/40">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          <RotateCcw aria-hidden />
          <span className="flex-1">{t("editor.dock.resetLayout")}</span>
          <span className="pointer-events-auto">
            <InfoToggle
              open={infoOpen}
              onToggle={toggleInfo}
              label={t("editor.dock.resetInfoAria")}
              controls="panels-reset-info"
              testId="panels-reset-info-toggle"
              // A tab stop here is the first thing the menu can focus, so Reset
              // layout would open already highlighted.
              tabIndex={-1}
            />
          </span>
        </span>
        <InfoReveal open={infoOpen} id="panels-reset-info" testId="panels-reset-info" className="text-xs font-normal text-muted-foreground">
          <span className="flex flex-col gap-1.5 pb-0.5">
            <span>{note}</span>
            <span data-testid="panels-keys">{keysLine}</span>
          </span>
        </InfoReveal>
      </span>
    </DropdownMenuItem>
  )
}
