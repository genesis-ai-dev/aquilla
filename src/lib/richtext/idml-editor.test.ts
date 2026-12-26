import { createHash } from "node:crypto"
import { Editor } from "@tiptap/core"
import StarterKit from "@tiptap/starter-kit"
import { afterEach, describe, expect, it, vi } from "vitest"
import { validateIdmlTranslation, type IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import { sanitizeIdmlEditorHtml } from "@/lib/richtext/editor-content"
import {
  IDML_PARAGRAPH_NODE_NAME,
  IDML_SLOT_NODE_NAME,
  IDML_TOKEN_NODE_NAME,
  editableIdmlRangesIn,
  hasIdmlCellMetadata,
  idmlDeletionRange,
  idmlBoundarySlotPosition,
  idmlEditablePlainOffsetPosition,
  idmlEditableSlotOffsetPosition,
  idmlEditorExtensions,
  prepareIdmlEditorContent,
  resolveIdmlEditorConfiguration,
  sanitizeIdmlSlotInsertion,
  serializeIdmlEditorDocument,
  validateIdmlEditorCommit,
  type IdmlEditorConfiguration,
} from "@/lib/richtext/idml-editor"

const STYLE_BODY = "CharacterStyle/Body"
const STYLE_LOCKED = "CharacterStyle/Automatic"
const SOURCE_HTML =
  `<p data-idml-version="2">`
  + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">Alpha&nbsp;one</span>`
  + `<span data-idml-token="0" data-idml-token-kind="tab" data-idml-protected="token" contenteditable="false"></span>`
  + `<span data-idml-slot="1" data-idml-character-style="${STYLE_LOCKED}" data-idml-protected="slot" contenteditable="false">LOCK</span>`
  + `</p>`

const METADATA: IdmlFormatMetadataV2 = {
  version: 2,
  slotCount: 2,
  editableSlotIndexes: [0],
  protectedTokenCount: 1,
  anchorSequenceHash: createHash("sha256").update([
    `slot:0:editable:${STYLE_BODY}`,
    "token:0:tab",
    `slot:1:locked:${STYLE_LOCKED}`,
  ].join("\u0000")).digest("hex"),
}

const CONFIGURATION = {
  kind: "ready",
  context: { sourceHtml: SOURCE_HTML, metadata: METADATA },
} satisfies IdmlEditorConfiguration

const SINGLE_SLOT_SOURCE =
  `<p data-idml-version="2">`
  + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">Alpha</span>`
  + `</p>`

const SINGLE_SLOT_CONFIGURATION = {
  kind: "ready",
  context: {
    sourceHtml: SINGLE_SLOT_SOURCE,
    metadata: {
      version: 2,
      slotCount: 1,
      editableSlotIndexes: [0],
      protectedTokenCount: 0,
      anchorSequenceHash: createHash("sha256")
        .update(`slot:0:editable:${STYLE_BODY}`)
        .digest("hex"),
    },
  },
} satisfies IdmlEditorConfiguration

// AQU-1174: Biblica's English InDesign templates set the apostrophe inside a
// possessive as its own "source serif" character run, so "Israelʼs covenant
// history" imports as three slots with a one-character run in the middle.
const STYLE_GLUE = "CharacterStyle/source%20serif"
const GLUE_SOURCE =
  `<p data-idml-version="2">`
  + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">Israel</span>`
  + `<span data-idml-slot="1" data-idml-character-style="${STYLE_GLUE}" data-idml-protected="slot">ʼ</span>`
  + `<span data-idml-slot="2" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">s covenant history</span>`
  + `</p>`

const GLUE_METADATA: IdmlFormatMetadataV2 = {
  version: 2,
  slotCount: 3,
  editableSlotIndexes: [0, 1, 2],
  protectedTokenCount: 0,
  anchorSequenceHash: createHash("sha256").update([
    `slot:0:editable:${STYLE_BODY}`,
    `slot:1:editable:${STYLE_GLUE}`,
    `slot:2:editable:${STYLE_BODY}`,
  ].join("\u0000")).digest("hex"),
}

const GLUE_CONTEXT = { sourceHtml: GLUE_SOURCE, metadata: GLUE_METADATA }

/** The same cell after an AI draft copied the English glue into slot 1. */
const GLUE_TARGET =
  `<p data-idml-version="2">`
  + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">इस्राएल</span>`
  + `<span data-idml-slot="1" data-idml-character-style="${STYLE_GLUE}" data-idml-protected="slot">ʼ</span>`
  + `<span data-idml-slot="2" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">चा इतिहास</span>`
  + `</p>`

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

function createEditor(
  onRejected = vi.fn(),
  html = SOURCE_HTML,
  context = CONFIGURATION.context,
): Editor {
  const editor = new Editor({
    content: html,
    extensions: [
      StarterKit.configure({
        document: false,
        heading: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
      }),
      ...idmlEditorExtensions({
        context,
        onRejected,
      }),
    ],
  })
  editors.push(editor)
  return editor
}

function nodePosition(editor: Editor, name: string, ordinal = 0): number {
  let seen = 0
  let found = -1
  editor.state.doc.descendants((node, position) => {
    if (found >= 0) return false
    if (node.type.name !== name) return true
    if (seen === ordinal) {
      found = position
      return false
    }
    seen += 1
    return true
  })
  if (found < 0) throw new Error(`Missing ${name} #${ordinal}`)
  return found
}

describe("IDML editor sanitation and configuration", () => {
  it("preserves only the exact IDML attribute vocabulary and DOM-serialized NBSP", () => {
    const dirty = SOURCE_HTML
      .replace("<p ", `<p class="fake" onclick="alert(1)" `)
      .replace(
        `data-idml-protected="slot"`,
        `data-idml-protected="slot" style="color:red" data-not-idml="drop"`,
      )
    const template = document.createElement("template")
    template.innerHTML = dirty
    const domSerialized = template.innerHTML
    const safe = sanitizeIdmlEditorHtml(domSerialized)

    expect(safe).not.toMatch(/onclick|(?:^|\s)style=|class=|data-not-idml/)
    const result = validateIdmlTranslation(SOURCE_HTML, safe, METADATA)
    expect(result).toEqual({
      valid: true,
      diagnostics: [],
      slots: ["Alpha\u00a0one", "LOCK"],
    })
  })

  it("builds an empty target only for a genuinely untranslated cell", () => {
    const prepared = prepareIdmlEditorContent(CONFIGURATION, undefined, "")
    expect(prepared.error).toBeNull()
    expect(prepared.html).not.toContain("Alpha")
    expect(prepared.html).toContain("LOCK")
    expect(validateIdmlTranslation(SOURCE_HTML, prepared.html, METADATA).valid).toBe(true)

    const legacyPlainOnly = prepareIdmlEditorContent(CONFIGURATION, undefined, "translated")
    expect(legacyPlainOnly.error).toMatch(/plain text but no formatting anchors/i)
  })

  it("opens a target whose slots survived an extra protected line break", () => {
    const source =
      `<p data-idml-version="2">`
      + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">Alpha</span>`
      + `<span data-idml-slot="1" data-idml-character-style="${STYLE_LOCKED}" data-idml-protected="slot" contenteditable="false">LOCK</span>`
      + `</p>`
    const target =
      `<p data-idml-version="2">`
      + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">Beta</span>`
      + `<span data-idml-slot="1" data-idml-character-style="${STYLE_LOCKED}" data-idml-protected="slot" contenteditable="false">LOCK</span>`
      + `<br data-idml-token="0" data-idml-token-kind="br" data-idml-protected="token" contenteditable="false">`
      + `</p>`
    const metadata: IdmlFormatMetadataV2 = {
      version: 2,
      slotCount: 2,
      editableSlotIndexes: [0],
      protectedTokenCount: 0,
      anchorSequenceHash: createHash("sha256").update([
        `slot:0:editable:${STYLE_BODY}`,
        `slot:1:locked:${STYLE_LOCKED}`,
      ].join("\u0000")).digest("hex"),
    }
    const prepared = prepareIdmlEditorContent(
      { kind: "ready", context: { sourceHtml: source, metadata } },
      target,
      "BetaLOCK\n",
    )
    expect(prepared.error).toBeNull()
    expect(prepared.html).toContain("Beta")
    expect(prepared.html).not.toContain("data-idml-token")
    expect(validateIdmlTranslation(source, prepared.html, metadata).valid).toBe(true)
  })

  it("carries a display-only Bold/Italic catalog from cell metadata", () => {
    const configuration = resolveIdmlEditorConfiguration(
      {
        idml: METADATA,
        idmlStyleDisplay: { "CharacterStyle/Emphasis": { bold: false, italic: true } },
      },
      SOURCE_HTML,
    )
    expect(configuration).toMatchObject({
      kind: "ready",
      context: {
        styleCatalog: { "CharacterStyle/Emphasis": { bold: false, italic: true } },
      },
    })
  })

  it("carries the paragraph style used for Treasure Hunt heading display", () => {
    const configuration = resolveIdmlEditorConfiguration(
      {
        idml: METADATA,
        biblica: { paragraphStyle: "ParagraphStyle/!meta_hunt_head" },
      },
      SOURCE_HTML,
    )
    expect(configuration).toMatchObject({
      kind: "ready",
      context: { paragraphStyleId: "ParagraphStyle/!meta_hunt_head" },
    })
  })

  it("fails closed for unsupported metadata instead of selecting the generic editor", () => {
    expect(hasIdmlCellMetadata({ idml: null })).toBe(true)
    expect(hasIdmlCellMetadata({ format: "idml" })).toBe(false)
    const future = resolveIdmlEditorConfiguration(
      { idml: { ...METADATA, version: 3 } },
      SOURCE_HTML,
    )
    expect(future).toMatchObject({ kind: "error" })
    expect(future && "error" in future ? future.error : "").toMatch(/newer metadata version/i)
  })

  it("blocks invalid HTML at the final commit boundary", () => {
    expect(validateIdmlEditorCommit(CONFIGURATION, SOURCE_HTML)).toBeNull()
    expect(validateIdmlEditorCommit(
      CONFIGURATION,
      SOURCE_HTML.replace("data-idml-slot=\"0\"", "data-idml-slot=\"9\""),
    )).toMatch(/IDML slot 9/i)
    expect(validateIdmlEditorCommit(
      { kind: "error", error: "repair required" },
      "<p>plain text</p>",
    )).toBe("repair required")
  })
})

describe("IDML ProseMirror transaction guard", () => {
  it("maps a read-surface slot offset to the matching ProseMirror position", () => {
    const editor = createEditor()
    const slotPosition = nodePosition(editor, IDML_SLOT_NODE_NAME)
    expect(idmlEditableSlotOffsetPosition(editor.state.doc, 0, 5)).toBe(slotPosition + 6)
    expect(idmlEditableSlotOffsetPosition(editor.state.doc, 0, 5_000)).toBe(
      slotPosition + 1 + editor.state.doc.nodeAt(slotPosition)!.content.size,
    )
    expect(idmlEditableSlotOffsetPosition(editor.state.doc, 1, 0)).toBeNull()
    expect(idmlEditablePlainOffsetPosition(editor.state.doc, 5)).toBe(slotPosition + 6)
  })

  it("accepts text, bare line breaks, undo, and redo without changing anchors", () => {
    const rejected = vi.fn()
    const editor = createEditor(rejected)
    if (serializeIdmlEditorDocument(editor.state.doc) === null) {
      throw new Error(JSON.stringify(editor.state.doc.toJSON()))
    }
    const slotPosition = nodePosition(editor, IDML_SLOT_NODE_NAME)
    const slot = editor.state.doc.nodeAt(slotPosition)
    expect(slot).toBeTruthy()

    const textTransaction = editor.state.tr.insertText(
      "Bonjour\u00a0monde",
      slotPosition + 1,
      slotPosition + 1 + (slot?.content.size ?? 0),
    )
    const textCandidate = serializeIdmlEditorDocument(textTransaction.doc)
    if (textCandidate === null) throw new Error(JSON.stringify(textTransaction.doc.toJSON()))
    const textValidation = validateIdmlTranslation(SOURCE_HTML, textCandidate, METADATA)
    if (!textValidation.valid) {
      throw new Error(JSON.stringify({ textCandidate, diagnostics: textValidation.diagnostics }))
    }
    editor.view.dispatch(textTransaction)
    expect(serializeIdmlEditorDocument(editor.state.doc)).not.toBeNull()
    const updatedSlot = editor.state.doc.nodeAt(slotPosition)
    editor.view.dispatch(
      editor.state.tr.insert(
        slotPosition + 1 + (updatedSlot?.content.size ?? 0),
        editor.state.schema.nodes.hardBreak.create(),
      ),
    )

    const edited = serializeIdmlEditorDocument(editor.state.doc)
    if (edited === null) {
      throw new Error(JSON.stringify({
        doc: editor.state.doc.toJSON(),
        rejected: rejected.mock.calls,
      }))
    }
    expect(edited).toContain("Bonjour\u00a0monde<br>")
    expect(edited && validateIdmlTranslation(SOURCE_HTML, edited, METADATA).valid).toBe(true)
    expect(rejected).not.toHaveBeenCalled()

    expect(editor.commands.undo()).toBe(true)
    expect(editor.commands.redo()).toBe(true)
    expect(serializeIdmlEditorDocument(editor.state.doc)).toBe(edited)
    expect(rejected).not.toHaveBeenCalled()
  })

  it.each([
    ["renumbering a slot", (editor: Editor) => {
      const position = nodePosition(editor, IDML_SLOT_NODE_NAME)
      const node = editor.state.doc.nodeAt(position)!
      editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, {
        ...node.attrs,
        slot: 9,
      }))
    }],
    ["changing a character style", (editor: Editor) => {
      const position = nodePosition(editor, IDML_SLOT_NODE_NAME)
      const node = editor.state.doc.nodeAt(position)!
      editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, {
        ...node.attrs,
        characterStyle: "CharacterStyle/Other",
      }))
    }],
    ["deleting a token", (editor: Editor) => {
      const position = nodePosition(editor, IDML_TOKEN_NODE_NAME)
      const node = editor.state.doc.nodeAt(position)!
      editor.view.dispatch(editor.state.tr.delete(position, position + node.nodeSize))
    }],
    ["duplicating a token", (editor: Editor) => {
      const position = nodePosition(editor, IDML_TOKEN_NODE_NAME)
      const node = editor.state.doc.nodeAt(position)!
      editor.view.dispatch(editor.state.tr.insert(position, node.copy()))
    }],
    ["reordering a token", (editor: Editor) => {
      const tokenPosition = nodePosition(editor, IDML_TOKEN_NODE_NAME)
      const token = editor.state.doc.nodeAt(tokenPosition)!
      const secondSlotPosition = nodePosition(editor, IDML_SLOT_NODE_NAME, 1)
      const secondSlot = editor.state.doc.nodeAt(secondSlotPosition)!
      const transaction = editor.state.tr.delete(
        tokenPosition,
        tokenPosition + token.nodeSize,
      )
      transaction.insert(
        transaction.mapping.map(secondSlotPosition + secondSlot.nodeSize),
        token,
      )
      editor.view.dispatch(transaction)
    }],
  ])("rejects %s", (_label, mutate) => {
    const rejected = vi.fn()
    const editor = createEditor(rejected)
    const before = editor.state.doc.toJSON()

    mutate(editor)

    expect(editor.state.doc.toJSON()).toEqual(before)
    expect(rejected).toHaveBeenCalledTimes(1)
  })
})

// AQU-740: deletion cannot be left to the browser — removing a slot's last
// character makes it drop the emptied span, which the guard refuses as anchor
// removal, so deletion ranges are computed against the document instead.
describe("IDML deletion ranges", () => {
  it("confines a range to the editable slots it covers", () => {
    const editor = createEditor(vi.fn())
    const slotStart = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    const slotEnd = slotStart + editor.state.doc.nodeAt(slotStart - 1)!.content.size

    // A whole-document range keeps only the editable slot's text: the tab token
    // and the locked "LOCK" slot are structure, not the translator's content.
    expect(editableIdmlRangesIn(editor.state.doc, 0, editor.state.doc.content.size))
      .toEqual([{ from: slotStart, to: slotEnd }])
    // A range covering only protected anchors has nothing to write over.
    expect(editableIdmlRangesIn(editor.state.doc, slotEnd + 1, editor.state.doc.content.size))
      .toEqual([])
  })

  it("deletes within a slot and never past its protected edges", () => {
    const editor = createEditor(vi.fn())
    const slotStart = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    const slotEnd = slotStart + editor.state.doc.nodeAt(slotStart - 1)!.content.size
    const rangeAt = (
      position: number,
      direction: "backward" | "forward",
      granularity: "character" | "word" | "line" = "character",
    ) => {
      editor.commands.setTextSelection(position)
      return idmlDeletionRange(editor.state.doc, editor.state.selection, direction, granularity)
    }

    expect(rangeAt(slotEnd, "backward")).toEqual({ from: slotEnd - 1, to: slotEnd })
    expect(rangeAt(slotStart, "forward")).toEqual({ from: slotStart, to: slotStart + 1 })
    // Backspace at the slot start and Delete at its end would take protected
    // structure with them, so they delete nothing at all.
    expect(rangeAt(slotStart, "backward")).toBeNull()
    expect(rangeAt(slotEnd, "forward")).toBeNull()
    // "Alpha one" — one word back from the end.
    expect(rangeAt(slotEnd, "backward", "word")).toEqual({ from: slotEnd - 3, to: slotEnd })
    expect(rangeAt(slotEnd, "backward", "line")).toEqual({ from: slotStart, to: slotEnd })
  })

  it("deletes an adjacent word together with whitespace beside the caret", () => {
    const targetHtml = SINGLE_SLOT_SOURCE.replace(">Alpha</span>", ">alpha beta </span>")
    const editor = createEditor(
      vi.fn(),
      targetHtml,
      SINGLE_SLOT_CONFIGURATION.context,
    )
    const slotStart = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    const slotEnd = slotStart + editor.state.doc.nodeAt(slotStart - 1)!.content.size

    editor.commands.setTextSelection(slotEnd)
    expect(idmlDeletionRange(editor.state.doc, editor.state.selection, "backward", "word"))
      .toEqual({ from: slotStart + "alpha ".length, to: slotEnd })

    editor.commands.setTextSelection(slotStart + "alpha".length)
    expect(idmlDeletionRange(editor.state.doc, editor.state.selection, "forward", "word"))
      .toEqual({ from: slotStart + "alpha".length, to: slotEnd })
  })

  // AQU-1174: a one-character style run — Biblica's "source serif" apostrophe
  // glue — is its own slot. Clicking just after it lands the caret at the START
  // of the next slot, where deletion used to find nothing and Backspace did
  // nothing at all, so the character read as locked.
  it("deletes a one-character style run from the caret in the neighbouring slot", () => {
    const editor = createEditor(vi.fn(), GLUE_TARGET, GLUE_CONTEXT)
    const contentStart = (ordinal: number) =>
      nodePosition(editor, IDML_SLOT_NODE_NAME, ordinal) + 1
    const glueStart = contentStart(1)
    const glueEnd = glueStart + editor.state.doc.nodeAt(glueStart - 1)!.content.size
    const nextStart = contentStart(2)

    editor.commands.setTextSelection(nextStart)
    const backward = idmlDeletionRange(
      editor.state.doc,
      editor.state.selection,
      "backward",
      "character",
    )
    expect(backward).toEqual({ from: glueStart, to: glueEnd })

    // Delete from the end of the word before it reaches the glue the same way.
    const previousEnd = contentStart(0) + editor.state.doc.nodeAt(contentStart(0) - 1)!.content.size
    editor.commands.setTextSelection(previousEnd)
    expect(idmlDeletionRange(editor.state.doc, editor.state.selection, "forward", "character"))
      .toEqual({ from: glueStart, to: glueEnd })

    // Applying it empties the slot and keeps the protected anchor sequence, so
    // the guard accepts the transaction instead of raising the structure error.
    editor.view.dispatch(editor.state.tr.delete(backward!.from, backward!.to))
    const html = serializeIdmlEditorDocument(editor.state.doc)
    expect(html).not.toContain("ʼ")
    expect(validateIdmlTranslation(GLUE_SOURCE, html!, GLUE_METADATA).valid).toBe(true)
  })

  it("steps over a whole grapheme rather than half a surrogate pair", () => {
    const editor = createEditor(vi.fn())
    const slotStart = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    const slot = editor.state.doc.nodeAt(slotStart - 1)!
    editor.commands.insertContentAt(
      { from: slotStart, to: slotStart + slot.content.size },
      "👍🏽",
    )
    const emojiEnd = slotStart + (editor.state.doc.nodeAt(slotStart - 1)?.content.size ?? 0)
    editor.commands.setTextSelection(emojiEnd)

    expect(idmlDeletionRange(editor.state.doc, editor.state.selection, "backward", "character"))
      .toEqual({ from: slotStart, to: emojiEnd })
  })
})

// AQU-740: ProseMirror only appends its trailing-break compensation to
// textblocks; inline IDML slots miss it, so the caret after a trailing <br>
// had no layout box and the browser painted the cursor at the first line.
describe("IDML trailing break caret box", () => {
  it("renders a caret box for a trailing hard break and drops it when text follows", () => {
    const editor = createEditor(vi.fn(), SINGLE_SLOT_SOURCE, SINGLE_SLOT_CONFIGURATION.context)
    const slotStart = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    const slotEnd = slotStart + editor.state.doc.nodeAt(slotStart - 1)!.content.size
    expect(editor.view.dom.querySelector(".idml-trailing-break")).toBeNull()

    editor.view.dispatch(editor.state.tr.insert(slotEnd, editor.state.schema.nodes.hardBreak.create()))
    expect(editor.view.dom.querySelector(".idml-trailing-break")).toBeTruthy()
    // The widget is view-only: exactly the one real break serializes.
    const serialized = serializeIdmlEditorDocument(editor.state.doc)
    expect(serialized?.match(/<br>/g)).toHaveLength(1)
    expect(validateIdmlTranslation(
      SINGLE_SLOT_SOURCE,
      serialized!,
      SINGLE_SLOT_CONFIGURATION.context.metadata,
    ).valid).toBe(true)

    editor.view.dispatch(editor.state.tr.insertText("x", slotEnd + 1))
    expect(editor.view.dom.querySelector(".idml-trailing-break")).toBeNull()
  })

  it("adds no synthetic break while rendered content follows the hard break", () => {
    // Default fixture: the locked "LOCK" slot renders after slot 0, so the
    // break already has a following line box to give the caret.
    const editor = createEditor(vi.fn())
    const slotStart = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    const slotEnd = slotStart + editor.state.doc.nodeAt(slotStart - 1)!.content.size

    editor.view.dispatch(editor.state.tr.insert(slotEnd, editor.state.schema.nodes.hardBreak.create()))
    expect(editor.view.dom.querySelector("span[data-idml-slot=\"0\"] br")).toBeTruthy()
    expect(editor.view.dom.querySelector(".idml-trailing-break")).toBeNull()
  })
})

/**
 * AQU-1962: Anastasia's Russian BSB cells — a space added between two words
 * InDesign split across adjacent character runs ("книги" | "Бытие") merged back
 * together. These assertions hold the invariant on the SCHEMA: a slot document
 * parsed with no parse options keeps the whitespace at a run boundary, so no
 * caller has to remember `preserveWhitespace` to avoid losing a translator's
 * space.
 */
describe("boundary whitespace survives the hydrate round trip (AQU-1962)", () => {
  const BOUNDARY_SOURCE =
    `<p data-idml-version="2">`
    + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">of the book</span>`
    + `<span data-idml-slot="1" data-idml-character-style="${STYLE_GLUE}" data-idml-protected="slot">Genesis</span>`
    + `</p>`

  const BOUNDARY_METADATA: IdmlFormatMetadataV2 = {
    version: 2,
    slotCount: 2,
    editableSlotIndexes: [0, 1],
    protectedTokenCount: 0,
    anchorSequenceHash: createHash("sha256").update([
      `slot:0:editable:${STYLE_BODY}`,
      `slot:1:editable:${STYLE_GLUE}`,
    ].join("\u0000")).digest("hex"),
  }

  const BOUNDARY_CONFIGURATION = {
    kind: "ready",
    context: { sourceHtml: BOUNDARY_SOURCE, metadata: BOUNDARY_METADATA },
  } satisfies IdmlEditorConfiguration

  const targetWith = (first: string, second: string) =>
    `<p data-idml-version="2">`
    + `<span data-idml-slot="0" data-idml-character-style="${STYLE_BODY}" data-idml-protected="slot">${first}</span>`
    + `<span data-idml-slot="1" data-idml-character-style="${STYLE_GLUE}" data-idml-protected="slot">${second}</span>`
    + `</p>`

  const hydrate = (targetHtml: string) => {
    const prepared = prepareIdmlEditorContent(BOUNDARY_CONFIGURATION, targetHtml, "")
    expect(prepared.error).toBeNull()
    const editor = createEditor(vi.fn(), prepared.html, BOUNDARY_CONFIGURATION.context)
    return editor
  }

  it("keeps a space typed at the END of the preceding run", () => {
    const editor = hydrate(targetWith("книги ", "Бытие"))
    expect(serializeIdmlEditorDocument(editor.state.doc))
      .toBe(targetWith("книги ", "Бытие"))
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size)).toBe("книги Бытие")
  })

  it("keeps a space typed at the START of the following run", () => {
    const editor = hydrate(targetWith("книги", " Бытие"))
    expect(serializeIdmlEditorDocument(editor.state.doc))
      .toBe(targetWith("книги", " Бытие"))
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size)).toBe("книги Бытие")
  })

  it("keeps the space across a re-hydrate from a remote revalidate", () => {
    const editor = hydrate(targetWith("книги ", "Бытие"))
    editor.commands.setContent(
      prepareIdmlEditorContent(BOUNDARY_CONFIGURATION, targetWith("книги", " Бытие"), "").html,
    )
    expect(serializeIdmlEditorDocument(editor.state.doc))
      .toBe(targetWith("книги", " Бытие"))
  })

  it("still rejects an edit that changes a protected anchor", () => {
    const onRejected = vi.fn()
    const editor = createEditor(onRejected)
    const locked = nodePosition(editor, IDML_SLOT_NODE_NAME, 1) + 1
    editor.view.dispatch(editor.state.tr.insertText(" ", locked))
    expect(onRejected).toHaveBeenCalled()
  })
})

describe("idmlBoundarySlotPosition (AQU-1962)", () => {
  it("snaps a caret between two runs into the run before it", () => {
    const editor = createEditor(vi.fn(), GLUE_TARGET, GLUE_CONTEXT)
    const slotOne = nodePosition(editor, IDML_SLOT_NODE_NAME)
    const boundary = slotOne + editor.state.doc.nodeAt(slotOne)!.nodeSize
    expect(editor.state.doc.resolve(boundary).parent.type.name)
      .toBe(IDML_PARAGRAPH_NODE_NAME)
    // One position back is inside the preceding run, at its content end.
    expect(idmlBoundarySlotPosition(editor.state.doc, boundary)).toBe(boundary - 1)
  })

  it("takes the following run when the caret opens the paragraph", () => {
    const editor = createEditor(vi.fn(), GLUE_TARGET, GLUE_CONTEXT)
    const first = nodePosition(editor, IDML_SLOT_NODE_NAME)
    expect(idmlBoundarySlotPosition(editor.state.doc, first)).toBe(first + 1)
  })

  it("leaves a caret already inside a run alone", () => {
    const editor = createEditor(vi.fn(), GLUE_TARGET, GLUE_CONTEXT)
    const inside = nodePosition(editor, IDML_SLOT_NODE_NAME) + 1
    expect(idmlBoundarySlotPosition(editor.state.doc, inside)).toBeNull()
  })

  it("resolves nothing at a boundary with no editable run beside it", () => {
    // Default fixture: slot 0, a protected tab token, then the locked slot 1.
    const editor = createEditor()
    const token = nodePosition(editor, IDML_TOKEN_NODE_NAME)
    const afterToken = token + editor.state.doc.nodeAt(token)!.nodeSize
    expect(idmlBoundarySlotPosition(editor.state.doc, afterToken)).toBeNull()
  })
})

describe("sanitizeIdmlSlotInsertion (AQU-758)", () => {
  it("collapses doubled spaces and drops leading/trailing spaces on paste into an empty slot", () => {
    expect(sanitizeIdmlSlotInsertion("  hello   world  ", "", "", "paste")).toBe("hello world")
  })

  it("keeps a single word separator when pasting against existing slot text", () => {
    // Caret sits after "Source" (before = "e"), so a leading space is a real
    // word gap and survives; a doubled interior space is still collapsed.
    expect(sanitizeIdmlSlotInsertion(" Pasted  text", "e", "", "paste")).toBe(" Pasted text")
  })

  it("drops a leading space that would double against a preceding space", () => {
    expect(sanitizeIdmlSlotInsertion(" more", " ", "", "paste")).toBe("more")
  })

  it("preserves line breaks but strips spaces that would abut them", () => {
    expect(sanitizeIdmlSlotInsertion("a \n b", "", "", "paste")).toBe("a\nb")
  })

  it("leaves non-breaking spaces and other Unicode whitespace untouched", () => {
    expect(sanitizeIdmlSlotInsertion("keep nbsp", "x", "y", "paste")).toBe("keep nbsp")
  })

  it("keeps a space typed as the first character of a slot", () => {
    expect(sanitizeIdmlSlotInsertion(" ", "", "", "type")).toBe(" ")
  })

  it("blocks a second consecutive space typed after an existing space", () => {
    expect(sanitizeIdmlSlotInsertion(" ", " ", "", "type")).toBe("")
  })

  it("allows a lone trailing space while typing so the next word can follow", () => {
    // before = "d" (end of a word), slot end after — a paste would strip this,
    // but live typing must keep it so "word " can become "word next".
    expect(sanitizeIdmlSlotInsertion(" ", "d", "", "type")).toBe(" ")
  })

  it("allows an ordinary single space typed between two words", () => {
    expect(sanitizeIdmlSlotInsertion(" ", "d", "n", "type")).toBe(" ")
  })
})
