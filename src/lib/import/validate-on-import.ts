/**
 * AQU-2997: should the import that is about to run validate the translation it
 * brings in?
 *
 * On by default, and on again every time the import dialog opens: text that
 * arrives already translated is finished work, and it has to count as
 * validated before AI drafting will use it as an example. The dialog's
 * checkbox is the way to turn it off for one import.
 *
 * Held here, not threaded through the dialog's twenty panels, because every
 * import path already reads one `ImportContext` in `lib/import.ts`. A context
 * that sets `validateImportedTargets` itself wins over this.
 *
 * Deliberately not stored: an opt-out that survived a reload would quietly
 * turn the default off for every later import on that device.
 */

import { useSyncExternalStore } from "react"

const listeners = new Set<() => void>()
let enabled = true

export function getValidateOnImport(): boolean {
  return enabled
}

export function setValidateOnImport(on: boolean): void {
  if (enabled === on) return
  enabled = on
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Reactive read of the choice for the import in progress. */
export function useValidateOnImport(): boolean {
  return useSyncExternalStore(subscribe, getValidateOnImport, () => true)
}

/** What an import does when its context does not say. */
export function resolveValidateOnImport(ctx: { validateImportedTargets?: boolean }): boolean {
  return ctx.validateImportedTargets ?? enabled
}
