import type { ReactNode } from "react"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { useT } from "@/lib/i18n/I18nProvider"

/**
 * A menu row's icon and label, with an (i) when the row has something to
 * explain: what it does, or why it is greyed out. AQU-2260 (Sam, Oct 29): a
 * click on the (i) opens the text in place, under the label, inside the menu,
 * and a second click shuts it; it never runs the row, and hovering shows
 * nothing. The text is the row's accessible description, so a screen reader
 * hears it whether or not it is open: the row passes `textId` as its
 * `aria-describedby`, and its own label as `aria-label` so the (i) button
 * inside it does not join its name.
 *
 * Shared by the ⋯ menu (OverflowMenu) and the timeline's take menu
 * (AQU-2585), so a greyed row says why the same way in both.
 */
export function MenuItemBody({ icon, label, texts, textId, testId, badge }: {
  icon?: ReactNode
  label?: string
  /** What the (i) opens; none, and the row draws no (i). */
  texts: readonly string[]
  /** The id the row's aria-describedby names; absent, and no (i). */
  textId: string | undefined
  /** `${testId}-info` is the (i), `${testId}-reason` the text it opens. */
  testId?: string
  badge?: ReactNode
}) {
  const t = useT()
  const [open, toggle] = useInfoOpen()
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-1.5">
          {icon}
          <span className="flex-1">{label}</span>
          {textId && texts.length > 0 && (
            // A disabled row takes no pointer events; its (i) takes them back.
            <span className="pointer-events-auto ms-auto" data-testid={testId && `${testId}-info`}>
              <InfoToggle
                open={open}
                onToggle={toggle}
                label={t("common.aboutAria", { name: label ?? "" })}
                controls={textId}
              />
            </span>
          )}
        </span>
        {textId && texts.length > 0 && (
          <InfoReveal
            open={open}
            id={textId}
            testId={testId && `${testId}-reason`}
            className="max-w-64 text-xs leading-snug font-normal text-muted-foreground"
          >
            <span className="flex flex-col gap-1 pt-0.5">
              {texts.map((text) => <span key={text}>{text}</span>)}
            </span>
          </InfoReveal>
        )}
      </span>
      {badge}
    </>
  )
}
