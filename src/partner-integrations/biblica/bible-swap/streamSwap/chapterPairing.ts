/**
 * Pairs the study's chapters with the translated Bible's chapters, per book.
 *
 * Both lists are in reading order, so a pairing is an ordered alignment. When
 * the verse counts agree it is chapter 1 with chapter 1, 2 with 2, and so on.
 * Where a translation joins two chapters (English Psalms 9 and 10 are Russian
 * Psalm 9) or splits one (English Psalm 116 is Russian 114 and 115), the
 * alignment that leaves the fewest verses unaccounted for finds it from the
 * counts alone. No numbering table is stored.
 */

export interface ChapterGroup {
    /** Study chapters `[from, to)`, 0-based. Empty when the Bible has a chapter the study lacks. */
    studyFrom: number;
    studyTo: number;
    /** Bible chapters `[from, to)`, 0-based. Empty when the study has a chapter the Bible lacks. */
    bibleFrom: number;
    bibleTo: number;
}

/** Charged for a join or a split, so equal counts always pair one to one. */
const REGROUP_PENALTY = 1;
/** Charged, on top of its verses, for a chapter with no partner at all. */
const UNPAIRED_PENALTY = 2;

/** `[study chapters taken, Bible chapters taken]` */
const MOVES: ReadonlyArray<readonly [number, number]> = [
    [1, 1],
    [2, 1],
    [1, 2],
    [1, 0],
    [0, 1],
];

function sum(values: readonly number[], from: number, count: number): number {
    let total = 0;
    for (let i = from; i < from + count; i++) total += values[i];
    return total;
}

function moveCost(study: number, bible: number, studyTaken: number, bibleTaken: number): number {
    if (studyTaken === 0 || bibleTaken === 0) return study + bible + UNPAIRED_PENALTY;
    const regrouped = studyTaken + bibleTaken > 2;
    return Math.abs(study - bible) + (regrouped ? REGROUP_PENALTY : 0);
}

/**
 * @param studyCounts verses in each study chapter
 * @param bibleCounts verses in each Bible chapter, numbered superscriptions left out
 */
export function pairChapters(
    studyCounts: readonly number[],
    bibleCounts: readonly number[]
): ChapterGroup[] {
    const studyTotal = studyCounts.length;
    const bibleTotal = bibleCounts.length;
    const width = bibleTotal + 1;
    const cost = new Float64Array((studyTotal + 1) * width).fill(Infinity);
    const cameBy = new Int8Array((studyTotal + 1) * width).fill(-1);
    cost[0] = 0;

    for (let s = 0; s <= studyTotal; s++) {
        for (let b = 0; b <= bibleTotal; b++) {
            const here = cost[s * width + b];
            if (here === Infinity) continue;
            for (let m = 0; m < MOVES.length; m++) {
                const [studyTaken, bibleTaken] = MOVES[m];
                if (s + studyTaken > studyTotal || b + bibleTaken > bibleTotal) continue;
                const next = (s + studyTaken) * width + (b + bibleTaken);
                const total =
                    here +
                    moveCost(
                        sum(studyCounts, s, studyTaken),
                        sum(bibleCounts, b, bibleTaken),
                        studyTaken,
                        bibleTaken
                    );
                if (total < cost[next]) {
                    cost[next] = total;
                    cameBy[next] = m;
                }
            }
        }
    }

    const groups: ChapterGroup[] = [];
    let s = studyTotal;
    let b = bibleTotal;
    while (s > 0 || b > 0) {
        const [studyTaken, bibleTaken] = MOVES[cameBy[s * width + b]];
        groups.push({
            studyFrom: s - studyTaken,
            studyTo: s,
            bibleFrom: b - bibleTaken,
            bibleTo: b,
        });
        s -= studyTaken;
        b -= bibleTaken;
    }
    return groups.reverse();
}
