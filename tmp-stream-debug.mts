// Scratch inspection script (deleted before finishing).
import fs from "node:fs";
import JSZip from "jszip";
import {
    iterateParagraphs,
    iterateCsrAbs,
    collectContentText,
} from "./src/partner-integrations/biblica/bible-swap/surgicalSwap";

const STUDY =
    "c:/Users/marti/Desktop/FrontierRnD/Test Files/Biblica Global Publishing/English IDML/ukBSB25_2026.11.17 IDMLS/18JOB-22SNG_140x210_2026.11.17.idml";
const BIBLE =
    "c:/Users/marti/Desktop/FrontierRnD/Test Files/Biblica Global Publishing/BIBLE Files/Russian Full Bible/18JOB-22SNG_rusNRT23-FB_lux#2.idml";
const EXPORT = "c:/Users/marti/Downloads/3- JOB-SNG.idml";

async function story(p: string): Promise<string> {
    if (p.endsWith(".xml")) return fs.readFileSync(p, "utf8");
    const zip = await JSZip.loadAsync(fs.readFileSync(p));
    let big = "";
    for (const [k, e] of Object.entries(zip.files)) {
        if (!k.startsWith("Stories/") || e.dir) continue;
        const x = await e.async("string");
        if (x.length > big.length) big = x;
    }
    return big;
}

function rows(xml: string) {
    const out: string[] = [];
    for (const p of iterateParagraphs(xml)) {
        const style = decodeURIComponent(p.appliedParagraphStyle.replace("ParagraphStyle/", ""));
        const bits: string[] = [];
        const px = xml.slice(p.bodyStart, p.bodyEnd);
        for (const csr of iterateCsrAbs(px, 0, px.length)) {
            const cs = decodeURIComponent(csr.appliedCharacterStyle.replace("CharacterStyle/", "")).replace("$ID/[No character style]", "-");
            const body = px.slice(csr.absBodyStart, csr.absBodyEnd);
            const text = collectContentText(px, csr.absBodyStart, csr.absBodyEnd).replace(/\u00ad/g, "");
            const br = (body.replace(/<Footnote[\s\S]*?<\/Footnote>/g, "").match(/<Br \/>/g) ?? []).length;
            const fn = body.includes("<Footnote") ? "+FN" : "";
            if (cs === "-") bits.push(`"${text.slice(0, 18)}"${fn}${br ? "¶".repeat(br) : ""}`);
            else bits.push(`<${cs}:${text.slice(0, 12)}>${fn}${br ? "¶".repeat(br) : ""}`);
        }
        out.push(`${style.padEnd(14)} ${bits.join(" ")}`.slice(0, 230));
    }
    return out;
}

// usage: <study|bible|export|path> then pairs of <from> <count>; from = index, or text; "styles" lists styles
const which = process.argv[2] ?? "study";
const xml = await story(which === "study" ? STUDY : which === "bible" ? BIBLE : which === "export" ? EXPORT : which);
const all = rows(xml);
console.log(`total paragraphs ${all.length}`);
const args = process.argv.slice(3);
if (args[0] === "styles") {
    const m = new Map<string, number>();
    for (const r of all) { const s = r.slice(0, 14).trim(); m.set(s, (m.get(s) ?? 0) + 1); }
    console.log([...m].map(([s, n]) => `${s}:${n}`).join("  "));
    args.shift();
}
if (args[0] === "raw") {
    args.shift();
    const idx = Number(args.shift());
    let i = 0;
    for (const p of iterateParagraphs(xml)) {
        if (i++ === idx) console.log(xml.slice(p.fullStart, p.fullEnd));
    }
}
if (args[0]?.startsWith("grep:")) {
    const re = new RegExp(args.shift()!.slice(5).replace(/_/g, "\\s+"));
    all.forEach((r, i) => { if (re.test(r.replace(/"/g, ""))) console.log(String(i).padStart(5), r.slice(0, 110)); });
}
for (let a = 0; a + 1 < args.length; a += 2) {
    const from = args[a];
    const count = Number(args[a + 1]);
    let start = 0;
    let back = 0;
    if (/^\d+$/.test(from)) start = Number(from);
    else { const re = new RegExp(from.replace(/_/g, "\\s+")); start = all.findIndex((r) => re.test(r.replace(/"/g, ""))); back = 4; }
    console.log(`\n--- from ${from} (${start}) ---`);
    for (let i = Math.max(0, start - back); i < Math.min(all.length, start + count); i++) console.log(String(i).padStart(5), all[i]);
}
