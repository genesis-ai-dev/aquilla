import { z } from "zod"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { t } from "@/lib/i18n/standalone"

/**
 * Non-empty after trim — standard required text field.
 *
 * Prefer refine over `z.string().trim().min(1)`: Zod's `.trim()` is a
 * transform, and TanStack Form's Standard Schema mapping can drop the
 * resulting field error after a re-submit (empty source/name fields then
 * look valid while sibling superRefine errors still show).
 *
 * It takes the KEY of the field's label, not its text: it is typically called
 * at module scope (`z.object({ name: requiredString("org.teamForm.nameLabel") })`),
 * so nothing may be resolved eagerly there — `error` accepts a function
 * (zod v4), evaluated lazily on each validation run, so the standalone `t()`
 * call happens at validation time and reflects the locale active then.
 */
export const requiredString = (labelKey: MessageKey) =>
  z.string().refine((val) => val.trim().length > 0, {
    error: () => t("workspace.forms.requiredField", { label: t(labelKey) }),
  })

export const optionalString = z.string()
