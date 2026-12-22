/**
 * Reads the study story for the Bible-driven swap.
 *
 * The study gives two things to the result: its own paragraphs (book markers,
 * introductions, notes, boxes) and the place each of them stood. The place is
 * "after verse V of the Nth chapter of this book".
 *
 * A chapter starts where the verse numbers start again at 1. Chapter headings
 * and `meta:c` markers are not read: the project's translated headings carry
 * the translation's numbering ("Псалом 51" over English Psalm 52), and the
 * study parks opening and closing `meta:c` markers in the paragraphs around a
 * chapter rather than on it.
 */

import {
    bookCodeOf,
    isBookMarkerUnit,
    isMajorHeadingStyle,
    isStudyScriptureStyle,
    isSuperscriptionStyle,
    mayHoldMarkers,
    StreamSwapError,
    unitRanges,
    type StoryUnit,
} from "./storyUnits";

/** A study paragraph the swap keeps. */
export interface StudyKeptUnit {
    /** Position among the study story's units. */
    index: number;
    /** The paragraph as it is written out. */
    xml: string;
    /** 1-based chapter the paragraph follows, counted in this book. 0 is the book start. */
    chapter: number;
    /** Highest verse number opened in that chapter before the paragraph. */
    verse: number;
    /** A book-part title (`head:ms`, `head:mr`) stood between the last verse and this paragraph. */
    afterMajorHeading: boolean;
}

export interface StudySuperscription {
    index: number;
    xml: string;
    /** 1-based chapter the superscription opens. */
    chapter: number;
}

export interface StudyBook {
    code: string;
    /** Unit range of the book: `meta:bk` up to the next `meta:bk`. */
    start: number;
    end: number;
    /** Highest verse number of each chapter, in order. */
    chapterVerseCounts: number[];
    kept: StudyKeptUnit[];
    /** Unnumbered superscriptions, in case the Bible chapter has none. */
    superscriptions: StudySuperscription[];
}

export interface StudyOutline {
    /** Units before the first book marker. Written out unchanged. */
    preambleEnd: number;
    books: StudyBook[];
}

const ANCHORED_OBJECT =
    /<(?:TextFrame|Rectangle|Group|Polygon|Oval|GraphicLine|Table|Image|EPS|PDF|Button)\b/;

/**
 * A note paragraph can end with a chapter or verse marker that belongs to the
 * scripture around it. The Bible paragraphs bring their own markers, so the
 * leftover one goes and the note text stays.
 */
export function stripScriptureMarkers(unit: StoryUnit): string {
    if (!mayHoldMarkers(unit)) return unit.xml;
    let xml = unit.xml;
    const ranges = unitRanges(unit);
    for (let i = ranges.length - 1; i >= 0; i--) {
        const range = ranges[i];
        if (range.marker !== "chapter" && range.marker !== "verse") continue;
        if (range.hasBreak || range.opaque) {
            // The range also ends the paragraph: drop the marker text only.
            const body = xml
                .slice(range.bodyStart, range.bodyEnd)
                .replace(/<Content>[\s\S]*?<\/Content>/g, "");
            xml = xml.slice(0, range.bodyStart) + body + xml.slice(range.bodyEnd);
        } else {
            xml = xml.slice(0, range.start) + xml.slice(range.end);
        }
    }
    return xml;
}

export function buildStudyOutline(units: readonly StoryUnit[]): StudyOutline {
    const books: StudyBook[] = [];
    let book: StudyBook | null = null;
    let preambleEnd = units.length;

    // Per-book walk state.
    let chapter = 0;
    let verse = 0;
    let afterMajorHeading = false;
    let pendingSuperscriptions: Array<{ index: number; xml: string }> = [];

    const startChapter = (): void => {
        if (!book) return;
        chapter += 1;
        verse = 0;
        book.chapterVerseCounts.push(0);
        for (const pending of pendingSuperscriptions) {
            book.superscriptions.push({ ...pending, chapter });
        }
        pendingSuperscriptions = [];
    };

    for (let index = 0; index < units.length; index++) {
        const unit = units[index];

        if (isBookMarkerUnit(unit)) {
            if (book) book.end = index;
            else preambleEnd = index;
            book = {
                code: bookCodeOf(unit),
                start: index,
                end: units.length,
                chapterVerseCounts: [],
                kept: [],
                superscriptions: [],
            };
            books.push(book);
            chapter = 0;
            verse = 0;
            afterMajorHeading = false;
            pendingSuperscriptions = [];
            book.kept.push({ index, xml: unit.xml, chapter, verse, afterMajorHeading });
            continue;
        }
        if (!book) continue;

        if (!isStudyScriptureStyle(unit.style)) {
            book.kept.push({
                index,
                xml: stripScriptureMarkers(unit),
                chapter,
                verse,
                afterMajorHeading,
            });
            continue;
        }

        if (ANCHORED_OBJECT.test(unit.xml)) {
            throw new StreamSwapError(
                `A scripture paragraph in ${book.code} holds an anchored frame or table, so it cannot be replaced.`
            );
        }

        let sawVerse = false;
        if (mayHoldMarkers(unit)) {
            for (const range of unitRanges(unit)) {
                if (range.marker !== "verse" && range.marker !== "visibleVerse") continue;
                if (range.numbers.length === 0) continue;
                const first = range.numbers[0];
                const last = range.numbers[range.numbers.length - 1];
                if (chapter === 0 || (first === 1 && verse > 1)) startChapter();
                // A lower number that is not 1 is a repeat, not a new chapter.
                if (last > verse) {
                    verse = last;
                    book.chapterVerseCounts[chapter - 1] = verse;
                }
                sawVerse = true;
            }
        }

        if (sawVerse) {
            afterMajorHeading = false;
            pendingSuperscriptions = [];
        } else if (isMajorHeadingStyle(unit.style)) {
            afterMajorHeading = true;
        } else if (isSuperscriptionStyle(unit.style)) {
            pendingSuperscriptions.push({ index, xml: unit.xml });
        }
    }

    return { preambleEnd, books };
}
