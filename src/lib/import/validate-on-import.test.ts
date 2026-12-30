import { afterEach, describe, expect, it } from "vitest"
import {
  getValidateOnImport,
  resolveValidateOnImport,
  setValidateOnImport,
} from "./validate-on-import"

afterEach(() => setValidateOnImport(true))

describe("validate on import", () => {
  it("is on until somebody turns it off", () => {
    expect(getValidateOnImport()).toBe(true)
    expect(resolveValidateOnImport({})).toBe(true)
  })

  it("follows the dialog's choice when the import context does not say", () => {
    setValidateOnImport(false)
    expect(resolveValidateOnImport({})).toBe(false)
  })

  it("lets an import context decide for itself either way", () => {
    expect(resolveValidateOnImport({ validateImportedTargets: false })).toBe(false)
    setValidateOnImport(false)
    expect(resolveValidateOnImport({ validateImportedTargets: true })).toBe(true)
  })
})
