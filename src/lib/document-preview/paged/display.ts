// What the composer hands the drawing code: one flat list per page, plain
// data so it crosses from the worker in one message. Lengths are points, in
// the page's own coordinates (top-left corner at 0,0).

/** How a run of text looks. Sent once per format, then named by id. */
export interface DisplayFormat {
  readonly id: number
  readonly family: string
  readonly style: string
  readonly ligatures: boolean
  readonly size: number
  readonly horizontalScale: number
  readonly tracking: number
  /** Points above the baseline. */
  readonly shift: number
  readonly skew: number
  readonly color: string
  /** An outline drawn behind the glyphs: its colour, and its width in points. */
  readonly stroke?: string
  readonly strokeWidth?: number
  readonly underline: boolean
  readonly strike: boolean
}

export interface DisplayRun {
  readonly x: number
  readonly text: string
  /** A `DisplayFormat` id. */
  readonly format: number
  /** Points added to each space of the run. */
  readonly wordSpacing: number
  /** The line's letter spacing and glyph scale apply to this run. */
  readonly elastic: boolean
}

export interface DisplayLine {
  readonly op: "line"
  /** The baseline. */
  readonly y: number
  /** `memberPath#elementPath` of the paragraph range the line belongs to, for text a cell holds. */
  readonly key?: string
  /** The range's slot the line starts in, or -1. */
  readonly slot: number
  /** The range's slot the line ends in, or -1. A line can hold several (a verse number, then its text). */
  readonly lastSlot: number
  /** Left and right edge of the line's text, and the distance to the baseline above: the box a click or a highlight takes. */
  readonly left: number
  readonly right: number
  readonly height: number
  readonly letterSpacing: number
  readonly glyphScale: number
  readonly runs: readonly DisplayRun[]
}

export type DisplayOp =
  | DisplayLine
  | {
      readonly op: "path"
      /** SVG path data. */
      readonly d: string
      readonly dx: number
      readonly dy: number
      readonly fill?: string
      readonly stroke?: string
      readonly strokeWidth?: number
    }
  | { readonly op: "rect"; readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly fill: string }
  | { readonly op: "rule"; readonly x1: number; readonly x2: number; readonly y: number; readonly weight: number; readonly color: string }
  | {
      readonly op: "image"
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
      /** A `data:` URL; absent for a picture the package only links to. */
      readonly href?: string
      readonly name: string
    }

/** Why a page is not drawn as InDesign would draw it. */
export type DisplayNote =
  /** Text that does not fit its frames, set on a page the document does not have. */
  | "overset"
  /** A picture the package links to and does not contain. */
  | "linked-image"
  /** Something the composer does not set: the page shows it roughly or leaves it out. */
  | "unsupported"

export interface DisplayPage {
  readonly index: number
  /** Back to front. */
  readonly ops: readonly DisplayOp[]
  readonly notes: readonly DisplayNote[]
  /** What the composer could not set here, by InDesign's name for it. */
  readonly unsupported: readonly string[]
}

export interface DisplayPageBox {
  readonly width: number
  readonly height: number
  /** The page label InDesign shows. */
  readonly name: string
  /** Pages of one spread share this number; a page added for overset text has -1. */
  readonly spread: number
  readonly side: "left" | "right"
}
