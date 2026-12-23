import { afterEach, describe, expect, it } from "vitest"
import { loadCatalog } from "@/lib/i18n/messages"
import { writeStoredLocale } from "@/lib/i18n/store"
import { requiredString } from "./schemas"

afterEach(() => localStorage.clear())

describe("requiredString", () => {
  it("names the field in the language of the sentence around it (AQU-3025)", async () => {
    // Built in English first, as every form does at module scope.
    const schema = requiredString("auth.login.passwordLabel")
    expect(schema.safeParse(" ").error?.issues[0].message).toBe("Password is required")

    await loadCatalog("es")
    writeStoredLocale("es")
    const message = schema.safeParse(" ").error?.issues[0].message
    expect(message).toBeTruthy()
    expect(message).not.toContain("Password")
  })
})
