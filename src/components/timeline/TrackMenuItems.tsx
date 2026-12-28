// AQU-646 stage 2: what right-clicking a timeline track offers.
// Stage 2b: …and it acts on the SELECTION, not on one row.
//
// ONE ITEM LIST, THREE ROOTS. A track is two elements on screen — its name in
// the gutter and its lane beside it — and Sam's ruling is that right-clicking
// anywhere in a track that is not a chip opens the same menu. So both columns
// get a context-menu root, and a third dropdown root hangs off a handle for the
// `⋯` button and the keyboard. All three render this. Written as a function
// returning nodes rather than a component so the identical children can be
// mounted in three places without three components' worth of state.
//
// WITH TRACK EDITING OFF, THE EXTRA ITEMS ARE ABSENT, NOT DISABLED (Sam,
// 2026-08-22). A greyed-out row advertises a capability the project has
// switched off and invites someone to go hunting for why it will not click;
// nothing at all is the honest picture of a feature this project does not use.
// Rename is here either way — it is maintainer work that already shipped, and
// a setting defaulting to off must not take it away.
//
// EVERY ITEM IS SCOPED TO WHAT IT CAN ACTUALLY ACT ON, and says how many.
// Colour is ALL-OR-NOTHING over the selection (Sam, 2026-08-24): three selected
// of which two are colourable offers nothing, rather than colouring two and
// saying "2 tracks". Acting on part of a selection is the thing that makes bulk
// operations frightening to use, and the menu cannot show you WHICH part.
// Delete stays scoped-and-counted — "delete the 2 added tracks out of these 5"
// is a sentence a person can check against what they selected, because the
// derived rows visibly cannot be deleted at all.
//
// AND IF NOTHING IS OFFERED, THE MENU DOES NOT OPEN. See `trackMenuIsEmpty`.

import type { ReactNode } from "react"
import { EqualApproximately, EyeOff, Folder, FolderInput, FolderPlus, FolderMinus, Palette, Pencil, Ruler, Rows3, Trash2 } from "lucide-react"
import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu"
import {
  isColorableKind,
  parseTrackHue,
} from "@/lib/timeline/track-colors"
import { DEFAULT_TRACK_IDS, type TimelineTrack } from "@/lib/timeline/tracks"
import { TrackColorSwatches } from "./TrackColorSwatches"
import { trackDisplayName } from "@/lib/timeline/track-display-name"
import type { useT } from "@/lib/i18n/I18nProvider"

/**
 * PER-TRACK VALUES, not one value for the whole list — stage 3c. One call, so
 * it is still a single enqueue.
 *
 * ITS OWN CALLBACK, LIKE RENAME, NOT PART OF `TrackEditingActions` (Sam,
 * 2026-09-26). A colour is how a track LOOKS — the Audio view now draws a
 * file's takes in it and offers the picker on projects that never turn track
 * editing on — so it rides the maintainer clearance alone, and the server
 * agrees (track-editing-authority.ts: colour is an ungated key).
 */
export type SetTrackColor = (updates: ReadonlyArray<{ trackId: string; color: string | null }>) => void

export interface TrackEditingActions {
  onLeaveFolder(trackIds: readonly string[]): void
  onCreateFolderFrom(trackIds: readonly string[]): void
  /** Puts these tracks at the bottom of an existing folder. */
  onMoveToFolder?(trackIds: readonly string[], folderId: string): void
  onDelete(trackIds: readonly string[]): void
  /**
   * AQU-2252 (Sam, Oct 29): whether these tracks' takes set their lines'
   * lengths — `false` makes them layers. Track editing, so it rides this
   * clearance; absent while the file follows its source, where nothing sets a
   * line's length.
   */
  onSetLineLengths?(trackIds: readonly string[], sets: boolean): void
}

/**
 * A track someone MADE, as opposed to one the file derives.
 *
 * Only these can be deleted. A derived row is a fact about the file — its
 * subtitles, its source audio, its dub — so "delete" would have to mean either
 * "hide it", which we have no state for, or "reset its overrides", which is a
 * different verb that would sit under the same word. Resetting is what
 * `patch: null` does and it is not offered here.
 */
export const isAddedTrack = (track: TimelineTrack) => !DEFAULT_TRACK_IDS.has(track.id)

/**
 * WHAT THIS MENU WOULD ACT ON, worked out once.
 *
 * Extracted (2026-08-24) so the TRIGGER and the ITEMS read the same answer.
 * They used to be computed only while rendering the items, which meant nothing
 * could ask "will this menu have anything in it?" before opening it — and with
 * several derived tracks selected the answer is no: Rename is single-track
 * only, and every other item needs either a colourable track, a foldable one or
 * a deletable one. Right-clicking that selection opened an empty popup. Sam,
 * 2026-08-24: "we shouldn't even have a drop down thingy show up in the first
 * place." `trackMenuIsEmpty` below is what lets the trigger decline.
 */
export function trackMenuScopes({
  targets,
  canRename,
  canColour,
  canEdit,
  canPromote = false,
  canHide = false,
  canSetLengths = false,
  canMoveToFolder = false,
  folders = [],
  busyIds,
  canEvenOut = false,
  evenOutTrackIds,
}: {
  targets: readonly TimelineTrack[]
  /** AQU-2664: may this person even takes out (Contributor)? */
  canEvenOut?: boolean
  /** AQU-2664: the tracks that hold takes Even out can act on. */
  evenOutTrackIds?: ReadonlySet<string>
  canRename: boolean
  canColour: boolean
  canEdit: boolean
  canMoveToFolder?: boolean
  /** The file's folders — the destinations "Move to" can list. */
  folders?: readonly TimelineTrack[]
  /** AQU-2252: track editing, while the file follows its recordings. */
  canSetLengths?: boolean
  /** AQU-1566: the file is a linked video with no rows and the person is a
   *  maintainer, so a caption track may become its rows. */
  canPromote?: boolean
  /** AQU-1684: anyone may hide tracks on their own screen. */
  canHide?: boolean
  /** AQU-1684: tracks that may not be hidden right now — recording, or being
   *  dragged. */
  busyIds?: ReadonlySet<string>
}) {
  const only = targets.length === 1 ? targets[0] : null

  // AQU-1684: every track but a folder can be hidden — a folder is a heading,
  // and closing it is how its tracks are put away. Offered while one of them
  // is recording or being dragged too, but greyed out: the lane must not
  // vanish from under the take or the pointer, and saying why beats a menu
  // that changes shape mid-gesture.
  const hideable = canHide ? targets.filter((tr) => tr.kind !== "folder") : []
  const hideBusy = hideable.some((tr) => busyIds?.has(tr.id) ?? false)

  // AQU-1566: one SOURCE caption track that has its own content, and only that.
  // The server copies exactly one source caption file into the rows, so a
  // selection of several, a target-text track, or a derived row with nothing
  // behind it gets no item rather than one that would be refused.
  const promotable = canPromote && only && only.kind === "source-subtitles" && only.contentFileId
    ? only : null

  // ALL OF THEM OR NONE (Sam, 2026-08-24, revising the first rule). Colouring
  // "the two of these five that can take one" is the kind of partial success
  // that makes a bulk operation frightening to use — you cannot see from the
  // menu which two it meant. Either the whole selection is colourable and the
  // item acts on the whole selection, or the item is not offered.
  const allColourable = targets.length > 0 && targets.every((tr) => isColorableKind(tr.kind))
  const colourable = allColourable ? targets : []

  const deletable = targets.filter(isAddedTrack)

  // AQU-2252 (Sam, Oct 29): "Sets line lengths", on added AUDIO tracks only —
  // the main track always sets them, and a folder or a text track holds no
  // takes. All or nothing over the selection, like colour, and ticked only
  // when every one of them sets them, so the tick never claims more than is
  // true.
  const allAudio = targets.length > 0 && targets.every((tr) => tr.kind === "audio")
  const lengths = canSetLengths && allAudio
    ? { tracks: [...targets], checked: targets.every((tr) => tr.setsLineLengths !== false) }
    : null

  // A folder is never inside another folder (track-groups never reads a
  // folder's own groupId), so "Move to" is not offered on one. It names its
  // destination, so it can take a selection that is already in a folder, or
  // straddles one: every track ends up where the person picked. It always
  // offers a new folder; it lists every folder except one the whole selection
  // already sits in, and "No folder" while any of them is in one, so each
  // choice moves something.
  const plainTracks = targets.filter((tr) => tr.kind !== "folder")
  const movable = plainTracks.length > 0 && plainTracks.length === targets.length ? plainTracks : []
  const moveDestinations = canMoveToFolder
    ? folders.filter((f) => f.kind === "folder" && !movable.every((tr) => tr.groupId === f.id))
    : []
  const leavers = movable.filter((tr) => Boolean(tr.groupId))
  const moveTo = movable.length > 0 ? { tracks: movable, folders: moveDestinations, leavers } : null

  // AQU-2664 (board 71C): the selected tracks that hold takes. Unlike colour
  // this takes the part of a selection it can act on — the window it opens
  // names those tracks and counts their takes before anything is done.
  const evenable = canEvenOut ? targets.filter((tr) => evenOutTrackIds?.has(tr.id) ?? false) : []

  return {
    only,
    promotable,
    evenable,
    hideable,
    hideBusy,
    rename: canRename ? only : null,
    colourable: canColour ? colourable : [],
    moveTo: canEdit ? moveTo : null,
    deletable: canEdit ? deletable : [],
    lengths: canEdit ? lengths : null,
  }
}

/** Would this menu render nothing at all? Then it must not open. */
export function trackMenuIsEmpty(scopes: ReturnType<typeof trackMenuScopes>): boolean {
  return (
    scopes.evenable.length === 0 &&
    scopes.promotable == null &&
    scopes.hideable.length === 0 &&
    scopes.rename == null &&
    scopes.colourable.length === 0 &&
    scopes.moveTo == null &&
    scopes.deletable.length === 0 &&
    scopes.lengths == null
  )
}

export function trackMenuItems({
  targets,
  t,
  onRename,
  onSetColor,
  editing,
  onPromote,
  onHide,
  busyTrackIds,
  folders,
  evenOut,
}: {
  /** AQU-2664: open the Even out window on these tracks; `trackIds` are the
   *  tracks holding takes. Contributor clearance. */
  evenOut?: { trackIds: ReadonlySet<string>; open(trackIds: readonly string[]): void }
  /**
   * The tracks this menu acts on — the selection when the right-clicked row is
   * in it, otherwise just that row. Never contains a folder when it holds more
   * than one track, because folders cannot be selected.
   */
  targets: readonly TimelineTrack[]
  t: ReturnType<typeof useT>
  /** Maintainer clearance. NOT gated on the track-editing setting. */
  onRename?: (trackId: string) => void
  /** Maintainer clearance too, and not gated on the setting either. */
  onSetColor?: SetTrackColor
  /** Maintainer clearance AND the setting. Absent withholds the folder, length,
   *  and delete items — which is the whole affordance, not a disabled one. */
  editing?: TrackEditingActions
  /** AQU-1566: "Use as this file's rows". Maintainer clearance on a linked
   *  video with no rows; NOT gated on the track-editing setting (Sam). The
   *  caller asks for confirmation before anything is written. */
  onPromote?: (trackId: string) => void
  /** AQU-1684: hide these tracks on this person's own screen. Everyone has it. */
  onHide?: (trackIds: readonly string[]) => void
  /** AQU-1684: tracks recording or being dragged, which may not be hidden now. */
  busyTrackIds?: ReadonlySet<string>
  /** The file's folders, for "Move to". */
  folders?: readonly TimelineTrack[]
}): ReactNode {
  // ONE AUTHORITY, read here and by the trigger that decided to open at all.
  const { evenable, promotable, hideable, hideBusy, rename, colourable, moveTo, deletable, lengths } = trackMenuScopes({
    targets,
    canEvenOut: Boolean(evenOut),
    evenOutTrackIds: evenOut?.trackIds,
    canRename: Boolean(onRename),
    canColour: Boolean(onSetColor),
    canEdit: Boolean(editing),
    canPromote: Boolean(onPromote),
    canHide: Boolean(onHide),
    canSetLengths: Boolean(editing?.onSetLineLengths),
    canMoveToFolder: Boolean(editing?.onMoveToFolder),
    folders,
    busyIds: busyTrackIds,
  })

  const ids = (list: readonly TimelineTrack[]) => list.map((tr) => tr.id)

  return (
    <>
      {/* AQU-2664 (board 71C): first, in its own section. */}
      {evenOut && evenable.length > 0 && (
        <>
          <ContextMenuItem data-testid="tl-track-even-out" className="whitespace-nowrap" onClick={() => evenOut.open(ids(evenable))}>
            <EqualApproximately className="h-3.5 w-3.5" />
            {evenable.length > 1
              ? t("editor.evenOut.menuItemTracks", { count: evenable.length })
              : t("editor.evenOut.menuItem")}
          </ContextMenuItem>
          {/* Only when something follows it. */}
          {(promotable || hideable.length > 0 || rename || colourable.length > 0 || lengths || moveTo || deletable.length > 0) && <ContextMenuSeparator />}
        </>
      )}
      {/* AQU-1566: first, because on an empty linked video it is the one
          thing this track is waiting for. */}
      {onPromote && promotable && (
        <ContextMenuItem onClick={() => onPromote(promotable.id)}>
          <Rows3 className="h-3.5 w-3.5" />
          {t("editor.timeline.trackUseAsRows")}
        </ContextMenuItem>
      )}

      {/* AQU-1684: everyone's, and about this screen alone, so it sits above
          the maintainers' items that change the file for everybody. */}
      {onHide && hideable.length > 0 && (
        <ContextMenuItem
          disabled={hideBusy}
          title={hideBusy ? t("editor.timeline.trackHideBusy") : undefined}
          data-testid="tl-track-hide"
          onClick={() => onHide(ids(hideable))}
        >
          <EyeOff className="h-3.5 w-3.5" />
          {hideable.length > 1
            ? t("editor.timeline.trackHideCount", { count: hideable.length })
            : t("editor.timeline.trackHide")}
        </ContextMenuItem>
      )}

      {/* Renaming is a single-track verb: there is one field and one name.
          With several selected it is simply absent rather than renaming an
          arbitrary one of them. */}
      {onRename && rename && (
        <ContextMenuItem onClick={() => onRename(rename.id)}>
          <Pencil className="h-3.5 w-3.5" />
          {t("editor.timeline.trackRename")}
        </ContextMenuItem>
      )}

      {/* AQU-646 stage 7: SIX SWATCHES, AND NOTHING ELSE (Sam, 2026-08-27:
          "all the user needs to see is the six colors to pick from. no previews
          or anything").

          It is a submenu again. The dialog that briefly stood here existed for
          exactly one reason — a native `<input type="color">` hands focus to
          the operating system, and a context menu closes on that — and with the
          custom picker gone so is the reason. A submenu recolours in one click
          instead of three, which is the whole point of simplifying it. */}
      {onSetColor && colourable.length > 0 && (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Palette className="h-3.5 w-3.5" />
            {colourable.length > 1
              ? t("editor.timeline.trackColorCount", { count: colourable.length })
              : t("editor.timeline.trackColor")}
          </ContextMenuSubTrigger>
          {/* PICK-ONE, AND IT SAYS SO (2026-08-28). These were plain menu items
              and the current colour was a ring on an `aria-hidden` swatch — so
              a screen reader announced six identical entries and no way to tell
              which one the track already had, or that pressing one had taken.
              Radio items carry `role="menuitemradio"` and `aria-checked` from
              Base UI, which is the standard pattern for exactly this and gives
              high-contrast mode a real selection indicator for free. Same shape
              the language switcher already uses.

              The group's value is the RESOLVED HEX rather than the palette id:
              `parseTrackHue` normalises ids, bare hexes and the legacy
              `green-teal` pairs to one, while a click still WRITES the id. A
              track nobody has coloured resolves to the default hue and so
              announces Green as current — which is honest, because Green is
              what it is drawn in. */}
          <ContextMenuSubContent className="w-auto min-w-0 p-1.5">
            <ContextMenuRadioGroup
              // "Every one of them is already this", which is the only thing a
              // selected state could honestly mean across several tracks — so a
              // mixed selection matches no hue and nothing announces as checked.
              value={
                colourable.every((tr) => parseTrackHue(tr.color) === parseTrackHue(colourable[0].color))
                  ? parseTrackHue(colourable[0].color)
                  : ""
              }
            >
            {/* Swatches only, three across (Sam, 2026-09-28) — the names stay
                as each swatch's accessible name. */}
            <TrackColorSwatches
              onPick={(hueId) => onSetColor(colourable.map((tr) => ({ trackId: tr.id, color: hueId })))}
            />
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}

      {/* AQU-2252 (Sam, Oct 29): ticked, the tracks' takes set their lines'
          lengths (every track's do by default — a new track is most often
          another voice); unticked, they are layers — music, sound effects,
          ambience — and play over the lines without changing them. */}
      {editing?.onSetLineLengths && lengths && (
        <ContextMenuCheckboxItem
          checked={lengths.checked}
          data-testid="tl-track-sets-line-lengths"
          onCheckedChange={() => editing.onSetLineLengths?.(ids(lengths.tracks), !lengths.checked)}
        >
          <Ruler className="h-3.5 w-3.5" />
          {t("editor.timeline.trackSetsLineLengths")}
        </ContextMenuCheckboxItem>
      )}

      {/* Dragging into a folder still works; this is the same move for anyone
          who would rather pick the destination by name. "No folder" is how a
          track leaves one — only the tracks that are in a folder are sent, so
          one already at the top level keeps its place. */}
      {editing && moveTo && (
        <ContextMenuSub>
          {/* `data-tl-track-move`: arranging tracks, like a drag, so pressing
              here does not save the moves still waiting to settle. */}
          <ContextMenuSubTrigger data-testid="tl-track-move-to" data-tl-track-move="">
            <FolderInput className="h-3.5 w-3.5" />
            {moveTo.tracks.length > 1
              ? t("editor.timeline.trackMoveToCount", { count: moveTo.tracks.length })
              : t("editor.timeline.trackMoveTo")}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent data-tl-track-move="">
            <ContextMenuItem onClick={() => editing.onCreateFolderFrom(ids(moveTo.tracks))}>
              <FolderPlus className="h-3.5 w-3.5" />
              {t("editor.timeline.trackMoveToNewFolder")}
            </ContextMenuItem>
            {moveTo.leavers.length > 0 && (
              <ContextMenuItem onClick={() => editing.onLeaveFolder(ids(moveTo.leavers))}>
                <FolderMinus className="h-3.5 w-3.5" />
                {t("editor.timeline.trackMoveToNoFolder")}
              </ContextMenuItem>
            )}
            {moveTo.folders.length > 0 && <ContextMenuSeparator />}
            {moveTo.folders.map((folder) => (
              <ContextMenuItem
                key={folder.id}
                onClick={() => editing.onMoveToFolder?.(ids(moveTo.tracks), folder.id)}
              >
                <Folder className="h-3.5 w-3.5" />
                {trackDisplayName(folder, t)}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}

      {editing && deletable.length > 0 && (
        <ContextMenuItem variant="destructive" onClick={() => editing.onDelete(ids(deletable))}>
          <Trash2 className="h-3.5 w-3.5" />
          {deletable.length > 1
            ? t("editor.timeline.trackDeleteCount", { count: deletable.length })
            : deletable[0].kind === "folder"
              ? t("editor.timeline.trackDeleteFolder")
              : t("editor.timeline.trackDelete")}
        </ContextMenuItem>
      )}
    </>
  )
}
