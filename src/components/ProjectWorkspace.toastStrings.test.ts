import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

// AQU-3025: the workspace's toasts were written in English in place, which the
// unkeyed-string lint rule does not see (it reads JSX and aria props).
describe("ProjectWorkspace toasts", () => {
  it("takes every toast's words from the catalog", () => {
    const source = readFileSync(join(__dirname, "ProjectWorkspace.tsx"), "utf8")
    const lines = source.split("\n").map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? "" : line))
    const literals = lines.flatMap((line, index) => {
      if (!/\btoast\.(add|update)\(/.test(line)) return []
      // The call, up to the line that closes it at the same indent.
      const indent = line.match(/^\s*/)![0]
      let end = index
      if (!/\)\s*;?\s*$/.test(line)) while (end < lines.length - 1 && !(end > index && lines[end].startsWith(`${indent}}`))) end += 1
      const call = lines.slice(index, end + 1).join("\n")
      // "Capital letter, then a space-separated word" is a sentence, not a key.
      const sentence = call.match(/["'`](?:\$\{[^}]*\} ?)?[A-Z][\w'’]* [^"`]*["`]/)
      return sentence ? [`${index + 1}: ${sentence[0]}`] : []
    })
    expect(literals).toEqual([])
  })
})
