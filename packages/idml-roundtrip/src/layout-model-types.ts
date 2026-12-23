/**
 * The page-layout view of an IDML package: what a composer needs to set the
 * package's text on its pages, and nothing it does not. Every value is plain
 * data (no XML nodes), so the model can live in a worker for the life of a
 * preview and be patched in place.
 *
 * Lengths are points. Boxes are in the coordinates of the page they sit on,
 * with the page's top-left corner at 0,0.
 */

export interface IdmlLayoutTabStop {
  readonly position: number
  /** LeftAlign | CenterAlign | RightAlign | CharacterAlign */
  readonly alignment: string
  readonly leader: string
}

/**
 * Text formatting as IDML names it (attribute name, first letter lowered).
 * Absent means "inherit". A paragraph style carries both paragraph and
 * character attributes; a character style only the ones it sets.
 */
export interface IdmlLayoutTextProps {
  appliedFont?: string
  fontStyle?: string
  pointSize?: number
  leading?: number | "auto"
  autoLeading?: number
  horizontalScale?: number
  verticalScale?: number
  tracking?: number
  baselineShift?: number
  skew?: number
  capitalization?: string
  position?: string
  fillColor?: string
  fillTint?: number
  strokeColor?: string
  strokeTint?: number
  strokeWeight?: number
  underline?: boolean
  strikeThru?: boolean
  noBreak?: boolean
  ligatures?: boolean
  paragraphBreakType?: string

  justification?: string
  firstLineIndent?: number
  leftIndent?: number
  rightIndent?: number
  lastLineIndent?: number
  spaceBefore?: number
  spaceAfter?: number
  /** Space between two paragraphs of this style, in place of space after and before. -1: not set. */
  sameParaStyleSpacing?: number
  dropCapCharacters?: number
  dropCapLines?: number
  keepWithNext?: number
  keepLinesTogether?: boolean
  keepAllLinesTogether?: boolean
  keepFirstLines?: number
  keepLastLines?: number
  startParagraph?: string
  hyphenation?: boolean
  hyphenateAfterFirst?: number
  hyphenateBeforeLast?: number
  hyphenateWordsLongerThan?: number
  minimumWordSpacing?: number
  desiredWordSpacing?: number
  maximumWordSpacing?: number
  minimumLetterSpacing?: number
  desiredLetterSpacing?: number
  maximumLetterSpacing?: number
  minimumGlyphScaling?: number
  desiredGlyphScaling?: number
  maximumGlyphScaling?: number
  tabList?: readonly IdmlLayoutTabStop[]
  spanColumnType?: string
  bulletsAndNumberingListType?: string
  bulletChar?: number
  bulletsTextAfter?: string
  numberingExpression?: string

  ruleAbove?: boolean
  ruleAboveLineWeight?: number
  ruleAboveTint?: number
  ruleAboveOffset?: number
  ruleAboveLeftIndent?: number
  ruleAboveRightIndent?: number
  ruleAboveWidth?: string
  ruleAboveColor?: string
  ruleBelow?: boolean
  ruleBelowLineWeight?: number
  ruleBelowTint?: number
  ruleBelowOffset?: number
  ruleBelowLeftIndent?: number
  ruleBelowRightIndent?: number
  ruleBelowWidth?: string
  ruleBelowColor?: string
  paragraphShadingOn?: boolean
  paragraphShadingColor?: string
  paragraphShadingTint?: number
  paragraphShadingWidth?: string
  paragraphShadingLeftOffset?: number
  paragraphShadingRightOffset?: number
  paragraphShadingTopOffset?: number
  paragraphShadingBottomOffset?: number
}

/** What a run of inline content inherits its look from. */
export interface IdmlLayoutRunStyle {
  /** `AppliedCharacterStyle` of the enclosing CharacterStyleRange. */
  readonly style: string
  /** Formatting set on the range itself, over its character style. */
  readonly props?: IdmlLayoutTextProps
}

/** `<?ACE n?>` special characters InDesign fills in while composing. */
export type IdmlLayoutMarker =
  | "page-number"
  | "section-marker"
  | "right-indent-tab"
  | "indent-here"
  | "end-nested-style"
  | "footnote-number"
  | "other"

export type IdmlLayoutInline =
  | (IdmlLayoutRunStyle & {
      readonly kind: "text"
      /** Mutable: a translation patch replaces the text of an editable slot. */
      text: string
      /** The engine's slot index inside this paragraph range. */
      readonly slot: number
      readonly editable: boolean
    })
  | (IdmlLayoutRunStyle & { readonly kind: "break" })
  | (IdmlLayoutRunStyle & { readonly kind: "tab" })
  | (IdmlLayoutRunStyle & { readonly kind: "marker"; readonly marker: IdmlLayoutMarker })
  | (IdmlLayoutRunStyle & {
      readonly kind: "variable"
      readonly variable: string
      /** The text InDesign last computed; used when the variable cannot be evaluated. */
      readonly resultText: string
    })
  | (IdmlLayoutRunStyle & {
      readonly kind: "footnote"
      readonly paragraphs: readonly IdmlLayoutParagraph[]
    })
  | (IdmlLayoutRunStyle & { readonly kind: "table"; readonly table: IdmlLayoutTable })
  | (IdmlLayoutRunStyle & {
      readonly kind: "object"
      readonly object: IdmlLayoutAnchoredObject
    })
  | { readonly kind: "unsupported"; readonly name: string }

/**
 * One `ParagraphStyleRange`. It is the engine's translation unit, so it is
 * keyed the way an `IdmlLocator` is: story member path + element path. It can
 * hold several real paragraphs, separated by `break` items.
 */
export interface IdmlLayoutParagraph {
  readonly elementPath: string
  readonly style: string
  readonly props?: IdmlLayoutTextProps
  readonly items: IdmlLayoutInline[]
}

export interface IdmlLayoutCell {
  readonly row: number
  readonly column: number
  readonly rowSpan: number
  readonly columnSpan: number
  /** top, left, bottom, right */
  readonly insets: readonly [number, number, number, number]
  readonly fill?: string
  readonly paragraphs: readonly IdmlLayoutParagraph[]
}

export interface IdmlLayoutTable {
  readonly columnWidths: readonly number[]
  /** The smallest height of each row; a row grows to fit its cells. */
  readonly rowHeights: readonly number[]
  readonly headerRows: number
  readonly cells: readonly IdmlLayoutCell[]
}

export interface IdmlLayoutStory {
  readonly id: string
  readonly memberPath: string
  readonly paragraphs: readonly IdmlLayoutParagraph[]
  /** Indexes into `model.frames`, in thread order. */
  readonly frames: number[]
}

export interface IdmlLayoutBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface IdmlLayoutWrap {
  /** BoundingBoxTextWrap | JumpObjectTextWrap | NextColumnTextWrap | Contour */
  readonly mode: string
  readonly side: string
  /** top, left, bottom, right */
  readonly offsets: readonly [number, number, number, number]
}

export interface IdmlLayoutTextFrame {
  readonly id: string
  readonly story: string
  readonly previous?: string
  readonly next?: string
  /** Index into `model.pages`, or -1 for a frame on a master or inside a story. */
  readonly page: number
  readonly box: IdmlLayoutBox
  /** The frame is rotated or sheared; it is set as its bounding box. */
  readonly rotated: boolean
  /** top, left, bottom, right */
  readonly insets: readonly [number, number, number, number]
  readonly columns: number
  readonly gutter: number
  /** AscentOffset | CapHeight | LeadingOffset | EmboxHeight | XHeight | FixedHeight */
  readonly firstBaseline: string
  readonly minimumFirstBaseline: number
  /** TopAlign | CenterAlign | BottomAlign | JustifyAlign */
  readonly verticalJustification: string
  readonly ignoreWrap: boolean
}

export interface IdmlLayoutImage {
  /** File name of the linked picture. */
  readonly name: string
  /** A `data:` URL when the picture is embedded in the package. */
  readonly href?: string
  readonly box: IdmlLayoutBox
}

interface IdmlLayoutItemBase {
  readonly id: string
  /** Ids of the groups this item sits in, outermost first. */
  readonly groups?: readonly string[]
  readonly box: IdmlLayoutBox
  /** CSS colours, already tinted. */
  readonly fill?: string
  readonly stroke?: string
  readonly strokeWeight?: number
  readonly wrap?: IdmlLayoutWrap
}

export type IdmlLayoutPageItem =
  | (IdmlLayoutItemBase & {
      readonly kind: "text"
      /** Index into `model.frames`. */
      readonly frame: number
    })
  | (IdmlLayoutItemBase & {
      readonly kind: "shape"
      /** SVG path data in page coordinates. */
      readonly path: string
      readonly image?: IdmlLayoutImage
    })

/** A frame or shape that rides in the text, sized in its own coordinates. */
export interface IdmlLayoutAnchoredObject {
  /** InlinePosition | AboveLine | Anchored */
  readonly position: string
  readonly width: number
  readonly height: number
  /** Drawn with the object's top-left corner at 0,0. */
  readonly items: readonly IdmlLayoutPageItem[]
}

export interface IdmlLayoutPage {
  readonly id: string
  /** The page label InDesign shows ("5", "iv"). */
  readonly name: string
  /** Index of the spread (or master spread) the page belongs to. */
  readonly spread: number
  /** Which side of the spine: picks the master page the page takes its items from. */
  readonly side: "left" | "right"
  readonly width: number
  readonly height: number
  /** The page's left edge, measured from its spread's left edge. */
  readonly spreadX: number
  /** top, left, bottom, right */
  readonly margins: readonly [number, number, number, number]
  readonly master?: string
  /**
   * `MasterPageTransform`'s translation less the page's own zero point (the
   * left and top of `GeometricBounds`). Read it through `idmlLayoutMasterPage`,
   * which adds the master page's zero point to get the shift in page coordinates.
   */
  readonly masterOffset: readonly [number, number]
  /** The left and top of `GeometricBounds`: the page corner in the page's inner coordinates. */
  readonly origin: readonly [number, number]
  /** Master items this page replaced with its own. */
  readonly overrides: readonly string[]
  /** Back to front. */
  readonly items: readonly IdmlLayoutPageItem[]
}

export interface IdmlLayoutMaster {
  readonly id: string
  readonly name: string
  readonly pages: readonly IdmlLayoutPage[]
}

export interface IdmlLayoutTextVariable {
  readonly id: string
  readonly name: string
  /** MatchParagraphStyleType | MatchCharacterStyleType | CustomTextType | … */
  readonly type: string
  /** The paragraph or character style a running header copies text from. */
  readonly appliedStyle?: string
  /** FirstOnPage | LastOnPage */
  readonly searchStrategy?: string
  readonly textBefore: string
  readonly textAfter: string
  readonly changeCase?: string
  readonly deleteEndPunctuation: boolean
  /** Literal text of a custom variable. */
  readonly contents?: string
}

export interface IdmlLayoutFont {
  readonly family: string
  readonly style: string
  readonly postScriptName: string
  readonly type: string
}

export interface IdmlLayoutTextDefaults {
  readonly superscriptSize: number
  readonly superscriptPosition: number
  readonly subscriptSize: number
  readonly subscriptPosition: number
  readonly smallCapSize: number
}

export interface IdmlLayoutModel {
  /** Document pages in reading order. */
  readonly pages: readonly IdmlLayoutPage[]
  readonly masters: Readonly<Record<string, IdmlLayoutMaster>>
  /** Every text frame: on a page, on a master, or anchored in a story. */
  readonly frames: readonly IdmlLayoutTextFrame[]
  readonly stories: Readonly<Record<string, IdmlLayoutStory>>
  /** Flattened through `BasedOn`, the root paragraph style included. */
  readonly paragraphStyles: Readonly<Record<string, IdmlLayoutTextProps>>
  /** Flattened through `BasedOn`; only what the chain sets. */
  readonly characterStyles: Readonly<Record<string, IdmlLayoutTextProps>>
  /** Swatch id to CSS colour. A swatch that paints nothing is absent. */
  readonly colors: Readonly<Record<string, string>>
  readonly textVariables: Readonly<Record<string, IdmlLayoutTextVariable>>
  readonly fonts: readonly IdmlLayoutFont[]
  readonly defaults: IdmlLayoutTextDefaults
}

/** The key a unit locator and a model paragraph share. */
export function idmlLayoutParagraphKey(memberPath: string, elementPath: string): string {
  return `${memberPath}#${elementPath}`
}
