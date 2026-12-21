/**
 * Proves a finished swap before it is written.
 *
 * Two questions, both answered by reading the output again from its XML:
 *
 *  1. Does the output hold the translated Bible's verses, the same ones, in the
 *     same order, with the same text and under the same chapter headings?
 *  2. Is every study paragraph the swap meant to keep still there, in order?
 *
 * A "no" throws. The export then falls back to notes-only instead of handing
 * over a volume with a psalm missing.
 */

import {
    contentText,
    isBibleFrontMatterStyle,
    isBookMarkerUnit,
    isChapterLabelStyle,
    bookCodeOf,
    mayHoldMarkers,
    readableText,
    StreamSwapError,
    unitRanges,
    type StoryUnit,
} from "./storyUnits";

/** One thing a reader meets in a book, in reading order. */
export interface ScriptureEvent {
    kind: "verse" | "heading";
    /** `chapter:verse` for a verse, empty for a heading. */
    ref: string;
    text: string;
}

function squeeze(text: string): string {
    return text.replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Reads verses the way the delivery validator does: `meta:c` sets the chapter,
 * a `meta:v` opens a verse and the same `meta:v` closes it, and all unstyled
 * text met while a verse is open belongs to that verse, whatever paragraph it
 * is in. A study note written inside an open verse therefore shows up here as
 * a changed verse.
 */
export function readScriptureEvents(
    units: readonly StoryUnit[],
    options: { skipFrontMatterText?: boolean } = {}
): Map<string, ScriptureEvent[]> {
    const books = new Map<string, ScriptureEvent[]>();
    let events: ScriptureEvent[] | null = null;
    let chapter = "";
    let open: { label: string; ref: string; text: string } | null = null;

    const closeVerse = (): void => {
        if (open && events) events.push({ kind: "verse", ref: open.ref, text: squeeze(open.text) });
        open = null;
    };

    for (const unit of units) {
        if (isBookMarkerUnit(unit)) {
            closeVerse();
            const code = bookCodeOf(unit);
            events = books.get(code) ?? [];
            books.set(code, events);
            chapter = "";
            continue;
        }
        if (!events) continue;

        if (isChapterLabelStyle(unit.style)) {
            events.push({ kind: "heading", ref: "", text: readableText(unit.xml) });
        }
        const readText = !(options.skipFrontMatterText && isBibleFrontMatterStyle(unit.style));

        if (!mayHoldMarkers(unit)) {
            if (open && readText) open.text += contentText(unit.xml);
            continue;
        }
        for (const range of unitRanges(unit)) {
            if (range.marker === "chapter") {
                if (range.chapter) chapter = range.chapter;
            } else if (range.marker === "verse") {
                const label = range.text.trim();
                if (!label) continue;
                if (open && open.label === label) {
                    closeVerse();
                } else {
                    closeVerse();
                    open = { label, ref: `${chapter}:${label}`, text: "" };
                }
            } else if (range.marker === null) {
                if (open && readText) open.text += range.text;
            }
        }
    }
    closeVerse();
    return books;
}

const MAX_LISTED = 8;

function listRefs(book: string, refs: readonly string[]): string {
    const shown = refs.slice(0, MAX_LISTED).map((ref) => `${book} ${ref}`);
    const more = refs.length - shown.length;
    return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/** Compares one book. Returns a sentence per problem; none when the book is right. */
function compareBook(
    book: string,
    expected: readonly ScriptureEvent[],
    actual: readonly ScriptureEvent[]
): string[] {
    const tally = (events: readonly ScriptureEvent[]): Map<string, number> => {
        const counts = new Map<string, number>();
        for (const event of events) {
            if (event.kind !== "verse") continue;
            counts.set(event.ref, (counts.get(event.ref) ?? 0) + 1);
        }
        return counts;
    };
    const want = tally(expected);
    const have = tally(actual);
    const missing = [...want.keys()].filter((ref) => (have.get(ref) ?? 0) < (want.get(ref) ?? 0));
    const extra = [...have.keys()].filter((ref) => (have.get(ref) ?? 0) > (want.get(ref) ?? 0));

    const problems: string[] = [];
    if (missing.length) problems.push(`missing ${listRefs(book, missing)}`);
    if (extra.length) problems.push(`written twice or not in the Bible: ${listRefs(book, extra)}`);
    if (problems.length) return problems;

    // Same verses on both sides: now the order, the text and the headings.
    const changed: string[] = [];
    for (let i = 0; i < expected.length; i++) {
        const a = expected[i];
        const b = actual[i];
        if (!b || a.kind !== b.kind || a.ref !== b.ref) {
            const where = a.kind === "verse" ? a.ref : `heading "${a.text}"`;
            return [`out of order from ${book} ${where}`];
        }
        if (a.text !== b.text) changed.push(a.kind === "verse" ? a.ref : `heading "${a.text}"`);
    }
    if (actual.length !== expected.length) return [`${book} has a chapter heading the Bible does not`];
    if (changed.length) problems.push(`text differs from the Bible in ${listRefs(book, changed)}`);
    return problems;
}

/**
 * Throws unless every swapped book reads, verse for verse and heading for
 * heading, as it does in the translated Bible.
 */
export function assertScriptureConserved(
    bibleUnits: readonly StoryUnit[],
    outputUnits: readonly StoryUnit[],
    swappedBooks: readonly string[]
): void {
    const expected = readScriptureEvents(bibleUnits, { skipFrontMatterText: true });
    const actual = readScriptureEvents(outputUnits);
    const problems: string[] = [];
    for (const book of swappedBooks) {
        problems.push(...compareBook(book, expected.get(book) ?? [], actual.get(book) ?? []));
        if (problems.length >= 3) break;
    }
    if (problems.length) {
        throw new StreamSwapError(
            `The swapped text does not match the translated Bible: ${problems.slice(0, 3).join("; ")}.`
        );
    }
}

/**
 * Throws unless every study paragraph the swap kept is in the output, in the
 * study's order, and the output holds nothing but those and the Bible's own.
 */
export function assertStudyParagraphsKept(
    keptXml: readonly string[],
    outputUnits: readonly StoryUnit[],
    expectedUnitCount: number
): void {
    let next = 0;
    for (const unit of outputUnits) {
        if (next < keptXml.length && unit.xml === keptXml[next]) next++;
    }
    if (next < keptXml.length) {
        const lost = readableText(keptXml[next]).slice(0, 60) || "(no text)";
        throw new StreamSwapError(
            `The swap would lose a study paragraph: "${lost}".`
        );
    }
    if (outputUnits.length !== expectedUnitCount) {
        throw new StreamSwapError(
            `The swap wrote ${outputUnits.length} paragraphs where ${expectedUnitCount} were expected.`
        );
    }
}
