import { describe, it, expect } from "vitest"
import { runCheck, withoutIdmlBreakNewlines } from "./double-space"

describe("double-space", () => {
  it("flags consecutive spaces", () => {
    const spans = runCheck("Hello world", "Bonjour  monde")
    expect(spans).not.toBeNull()
    expect(spans![0].matchedText).toBe("  ")
  })

  it("flags leading whitespace", () => {
    expect(runCheck("Hello", " Bonjour")).not.toBeNull()
  })

  it("flags trailing whitespace", () => {
    expect(runCheck("Hello", "Bonjour ")).not.toBeNull()
  })

  it("returns null when source has matching double space (intentional)", () => {
    expect(runCheck("col1  col2", "col1  col2")).toBeNull()
  })

  it("returns null on clean target", () => {
    expect(runCheck("Hello world", "Bonjour monde")).toBeNull()
  })

  it("drops a trailing newline that is only an IDML forced line break", () => {
    const html = `<p data-idml-version="2"><span data-idml-slot="0">Hi</span><br data-idml-token="0" data-idml-token-kind="br"></p>`
    expect(withoutIdmlBreakNewlines("สวัสดี\n", html)).toBe("สวัสดี")
    expect(runCheck(
      withoutIdmlBreakNewlines("Hello", html),
      withoutIdmlBreakNewlines("สวัสดี\n", html),
    )).toBeNull()
    expect(withoutIdmlBreakNewlines("สวัสดี \n", html)).toBe("สวัสดี ")
  })

  it("drops the newline left behind when a copied line break was taken back out", () => {
    const repaired = `<p data-idml-version="2"><span data-idml-slot="0" data-idml-character-style="S" data-idml-protected="slot">النطاق</span></p>`
    expect(withoutIdmlBreakNewlines("النطاق\n", repaired)).toBe("النطاق")
    // A line break the translator typed inside the slot is still theirs.
    const typed = repaired.replace("النطاق", "النطاق<br>")
    expect(withoutIdmlBreakNewlines("النطاق\n", typed)).toBe("النطاق\n")
  })
})
