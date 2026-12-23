import JSZip from "jszip"
import { inspectIdml, normalizeIdmlBytes } from "./archive.js"
import { IdmlError, throwIfAborted } from "./errors.js"
import { extractAnchoredObject, extractSpreadPages } from "./layout-model-spreads.js"
import type { SpreadExtractionContext } from "./layout-model-spreads.js"
import { extractParagraphs } from "./layout-model-stories.js"
import {
  createPropsInterner,
  extractLayoutColors,
  extractLayoutFonts,
  extractLayoutStyles,
  extractTextDefaults,
  extractTextVariables,
} from "./layout-model-styles.js"
import type {
  IdmlLayoutInline,
  IdmlLayoutMaster,
  IdmlLayoutModel,
  IdmlLayoutPage,
  IdmlLayoutParagraph,
  IdmlLayoutStory,
  IdmlLayoutTextFrame,
} from "./layout-model-types.js"
import type { IdmlLimits } from "./types.js"
import { decodeXmlBytes, elementDescendants, getAttribute, parseXml } from "./xml.js"
import type { XmlDocument } from "./xml.js"

export type * from "./layout-model-types.js"
export { idmlLayoutParagraphKey } from "./layout-model-types.js"

export interface IdmlLayoutModelOptions {
  readonly limits?: Partial<IdmlLimits>
  readonly signal?: AbortSignal
}

const STORY_MEMBER = /^Stories\/[^/]+\.xml$/i

/**
 * Read an IDML package into the layout model: pages, frames and their thread
 * order, master pages, flattened styles and every story as compact paragraph
 * and run arrays. The XML trees are dropped before this returns.
 *
 * IDML records where frames are and what the text is, and no line or page
 * breaks: those are a composer's work, done over this model.
 */
export async function buildIdmlLayoutModel(
  bytes: Uint8Array | ArrayBuffer,
  options: IdmlLayoutModelOptions = {},
): Promise<IdmlLayoutModel> {
  const input = normalizeIdmlBytes(bytes)
  throwIfAborted(options.signal)
  // The same archive checks a parse runs: size caps, path safety, no encryption.
  const inspection = await inspectIdml(input, options.limits)
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(input, { createFolders: false })
  } catch (error) {
    throw new IdmlError(
      "INVALID_ZIP",
      `Unable to read IDML archive: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const paths = new Set(inspection.members.filter((member) => !member.isDirectory).map((member) => member.path))
  const read = async (path: string): Promise<XmlDocument | undefined> => {
    if (!paths.has(path)) return undefined
    const entry = zip.files[path]
    if (!entry) return undefined
    throwIfAborted(options.signal)
    return parseXml(decodeXmlBytes(await entry.async("uint8array"), path), path)
  }

  const designmap = await read("designmap.xml")
  if (!designmap) throw new IdmlError("MISSING_DESIGNMAP", "IDML package has no readable designmap.xml")
  const sources = (localName: string): string[] => elementDescendants(
    designmap.root,
    (element) => element.localName === localName && element.name.includes(":") && Boolean(getAttribute(element, "src")),
  ).map((element) => getAttribute(element, "src")!.replace(/^\.\//, ""))
  const resource = async (localName: string, fallback: string): Promise<XmlDocument | undefined> => (
    read(sources(localName)[0] ?? fallback)
  )
  /** designmap order first, then any member of the folder it does not list. */
  const layoutMembers = (localName: string, folder: string): string[] => {
    const listed = sources(localName).filter((path) => paths.has(path))
    const rest = [...paths]
      .filter((path) => path.startsWith(`${folder}/`) && path.endsWith(".xml") && !listed.includes(path))
      .sort()
    return [...new Set([...listed, ...rest])]
  }

  const graphic = await resource("Graphic", "Resources/Graphic.xml")
  const stylesDocument = await resource("Styles", "Resources/Styles.xml")
  const preferences = await resource("Preferences", "Resources/Preferences.xml")
  const colors = extractLayoutColors(graphic)
  const styles = extractLayoutStyles(stylesDocument)
  const frames: IdmlLayoutTextFrame[] = []
  const hiddenLayers = new Set(
    elementDescendants(designmap.root, (element) => element.localName === "Layer")
      .filter((layer) => getAttribute(layer, "Visible") === "false" || getAttribute(layer, "Printable") === "false")
      .map((layer) => getAttribute(layer, "Self") ?? ""),
  )
  const spreadContext: SpreadExtractionContext = { colors, objectStyles: styles.objectStyles, hiddenLayers, frames }

  const masters: Record<string, IdmlLayoutMaster> = {}
  let masterIndex = 0
  for (const path of layoutMembers("MasterSpread", "MasterSpreads")) {
    const document = await read(path)
    const spread = document && elementDescendants(document.root, (element) => element.localName === "MasterSpread")
      .find((element) => getAttribute(element, "Self"))
    if (!spread) continue
    const id = getAttribute(spread, "Self")!
    masters[id] = {
      id,
      name: getAttribute(spread, "Name") ?? id,
      pages: extractSpreadPages(spread, masterIndex, -1, spreadContext),
    }
    masterIndex += 1
  }

  const pages: IdmlLayoutPage[] = []
  let spreadIndex = 0
  for (const path of layoutMembers("Spread", "Spreads")) {
    const document = await read(path)
    const spread = document && elementDescendants(document.root, (element) => element.localName === "Spread")
      .find((element) => getAttribute(element, "Self"))
    if (!spread) continue
    pages.push(...extractSpreadPages(spread, spreadIndex, pages.length, spreadContext))
    spreadIndex += 1
  }

  const intern = createPropsInterner()
  const stories: Record<string, IdmlLayoutStory> = {}
  for (const memberPath of [...paths].filter((path) => STORY_MEMBER.test(path)).sort()) {
    const document = await read(memberPath)
    if (!document) continue
    for (const story of elementDescendants(document.root, (element) => element.localName === "Story")) {
      const id = getAttribute(story, "Self")
      if (!id || stories[id]) continue
      stories[id] = {
        id,
        memberPath,
        paragraphs: extractParagraphs(document, story, {
          intern,
          colors,
          anchoredObject: (element) => extractAnchoredObject(element, spreadContext),
        }),
        frames: [],
      }
    }
  }
  threadFrames(frames, stories)

  return {
    pages,
    masters,
    frames,
    stories,
    paragraphStyles: styles.paragraphStyles,
    characterStyles: styles.characterStyles,
    colors,
    textVariables: extractTextVariables([designmap, ...(preferences ? [preferences] : [])]),
    fonts: extractLayoutFonts(await resource("Fonts", "Resources/Fonts.xml")),
    defaults: extractTextDefaults(preferences),
  }
}

/** Give every story its frames in thread order: follow `next` from each frame nothing points at. */
function threadFrames(
  frames: readonly IdmlLayoutTextFrame[],
  stories: Readonly<Record<string, IdmlLayoutStory>>,
): void {
  const byStory = new Map<string, number[]>()
  frames.forEach((frame, index) => {
    byStory.set(frame.story, [...(byStory.get(frame.story) ?? []), index])
  })
  for (const [storyId, indexes] of byStory) {
    const story = stories[storyId]
    if (!story) continue
    const byId = new Map(indexes.map((index) => [frames[index]!.id, index]))
    const placed = new Set<number>()
    const follow = (start: number): void => {
      let current: number | undefined = start
      while (current !== undefined && !placed.has(current)) {
        placed.add(current)
        story.frames.push(current)
        const next: string | undefined = frames[current]!.next
        current = next ? byId.get(next) : undefined
      }
    }
    for (const index of indexes) {
      const previous = frames[index]!.previous
      if (!previous || !byId.has(previous)) follow(index)
    }
    // A thread that loops back on itself has no head; keep its frames anyway.
    for (const index of indexes) follow(index)
  }
}

/**
 * The master page a page takes its items from, and how far those items move
 * to land on it. A page takes the master page on its own side of the spine.
 *
 * Master items are placed in the page's inner coordinates, and a page's inner
 * zero point is not its corner, so the shift is the transform's translation
 * plus the difference between the two pages' zero points.
 */
export function idmlLayoutMasterPage(
  model: IdmlLayoutModel,
  page: IdmlLayoutPage,
): { readonly page: IdmlLayoutPage; readonly dx: number; readonly dy: number } | undefined {
  const master = page.master ? model.masters[page.master] : undefined
  const masterPage = master
    && (page.side === "left" ? master.pages[0] : master.pages[master.pages.length - 1])
  if (!masterPage) return undefined
  return {
    page: masterPage,
    dx: Math.round((page.masterOffset[0] + masterPage.origin[0]) * 100) / 100,
    dy: Math.round((page.masterOffset[1] + masterPage.origin[1]) * 100) / 100,
  }
}

/** Every paragraph range in the model, the ones in table cells and footnotes included. */
export function forEachIdmlLayoutParagraph(
  model: IdmlLayoutModel,
  visit: (paragraph: IdmlLayoutParagraph, story: IdmlLayoutStory) => void,
): void {
  const walk = (paragraphs: readonly IdmlLayoutParagraph[], story: IdmlLayoutStory): void => {
    for (const paragraph of paragraphs) {
      visit(paragraph, story)
      for (const item of paragraph.items) {
        for (const nested of nestedParagraphs(item)) walk(nested, story)
      }
    }
  }
  for (const story of Object.values(model.stories)) walk(story.paragraphs, story)
}

function nestedParagraphs(item: IdmlLayoutInline): readonly (readonly IdmlLayoutParagraph[])[] {
  if (item.kind === "footnote") return [item.paragraphs]
  if (item.kind === "table") return item.table.cells.map((cell) => cell.paragraphs)
  return []
}
