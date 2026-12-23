import * as React from "react"
import { CalendarIcon } from "lucide-react"

import { formatDateInput, parseDateInput } from "@/lib/i18n/date-input"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { Calendar } from "@/components/ui/calendar"
import { FieldError } from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

/** Parse API deadline "YYYY-MM-DD" as a local calendar date. */
export function deadlineStringToDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return undefined
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

/** Format a local calendar date as API deadline "YYYY-MM-DD". */
export function dateToDeadlineString(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

/** A finished numbers-only date ("03/04/2026"), which the field never guesses at. */
const NUMERIC_DATE = /^\s*\d{1,2}\D{1,3}\d{1,2}\D{1,3}\d{4}\s*$/
/** The text stops at a lone digit, so "July 1" may still become "July 15". */
const DAY_UNFINISHED = /(^|\D)\d$/

/** Bounds for calendar month/year dropdowns (deadlines may be set years ahead). */
function calendarMonthBounds(now = new Date()) {
  const year = now.getFullYear()
  return {
    startMonth: new Date(year - 1, 0),
    endMonth: new Date(year + 30, 11),
  }
}

interface DatePickerProps {
  value?: Date
  onChange: (date: Date | undefined) => void
  disabled?: boolean
  placeholder?: string
  id?: string
}

export function DatePicker({
  value,
  onChange,
  disabled,
  placeholder,
  id,
}: DatePickerProps) {
  const { t, locale } = useI18n()
  // The example comes from the same formatter the field reads back, so typing it always works.
  const example = formatDateInput(new Date(2025, 5, 1), locale)
  const valueKey = value ? dateToDeadlineString(value) : ""
  const [open, setOpen] = React.useState(false)
  const [textValue, setTextValue] = React.useState(() => (value ? formatDateInput(value, locale) : ""))
  const [left, setLeft] = React.useState(false)
  const [month, setMonth] = React.useState<Date | undefined>(value)

  // Keep what the user is typing when it already says this date; the field
  // tidies it on blur. Any other new value replaces the text.
  React.useEffect(() => {
    const date = deadlineStringToDate(valueKey)
    setTextValue((current) => {
      const typed = parseDateInput(current, locale)
      if (typed && dateToDeadlineString(typed) === valueKey) return current
      return date ? formatDateInput(date, locale) : ""
    })
    setMonth(date)
  }, [valueKey, locale])

  const unread = textValue.trim() !== "" && !parseDateInput(textValue, locale)
  const showError = unread && (left || NUMERIC_DATE.test(textValue))
  const errorId = `${id ?? "date"}-error`

  const commit = (date: Date) => {
    if (dateToDeadlineString(date) !== valueKey) onChange(date)
    setMonth(date)
  }
  const finishTyping = () => {
    const parsed = parseDateInput(textValue, locale)
    if (parsed) {
      commit(parsed)
      setTextValue(formatDateInput(parsed, locale))
    }
    setLeft(true)
  }

  const pickerId = id ? `${id}-picker` : "date-picker"
  const { startMonth, endMonth } = calendarMonthBounds()

  return (
    <div className="w-full min-w-0">
      <InputGroup>
        <InputGroupInput
          id={id}
          value={textValue}
          placeholder={placeholder ?? example}
          disabled={disabled}
          aria-invalid={showError || undefined}
          aria-describedby={showError ? errorId : undefined}
          onChange={(e) => {
            const next = e.target.value
            setTextValue(next)
            setLeft(false)
            if (!next.trim()) {
              onChange(undefined)
              return
            }
            const parsed = parseDateInput(next, locale)
            if (parsed && !DAY_UNFINISHED.test(next)) commit(parsed)
          }}
          onBlur={finishTyping}
          onKeyDown={(e) => {
            if (e.key === "Enter") finishTyping()
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setOpen(true)
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
              render={
                <InputGroupButton
                  id={pickerId}
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("common.selectDate")}
                  disabled={disabled}
                >
                  <CalendarIcon />
                  <span className="sr-only">{t("common.selectDate")}</span>
                </InputGroupButton>
              }
            />
            <PopoverContent
              className="w-auto overflow-hidden p-0"
              align="end"
              alignOffset={-8}
              sideOffset={10}
            >
              <Calendar
                mode="single"
                selected={value}
                month={month}
                defaultMonth={value}
                startMonth={startMonth}
                endMonth={endMonth}
                captionLayout="dropdown"
                onMonthChange={setMonth}
                disabled={disabled}
                onSelect={(date) => {
                  onChange(date)
                  setTextValue(date ? formatDateInput(date, locale) : "")
                  setOpen(false)
                }}
              />
            </PopoverContent>
          </Popover>
        </InputGroupAddon>
      </InputGroup>
      {showError && <FieldError id={errorId} className="mt-1">{t("common.dateNotRead", { example })}</FieldError>}
    </div>
  )
}
