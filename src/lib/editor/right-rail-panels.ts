// AQU-1316: decide, for the editor's right rail, which side panels are offered
// and which one is open — Parallels (AQU-2995; since AQU-2996 it also holds
// the reference Bibles that used to be a tab of their own), Verse Resources
// (Aquifer, "Helps") and, since AQU-1689, Who's Who ("People").
//
// They used to be separate collapsed edge tabs, each its own rail, with
// any number of panels open side by side. They are now buttons in one rail
// that switch between panels, so at most one is open. Keeping the decision in
// one pure function keeps that rule checkable: `asideEdge` renders `tabs`,
// `aside` renders `openPanel`.
//
// The document preview (a Word or PowerPoint file rendered as the document it
// is) is a fourth button in the same rail. It does not need a scripture file:
// it is offered wherever the open file has a preview.

export interface RightRailInputs {
  /**
   * The center surface is the editor, on a file with sections (the gate both
   * surfaces already shared). False on overlay surfaces (Terminology, Agent, …)
   * and on files with no scripture structure — neither surface exists there.
   */
  inScriptureEditor: boolean
  /**
   * AQU-461: the project's Bible-resources gate. The aquifer routes 404 when it
   * is off, so an ungated Verse Resources surface would only ever show an error.
   */
  verseResourcesAvailable: boolean
  /**
   * AQU-1689: the project's Who's Who enrichment is on (it is off whenever
   * Bible data is) and this device has the Bible data experiment on
   * (AQU-1685). Off, the panel and its edge tab are both gone.
   */
  whosWhoAvailable: boolean
  /** Persisted per-project open flag for Verse Resources. */
  verseResourcesOpen: boolean
  /** AQU-1689: persisted per-project open flag for the Who's Who panel. */
  whosWhoOpen: boolean
  /**
   * The center surface is the editor's text view, on a file whose original
   * can be rendered as a document (`documentPreviewKind`).
   */
  documentPreviewAvailable: boolean
  /** Persisted per-project open flag for the document preview. */
  documentPreviewOpen: boolean
  /**
   * AQU-2995: the center surface is the editor's text view on any file. The
   * Parallels panel compares source text, so it needs no scripture structure.
   */
  parallelsAvailable: boolean
  /** Persisted per-project open flag for the Parallels panel. */
  parallelsOpen: boolean
}

/** One of the side panels the rail switches between. */
export type RightRailPanel = "parallels" | "resources" | "people" | "preview"

export interface RightRailSurfaces {
  /**
   * The buttons in the single right rail, top to bottom: every feature that is
   * available, whether or not its panel is open (the open one renders as the
   * active button). The scripture panels need the scripture editor; the
   * document preview needs only a file it can render.
   */
  tabs: RightRailPanel[]
  /** The one panel rendered in `aside`, or null when all are closed. */
  openPanel: RightRailPanel | null
}

/**
 * One rail, one open panel at a time.
 *
 * The rail's buttons switch between panels like tabs, so at most one is open.
 * The open flags are persisted separately per feature (and older sessions may
 * have left several set), so when more than one is set the first in rail order
 * wins. ProjectWorkspace clears the others when it opens one, so that only
 * matters on the first render after an upgrade.
 */
export function computeRightRailSurfaces({
  inScriptureEditor,
  verseResourcesAvailable,
  whosWhoAvailable,
  verseResourcesOpen,
  whosWhoOpen,
  documentPreviewAvailable,
  documentPreviewOpen,
  parallelsAvailable,
  parallelsOpen,
}: RightRailInputs): RightRailSurfaces {
  const tabs: RightRailPanel[] = []
  if (parallelsAvailable) tabs.push("parallels")
  if (inScriptureEditor) {
    // AQU-461: Verse Resources also needs the project's Bible-resources gate.
    if (verseResourcesAvailable) tabs.push("resources")
    // AQU-1689: Who's Who also needs its own enrichment.
    if (whosWhoAvailable) tabs.push("people")
  }
  if (documentPreviewAvailable) tabs.push("preview")
  const open: Record<RightRailPanel, boolean> = {
    parallels: parallelsOpen,
    resources: verseResourcesOpen,
    people: whosWhoOpen,
    preview: documentPreviewOpen,
  }
  return { tabs, openPanel: tabs.find((tab) => open[tab]) ?? null }
}
