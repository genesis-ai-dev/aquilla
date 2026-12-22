/**
 * Story units for the Bible-driven swap.
 *
 * A unit is one top-level `ParagraphStyleRange` of a story, kept as the exact
 * string it has in the file. The stream engine never edits scripture: it
 * decides which units to write and in what order, and cuts a unit only between
 * two of its character ranges. Everything here works on the unit's own string,
 * so no helper scans the whole story again.
 */

import { parseVerseMarkerNumbers } from "../verseMarkers";
import {
    extractBookCode,
    isBookMarkerParagraphStyle,
    isChapterMarkerStyle,
    isCvVerseMarkerStyle,
    isVerseMarkerStyle,
    iterateCsrAbs,
    iterateParagraphs,
    parseChapterMarkerContent,
} from "../surgicalSwap";

/** A swap the engine refuses to write. The export falls back to notes-only. */
export class StreamSwapError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "StreamSwapError";
    }
}

export const PSR_CLOSE = "</ParagraphStyleRange>";
export const CSR_CLOSE = "</CharacterStyleRange>";

export interface StoryUnit {
    /** The whole `ParagraphStyleRange`, byte for byte. */
    xml: string;
    /** `<ParagraphStyleRange …>` */
    openTag: string;
    /** Applied style as written, heading-role `title:` already read as `head:`. */
    applied: string;
    /** Style name without the `ParagraphStyle/` prefix: `text:q1`, `intro:imi`. */
    style: string;
}

export interface StoryUnits {
    /** Story XML before the first unit. */
    prefix: string;
    units: StoryUnit[];
    /** Whitespace the file puts between two units. */
    joiner: string;
    /** Story XML after the last unit. */
    suffix: string;
}

export type MarkerKind = "chapter" | "verse" | "visibleVerse" | "dropCap" | null;

/** One top-level `CharacterStyleRange` of a unit. Offsets are into `unit.xml`. */
export interface UnitRange {
    start: number;
    end: number;
    bodyStart: number;
    bodyEnd: number;
    marker: MarkerKind;
    /** Text of the range's `<Content>` nodes, footnotes left out. */
    text: string;
    /** Verses a `verse` / `visibleVerse` marker covers. */
    numbers: number[];
    /** Chapter a `chapter` marker names. */
    chapter: string | null;
    hasBreak: boolean;
    /** Holds a footnote, frame, table or anything that is not text or a break. */
    opaque: boolean;
}

export function paragraphStyleName(applied: string): string {
    return applied.replace(/^ParagraphStyle\//, "").replace(/%3a/gi, ":");
}

/** Split a story into its top-level paragraph ranges. */
export function readStoryUnits(storyXml: string): StoryUnits {
    const units: StoryUnit[] = [];
    let prefix = "";
    let joiner = "";
    let cursor = 0;
    for (const para of iterateParagraphs(storyXml)) {
        const gap = storyXml.slice(cursor, para.fullStart);
        if (units.length === 0) {
            prefix = gap;
        } else {
            if (gap.trim()) {
                throw new StreamSwapError(
                    "The story has content between two paragraphs that the swap cannot place."
                );
            }
            if (units.length === 1) joiner = gap;
        }
        units.push({
            xml: storyXml.slice(para.fullStart, para.fullEnd),
            openTag: para.openTag,
            applied: para.appliedParagraphStyle,
            style: paragraphStyleName(para.appliedParagraphStyle),
        });
        cursor = para.fullEnd;
    }
    return { prefix, units, joiner, suffix: storyXml.slice(cursor) };
}

export function joinStoryUnits(
    story: Pick<StoryUnits, "prefix" | "joiner" | "suffix">,
    pieces: readonly string[]
): string {
    return story.prefix + pieces.join(story.joiner) + story.suffix;
}

// ---------------------------------------------------------------------------
// Paragraph roles
// ---------------------------------------------------------------------------

export function isBookMarkerUnit(unit: StoryUnit): boolean {
    return isBookMarkerParagraphStyle(unit.applied);
}

/**
 * Paragraphs the study gives up: verse text, headings, spacers and footnotes.
 * Everything else is the study's own content. `bb` is a study page break, not
 * a spacer.
 */
export function isStudyScriptureStyle(style: string): boolean {
    return /^(?:text|head|notes):/.test(style) || /^b(?:_|$)/.test(style) || /^bb_/.test(style);
}

/** Bible paragraphs that are the Bible's own front matter, not scripture. */
export function isBibleFrontMatterStyle(style: string): boolean {
    return /^(?:meta|intro|title):/.test(style);
}

export function isHeadingStyle(style: string): boolean {
    return /^head:/.test(style);
}

export function isSpacerStyle(style: string): boolean {
    return /^bb?(?:_|$)/.test(style);
}

/** Psalm superscription (`head:d`, `head:d_h`, `head:d_dc1`). */
export function isSuperscriptionStyle(style: string): boolean {
    return /^head:d(?:$|_)/.test(style);
}

/** Book-part titles and their ranges: `head:ms`, `head:ms1`, `head:mr_h`. */
export function isMajorHeadingStyle(style: string): boolean {
    return /^head:m[sr]/.test(style);
}

export function isChapterLabelStyle(style: string): boolean {
    return /^head:cl(?:$|_)/.test(style);
}

// ---------------------------------------------------------------------------
// Character ranges
// ---------------------------------------------------------------------------

function isDropCapDigitStyle(style: string): boolean {
    return /(?:^|\/)cv(?:%3a|:)dc$/.test(style);
}

function markerKindOf(characterStyle: string): MarkerKind {
    if (isChapterMarkerStyle(characterStyle)) return "chapter";
    if (isVerseMarkerStyle(characterStyle)) return "verse";
    if (isCvVerseMarkerStyle(characterStyle)) return "visibleVerse";
    if (isDropCapDigitStyle(characterStyle)) return "dropCap";
    return null;
}

const FOOTNOTE = /<Footnote\b[\s\S]*?<\/Footnote>/g;
const CONTENT = /<Content>([\s\S]*?)<\/Content>/g;
const BREAK = /<Br\s*\/?>/;

function withoutFootnotes(xml: string): string {
    return xml.includes("<Footnote") ? xml.replace(FOOTNOTE, "") : xml;
}

/** Concatenated `<Content>` text of a fragment, footnotes left out. */
export function contentText(xml: string): string {
    let text = "";
    for (const match of withoutFootnotes(xml).matchAll(CONTENT)) text += match[1];
    return text;
}

function hasOpaqueChild(body: string): boolean {
    const rest = body
        .replace(/<Properties>[\s\S]*?<\/Properties>/g, "")
        .replace(CONTENT, "")
        .replace(/<Br\s*\/?>/g, "");
    return rest.trim().length > 0;
}

const rangeCache = new WeakMap<StoryUnit, UnitRange[]>();

/** The unit's top-level character ranges, in order. */
export function unitRanges(unit: StoryUnit): UnitRange[] {
    const cached = rangeCache.get(unit);
    if (cached) return cached;

    const ranges: UnitRange[] = [];
    const bodyStart = unit.openTag.length;
    const bodyEnd = unit.xml.lastIndexOf(PSR_CLOSE);
    if (bodyEnd >= bodyStart) {
        for (const csr of iterateCsrAbs(unit.xml, bodyStart, bodyEnd)) {
            const body = unit.xml.slice(csr.absBodyStart, Math.max(csr.absBodyStart, csr.absBodyEnd));
            const plain = withoutFootnotes(body);
            const marker = markerKindOf(csr.appliedCharacterStyle);
            const text = contentText(plain);
            ranges.push({
                start: csr.absFullStart,
                end: csr.absFullEnd,
                bodyStart: csr.absBodyStart,
                bodyEnd: Math.max(csr.absBodyStart, csr.absBodyEnd),
                marker,
                text,
                numbers:
                    marker === "verse" || marker === "visibleVerse"
                        ? parseVerseMarkerNumbers(text)
                        : [],
                chapter: marker === "chapter" ? parseChapterMarkerContent(text) : null,
                hasBreak: BREAK.test(plain),
                opaque: hasOpaqueChild(body),
            });
        }
    }
    rangeCache.set(unit, ranges);
    return ranges;
}

/** True when the unit can hold a chapter or verse marker at all. */
export function mayHoldMarkers(unit: StoryUnit): boolean {
    return /(?:meta|cv)(?:%3a|:)/.test(unit.xml);
}

export function unitHasVerseMarker(unit: StoryUnit): boolean {
    if (!mayHoldMarkers(unit)) return false;
    return unitRanges(unit).some(
        (range) =>
            (range.marker === "verse" || range.marker === "visibleVerse") &&
            range.numbers.length > 0
    );
}

/** No text and no paragraph return: nothing InDesign would draw. */
export function isEmptyUnit(unit: StoryUnit): boolean {
    return !BREAK.test(unit.xml) && contentText(unit.xml).trim().length === 0;
}

export function bookCodeOf(unit: StoryUnit): string {
    return extractBookCode(contentText(unit.xml));
}

/** Text a reader sees in the unit, with soft hyphens and runs of space removed. */
export function readableText(xml: string): string {
    return contentText(xml)
        .replace(/\u00ad/g, "")
        .replace(/\s+/g, " ")
        .trim();
}
