// AQU-2645: the shared SRT body rules. The in-app exporter and the
// sync-worker's round-trip export both reduce to "resolve the cue list", so
// these are the rules that decide what either one writes.
import { describe, it, expect } from "vitest"
import { formatSrtTimestamp, serializeSrt } from "./subtitle-serialize"

describe("formatSrtTimestamp", () => {
  it("formats milliseconds as HH:MM:SS,mmm", () => {
    expect(formatSrtTimestamp(0)).toBe("00:00:00,000")
    expect(formatSrtTimestamp(1_234)).toBe("00:00:01,234")
    expect(formatSrtTimestamp(3_661_007)).toBe("01:01:01,007")
  })

  it("rolls minutes and seconds rather than letting them exceed 59", () => {
    expect(formatSrtTimestamp(90_000)).toBe("00:01:30,000")
    expect(formatSrtTimestamp(7_200_000)).toBe("02:00:00,000")
  })

  it("keeps hours past 99 as they are, rather than truncating the field", () => {
    expect(formatSrtTimestamp(360_000_000)).toBe("100:00:00,000")
  })

  it("rounds a fractional millisecond", () => {
    expect(formatSrtTimestamp(1_000.4)).toBe("00:00:01,000")
    expect(formatSrtTimestamp(1_000.6)).toBe("00:00:01,001")
  })
})

describe("serializeSrt", () => {
  it("numbers cues sequentially and terminates the file with one newline", () => {
    expect(
      serializeSrt([
        { startMs: 0, endMs: 1_500, text: "Hola." },
        { startMs: 1_500, endMs: 3_000, text: "¿Cómo estás?" },
      ]),
    ).toBe("1\n00:00:00,000 --> 00:00:01,500\nHola.\n\n2\n00:00:01,500 --> 00:00:03,000\n¿Cómo estás?\n")
  })

  it("serializes an empty cue list as zero bytes, not a stray newline", () => {
    expect(serializeSrt([])).toBe("")
  })

  it("keeps a multi-line cue payload on its own lines", () => {
    expect(serializeSrt([{ startMs: 0, endMs: 1_000, text: "Línea uno\nLínea dos" }])).toBe(
      "1\n00:00:00,000 --> 00:00:01,000\nLínea uno\nLínea dos\n",
    )
  })

  it("numbers from the list, so a left-out cue leaves no hole", () => {
    // What the caller hands over is already scoped (hidden cells gone,
    // ?validated=1 applied). A gap in cue numbering truncates the file for a
    // player that reads them sequentially.
    const body = serializeSrt([
      { startMs: 0, endMs: 1_000, text: "uno" },
      { startMs: 4_000, endMs: 5_000, text: "tres" },
    ])
    expect(body.split("\n\n").map((block) => block.split("\n")[0])).toEqual(["1", "2"])
  })

  it("passes inline subtitle markup through verbatim", () => {
    expect(serializeSrt([{ startMs: 0, endMs: 1_000, text: "<i>Dios</i> sueña" }])).toContain(
      "<i>Dios</i> sueña",
    )
  })

  it("leaves right-to-left text exactly as it is — no bidi marks added", () => {
    const arabic = "حلم الله"
    const body = serializeSrt([{ startMs: 0, endMs: 1_000, text: arabic }])
    expect(body).toBe(`1\n00:00:00,000 --> 00:00:01,000\n${arabic}\n`)
    expect([...body].some((ch) => ch >= "‎" && ch <= "‏")).toBe(false)
  })
})
