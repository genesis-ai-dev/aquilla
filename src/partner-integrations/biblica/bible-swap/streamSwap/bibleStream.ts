/**
 * Reads the translated Bible story as a stream.
 *
 * Per book: the scripture paragraphs in file order, and where each chapter and
 * verse sits in them. The swap writes these paragraphs out as they are. The
 * verse positions only say where a study note may be slotted in.
 */

import {
    bookCodeOf,
    contentText,
    CSR_CLOSE,
    isBibleFrontMatterStyle,
    isBookMarkerUnit,
    isEmptyUnit,
    isHeadingStyle,
    isSpacerStyle,
    isSuperscriptionStyle,
    mayHoldMarkers,
    PSR_CLOSE,
    readStoryUnits,
    unitRanges,
    type StoryUnit,
} from "./storyUnits";

/** A position inside the book's units: right after one character range. */
export interface RangeLocation {
    unit: number;
    range: number;
}

export interface BibleVerse {
    /** Verse numbers the marker covers; more than one for a merged marker. */
    numbers: number[];
    /** Where the opening marker is. */
    open: RangeLocation;
    /** Where the closing marker is; null when the verse is never closed. */
    close: RangeLocation | null;
    /** A superscription the translation numbers as a verse. */
    isTitle: boolean;
}

export interface BibleChapter {
    /** Chapter number from the Bible's own `meta:c`; null when it has none. */
    number: string | null;
    verses: BibleVerse[];
    /** Numbered superscription verses at the chapter start. */
    titleCount: number;
    /** Verses after the title verses, by number. */
    contentCount: number;
    /** Unit of the chapter's first verse marker. */
    firstUnit: number;
    /** Unit of the chapter's last verse marker. */
    lastUnit: number;
    /** First unit of the headings and spacers that open the chapter. */
    leadStart: number;
    /** The chapter prints a superscription, numbered or not. */
    hasSuperscription: boolean;
}

export interface BibleBook {
    code: string;
    /** Scripture units in file order. */
    units: StoryUnit[];
    chapters: BibleChapter[];
    /** Per unit: a verse that starts in or before it is still open where it ends. */
    openAtEnd: boolean[];
}

export interface BibleStream {
    books: Map<string, BibleBook>;
    /** Every unit of the Bible story, front matter included. */
    allUnits: StoryUnit[];
}

/**
 * A closing marker can sit in a paragraph the swap does not take: the French
 * Bible closes a book's last verse inside `meta:eot`. Those marker ranges move
 * to the end of the last scripture paragraph so the verse still closes.
 */
function strayMarkerXml(unit: StoryUnit): string {
    if (!mayHoldMarkers(unit)) return "";
    let xml = "";
    for (const range of unitRanges(unit)) {
        if (range.marker !== "chapter" && range.marker !== "verse") continue;
        if (range.hasBreak || range.opaque) continue;
        xml += unit.xml.slice(range.start, range.end);
    }
    return xml;
}

function appendToUnit(unit: StoryUnit, rangesXml: string): StoryUnit {
    const ranges = unitRanges(unit);
    const last = ranges[ranges.length - 1];
    // Ahead of the range that only ends the paragraph, so the markers stay on its last line.
    const at =
        last && last.hasBreak && !last.text.trim() && !last.opaque && last.marker === null
            ? last.start
            : unit.xml.lastIndexOf(PSR_CLOSE);
    if (at < 0) return unit;
    return { ...unit, xml: unit.xml.slice(0, at) + rangesXml + unit.xml.slice(at) };
}

function indexChapters(book: BibleBook): void {
    const chapters: BibleChapter[] = [];
    let current: BibleChapter | null = null;
    let highest = 0;
    let openVerse: BibleVerse | null = null;
    /** A `meta:c` that came ahead of the chapter's first verse number. */
    let pendingNumber: string | null = null;
    const earlyNumbers = new Map<BibleChapter, string | null>();
    /** Paragraph styles each verse's markers sit in, to tell a title verse. */
    const markerStyles = new Map<BibleVerse, string[]>();

    const startChapter = (unit: number): BibleChapter => {
        const chapter: BibleChapter = {
            number: null,
            verses: [],
            titleCount: 0,
            contentCount: 0,
            firstUnit: unit,
            lastUnit: unit,
            leadStart: unit,
            hasSuperscription: false,
        };
        earlyNumbers.set(chapter, pendingNumber);
        pendingNumber = null;
        chapters.push(chapter);
        highest = 0;
        openVerse = null;
        return chapter;
    };

    book.units.forEach((unit, unitIndex) => {
        if (!mayHoldMarkers(unit)) return;
        unitRanges(unit).forEach((range, rangeIndex) => {
            if (range.marker === "chapter") {
                if (!range.chapter) return;
                if (current && current.number === null) current.number = range.chapter;
                else if (!current || current.number !== range.chapter) pendingNumber = range.chapter;
                return;
            }
            if (range.marker !== "verse" && range.marker !== "visibleVerse") return;
            if (range.numbers.length === 0) return;

            const first = range.numbers[0];
            const last = range.numbers[range.numbers.length - 1];
            if (!current || (first === 1 && highest > 1)) current = startChapter(unitIndex);
            current.lastUnit = unitIndex;
            if (last > highest) highest = last;
            if (range.marker !== "verse") return;

            const here: RangeLocation = { unit: unitIndex, range: rangeIndex };
            if (openVerse && openVerse.numbers[0] === first) {
                openVerse.close = here;
                markerStyles.get(openVerse)?.push(unit.style);
                openVerse = null;
                return;
            }
            const verse: BibleVerse = {
                numbers: range.numbers,
                open: here,
                close: null,
                isTitle: false,
            };
            markerStyles.set(verse, [unit.style]);
            current.verses.push(verse);
            openVerse = verse;
        });
    });

    chapters.forEach((chapter, index) => {
        let top = 0;
        for (const verse of chapter.verses) {
            const styles = markerStyles.get(verse) ?? [];
            verse.isTitle = styles.length > 0 && styles.every(isSuperscriptionStyle);
            const last = verse.numbers[verse.numbers.length - 1];
            if (verse.isTitle && last > chapter.titleCount) chapter.titleCount = last;
            if (last > top) top = last;
        }
        chapter.contentCount = Math.max(0, top - chapter.titleCount);
        chapter.number ??= earlyNumbers.get(chapter) ?? String(index + 1);

        const floor = index > 0 ? chapters[index - 1].lastUnit + 1 : 0;
        let lead = chapter.firstUnit;
        while (lead > floor) {
            const style = book.units[lead - 1].style;
            if (!isHeadingStyle(style) && !isSpacerStyle(style)) break;
            lead--;
        }
        chapter.leadStart = Math.min(lead, chapter.firstUnit);
        for (let u = chapter.leadStart; u <= chapter.lastUnit; u++) {
            if (isSuperscriptionStyle(book.units[u].style)) {
                chapter.hasSuperscription = true;
                break;
            }
        }
    });

    const openAtEnd: boolean[] = new Array<boolean>(book.units.length).fill(false);
    const verses = chapters.flatMap((chapter) => chapter.verses);
    verses.forEach((verse, index) => {
        const next = verses[index + 1];
        const until = verse.close
            ? verse.close.unit
            : next
              ? next.open.unit
              : book.units.length;
        for (let u = verse.open.unit; u < until; u++) openAtEnd[u] = true;
    });

    book.chapters = chapters;
    book.openAtEnd = openAtEnd;
}

/**
 * The delivery validator reads a paragraph range's footnotes after the range
 * itself and adds their text to whichever verse is open where the range ends.
 * Cutting such a range between its footnote and its end changes what the
 * validator reads for that verse, though not a letter of the verse moved. A
 * study paragraph is not placed at such a cut.
 */
export function cutChangesReading(book: BibleBook, cut: StreamCut): boolean {
    if (cut.offset === 0 || !book.openAtEnd[cut.unit]) return false;
    return book.units[cut.unit].xml.lastIndexOf("<Footnote", cut.offset) >= 0;
}

export function buildBibleStream(bibleStoryXml: string): BibleStream {
    const { units } = readStoryUnits(bibleStoryXml);
    const books = new Map<string, BibleBook>();
    let book: BibleBook | null = null;

    for (const unit of units) {
        if (isBookMarkerUnit(unit)) {
            const code = bookCodeOf(unit);
            book = books.get(code) ?? { code, units: [], chapters: [], openAtEnd: [] };
            books.set(code, book);
            continue;
        }
        if (!book) continue;
        if (isBibleFrontMatterStyle(unit.style)) {
            const stray = strayMarkerXml(unit);
            const lastIndex = book.units.length - 1;
            if (stray && lastIndex >= 0) {
                book.units[lastIndex] = appendToUnit(book.units[lastIndex], stray);
            }
            continue;
        }
        if (isEmptyUnit(unit)) continue;
        book.units.push(unit);
    }

    for (const entry of books.values()) indexChapters(entry);
    return { books, allUnits: units };
}

// ---------------------------------------------------------------------------
// Cuts
// ---------------------------------------------------------------------------

/**
 * A place in a book's units where study paragraphs may be written.
 * `offset` 0 is the boundary in front of `unit`; anything else is a position
 * inside that unit's XML, with the markup that closes the first part and
 * reopens the second.
 */
export interface StreamCut {
    unit: number;
    offset: number;
    closeBefore: string;
    openAfter: string;
}

export function boundaryCut(unit: number): StreamCut {
    return { unit, offset: 0, closeBefore: "", openAfter: "" };
}

export function compareCuts(a: StreamCut, b: StreamCut): number {
    return a.unit - b.unit || a.offset - b.offset;
}

const PARAGRAPH_RETURN_CSR =
    '<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"><Br /></CharacterStyleRange>';

/** A drop-cap paragraph style, continued after a cut, would drop a second cap. */
function continuationOpenTag(openTag: string): string {
    return openTag.replace(
        /(AppliedParagraphStyle="[^"]*?)_dc\d+(?=")/,
        (_whole, lead: string) => lead
    );
}

/**
 * The cut right after a verse's closing marker.
 *
 * A paragraph return that follows the marker stays with the verse, so the cut
 * falls on an existing paragraph end wherever the Bible has one. Otherwise the
 * paragraph is split between two character ranges and the first part gets a
 * return of its own; a `ParagraphStyleRange` end alone does not end a paragraph.
 */
export function cutAfterRange(book: BibleBook, at: RangeLocation): StreamCut {
    const unit = book.units[at.unit];
    const ranges = unitRanges(unit);

    for (let i = at.range + 1; i < ranges.length; i++) {
        const range = ranges[i];
        const body = unit.xml.slice(range.bodyStart, range.bodyEnd);
        const breakMatch = range.marker === null && !range.opaque ? /<Br\s*\/?>/.exec(body) : null;

        if (breakMatch && !contentText(body.slice(0, breakMatch.index)).trim()) {
            const afterBreak = range.bodyStart + breakMatch.index + breakMatch[0].length;
            if (!unit.xml.slice(afterBreak, range.bodyEnd).trim()) {
                // The range ends with the return: a clean paragraph end.
                if (i === ranges.length - 1) return boundaryCut(at.unit + 1);
                return {
                    unit: at.unit,
                    offset: range.end,
                    closeBefore: PSR_CLOSE,
                    openAfter: unit.openTag,
                };
            }
            // The return is followed by the next line's text in the same range.
            const properties = /^\s*<Properties>[\s\S]*?<\/Properties>/.exec(body)?.[0] ?? "";
            return {
                unit: at.unit,
                offset: afterBreak,
                closeBefore: CSR_CLOSE + PSR_CLOSE,
                openAfter: unit.openTag + unit.xml.slice(range.start, range.bodyStart) + properties,
            };
        }
        // Spaces between the closing marker and whatever follows stay with the verse.
        if (range.marker === null && !range.opaque && !range.hasBreak && !range.text.trim()) {
            continue;
        }

        // The next verse starts on the same line.
        return {
            unit: at.unit,
            offset: range.start,
            closeBefore: PARAGRAPH_RETURN_CSR + PSR_CLOSE,
            openAfter: continuationOpenTag(unit.openTag),
        };
    }
    return boundaryCut(at.unit + 1);
}
