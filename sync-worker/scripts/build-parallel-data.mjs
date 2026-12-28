// Turns the two upstream datasets behind the Parallels panel into the JSON the
// Worker imports. Run by hand when upstream publishes a new version:
//
//   node scripts/build-parallel-data.mjs <ParallelPassages.xml> <dir with eng.vrs, org.vrs, …>
//
// Where to download them: the README in each data folder.
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [xmlPath, vrsDir] = process.argv.slice(2)
if (!xmlPath || !vrsDir) throw new Error("usage: build-parallel-data.mjs <ParallelPassages.xml> <vrs dir>")
const data = join(import.meta.dirname, "../src/data")

// A format change only: nothing is dropped, reordered or corrected.
const xml = readFileSync(xmlPath, "utf8")
const passages = [...xml.matchAll(/<Passage>([\s\S]*?)<\/Passage>/g)].map(([, body]) =>
  [...body.matchAll(/<Verse (\w+)="([^"]*)">([^<]*)<\/Verse>/g)].map(([, lang, marks, ref]) => [ref, lang, marks]))
const verses = passages.reduce((n, p) => n + p.length, 0)
if (passages.length !== xml.split("<Passage>").length - 1 || verses !== xml.split("<Verse").length - 1) {
  throw new Error("some passages or verses were not read")
}
writeFileSync(join(data, "ubs-parallel-passages/passages.json"),
  `[\n${passages.map((p) => JSON.stringify(p)).join(",\n")}\n]\n`)

// counts: book → last verse of each chapter. maps: [from, to in the original numbering].
const schemes = {}
for (const name of ["eng", "org", "rsc", "rso", "vul", "lxx"]) {
  const counts = {}
  const maps = []
  for (const raw of readFileSync(join(vrsDir, `${name}.vrs`), "utf8").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim()
    const map = /^(\w{3} \d+:\d+(?:-\d+)?)\s*=\s*(\w{3} \d+:\d+(?:-\d+)?)$/.exec(line)
    if (map) maps.push([map[1], map[2]])
    else if (/^\w{3} 1:\d+/.test(line)) {
      const [book, ...chapters] = line.split(/\s+/)
      counts[book] = chapters.map((c) => Number(c.split(":")[1]))
    }
  }
  schemes[name] = { counts, maps }
}
writeFileSync(join(data, "versification/versifications.json"),
  `{\n${Object.entries(schemes).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n")}\n}\n`)
console.log(`${passages.length} passages, ${verses} verses, ${Object.entries(schemes).map(([k, v]) => `${k} ${Object.keys(v.counts).length} books/${v.maps.length} maps`).join(", ")}`)
