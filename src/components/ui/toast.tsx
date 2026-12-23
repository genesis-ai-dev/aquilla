import * as React from "react"
import { Toast as ToastPrimitive } from "@base-ui/react/toast"
import type {
  ToastManagerAddOptions,
  ToastManagerPromiseOptions,
  ToastManagerUpdateOptions,
} from "@base-ui/react/toast"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n/I18nProvider"
import { setToastUndoAt, undoShortcutOwner } from "@/lib/history/arbiter"
import { XIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"

const toastManager = ToastPrimitive.createToastManager()

/** Stable string key for auto-dedupe; null when content isn't string-keyed. */
function toastTextKey(value: React.ReactNode | undefined): string | null {
  if (typeof value === "string" || typeof value === "number") return String(value)
  return null
}

/** A string message is the title. A function is resolved against the settlement. */
function promiseMessage<Data extends object>(
  options:
    | string
    | ToastManagerUpdateOptions<Data>
    | ((value: never) => string | ToastManagerUpdateOptions<Data>),
  value?: unknown,
): ToastManagerUpdateOptions<Data> {
  const resolved = typeof options === "function" ? options(value as never) : options
  return typeof resolved === "string" ? { title: resolved } : resolved
}

/**
 * Prefer an explicit `id`. Otherwise derive one from type + title/description so
 * repeated identical toasts upsert (Base UI increments `updateKey`) instead of stacking.
 */
function withDedupeId<Data extends object>(
  options: ToastManagerAddOptions<Data>,
): ToastManagerAddOptions<Data> {
  if (options.id != null) return options
  const title = toastTextKey(options.title)
  const description = toastTextKey(options.description)
  if (title == null && description == null) return options
  return {
    ...options,
    id: `toast:${options.type ?? "default"}:${title ?? ""}:${description ?? ""}`,
  }
}

/**
 * Toasts whose latest change came through `toast.update` (AQU-2125). The pulse
 * means "that happened again", which is what a repeated `add` is; an update is
 * a progress count ticking or a loading toast turning into its result, and a
 * character import that reports every tenth line would otherwise throb the
 * whole way through.
 */
const quietUpdates = new Set<string>()

const toast = {
  ...toastManager,
  add<Data extends object = object>(options: ToastManagerAddOptions<Data>) {
    const deduped = withDedupeId(options)
    if (deduped.id != null) quietUpdates.delete(deduped.id)
    return toastManager.add(deduped)
  },
  update: ((id, updates) => {
    quietUpdates.add(id)
    return toastManager.update(id, updates)
  }) as typeof toastManager.update,
  close: ((id) => {
    if (id != null) quietUpdates.delete(id)
    return toastManager.close(id)
  }) as typeof toastManager.close,
  /**
   * One toast for a job. The manager's `promise` writes the store directly, so
   * the result would pulse (AQU-2125 keeps a settled toast still). Reject to
   * show `error`; a resolved value shows `success`.
   */
  promise<Value, Data extends object = object>(
    promiseValue: Promise<Value>,
    options: ToastManagerPromiseOptions<Value, Data>,
  ): Promise<Value> {
    const id = toast.add({
      ...promiseMessage(options.loading),
      type: "loading",
      // Each job is its own toast. Title dedupe would let a second line reuse
      // the first line's toast and settle it early.
      id: `promise:${crypto.randomUUID()}`,
    })
    return promiseValue.then(
      (result) => {
        toast.update(id, { ...promiseMessage(options.success, result), type: "success" })
        return result
      },
      (error: unknown) => {
        toast.update(id, { ...promiseMessage(options.error, error), type: "error" })
        return Promise.reject(error)
      },
    )
  },
}

function ToastProvider({ ...props }: ToastPrimitive.Provider.Props) {
  return <ToastPrimitive.Provider {...props} />
}

function ToastPortal({ ...props }: ToastPrimitive.Portal.Props) {
  return <ToastPrimitive.Portal data-slot="toast-portal" {...props} />
}

function ToastViewport({ className, ...props }: ToastPrimitive.Viewport.Props) {
  const t = useT()
  return (
    <ToastPrimitive.Viewport
      data-slot="toast-viewport"
      aria-label={t("comments.inbox.title")}
      className={cn(
        "pointer-events-none fixed inset-x-4 bottom-4 z-[100] mx-auto w-auto max-w-sm outline-none sm:right-4 sm:left-auto sm:mx-0 sm:w-full",
        className
      )}
      {...props}
    />
  )
}

function Toast({ className, ...props }: ToastPrimitive.Root.Props) {
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      className={cn(
        // Positioning + stack only — visual chrome lives on the pulse layer so
        // scale can transition without fighting this stacking `transform`.
        // Each toast keeps its own height and sits fully above the one below.
        // Hover still sets data-expanded; the same transform applies, so the
        // pile never collapses into a peek.
        "group/toast pointer-events-auto absolute right-0 bottom-0 z-[calc(1000-var(--toast-index))] w-full origin-bottom outline-none select-none",
        "[--gap:0.75rem] [--offset-y:calc(var(--toast-offset-y)*-1+calc(var(--toast-index)*var(--gap)*-1)+var(--toast-swipe-movement-y))]",
        "h-(--toast-height) [transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))] [transition:transform_500ms_cubic-bezier(0.22,1,0.36,1),opacity_500ms,height_150ms]",
        "after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
        "data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
        "data-limited:opacity-0 data-starting-style:[transform:translateY(150%)]",
        "[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:[transform:translateY(150%)]",
        "data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:[transform:translateX(calc(var(--toast-swipe-movement-x)-150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:[transform:translateX(calc(var(--toast-swipe-movement-x)+150%))_translateY(var(--offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:[transform:translateY(calc(var(--toast-swipe-movement-y)-150%))]",
        className
      )}
      {...props}
    />
  )
}

function ToastPulse({
  pulsing,
  className,
  children,
}: {
  pulsing: boolean
  className?: string
  children?: React.ReactNode
}) {
  return (
    <div
      data-slot="toast-pulse"
      data-pulsing={pulsing ? "" : undefined}
      className={cn(
        "h-full w-full origin-bottom rounded-lg border bg-popover text-popover-foreground shadow-lg will-change-transform",
        // Expand: snappy ease-out. Settle: ease (Sonner-style; interruptible).
        "transition-transform duration-480 ease",
        "data-pulsing:scale-[1.04] data-pulsing:duration-120 data-pulsing:ease-out",
        "motion-reduce:transition-none motion-reduce:data-pulsing:scale-100",
        "focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
        className
      )}
    >
      {children}
    </div>
  )
}

/**
 * Upsert pulse via CSS transitions (interruptible), not keyframes.
 * Keyframes always restart from scale 1 — that snap is what we avoid.
 * @see https://emilkowal.ski/ui/building-a-toast-component
 */
function ToastItem({
  toast: toastItem,
}: {
  toast: ToastPrimitive.Root.ToastObject
}) {
  const [pulsing, setPulsing] = React.useState(false)
  const updateKey = toastItem.updateKey ?? 0
  const secondaryAction = secondaryActionFromToast(toastItem.data)
  // AQU-2175: a button keeps its full width, so sharing the row with the
  // message crushed the message into a one-word column. The buttons get their
  // own row underneath — rendered only when there is one, so a plain notice
  // keeps today's single row with no trailing gap.
  const hasActions = toastItem.actionProps != null || secondaryAction != null

  React.useEffect(() => {
    // First paint is updateKey 0 — skip. Only upserts pulse, and only repeats:
    // an update (progress, a result) stays still.
    if (updateKey === 0 || quietUpdates.has(toastItem.id)) return
    setPulsing(true)
    const settle = window.setTimeout(() => setPulsing(false), 120)
    return () => window.clearTimeout(settle)
  }, [updateKey, toastItem.id])

  const body = bodyFromToast(toastItem.data)
  const hasTitle = toastItem.title != null && toastItem.title !== ""

  return (
    <Toast toast={toastItem}>
      <ToastPulse pulsing={pulsing}>
        <ToastContent>
          <div
            className={
              body
                ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2"
                : "flex items-start gap-3"
            }
          >
            <ToastIcon type={toastItem.type} icon={iconFromToast(toastItem.data)} />
            {body ? (
              hasTitle ? (
                <ToastTitle className="min-w-0" />
              ) : (
                <div className="min-w-0">{body}</div>
              )
            ) : (
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <ToastTitle />
                <ToastDescription />
              </div>
            )}
            <ToastClose className="-mt-1" />
            {body && hasTitle ? <div className="col-span-2 col-start-2 min-w-0">{body}</div> : null}
          </div>
          {hasActions && (
            <div
              data-slot="toast-actions"
              className="flex flex-wrap items-center justify-end gap-2"
            >
              <ToastSecondaryAction toastId={toastItem.id} action={secondaryAction} />
              <ToastAction />
            </div>
          )}
        </ToastContent>
      </ToastPulse>
    </Toast>
  )
}

function iconFromToast(data: object | undefined): React.ReactNode | null {
  if (!data || !("icon" in data)) return null
  const icon = (data as { icon?: unknown }).icon
  return React.isValidElement(icon) ? icon : null
}

/** Replaces the title/description column when a toast carries its own body. */
function bodyFromToast(data: object | undefined): React.ReactNode | null {
  if (!data || !("body" in data)) return null
  const body = (data as { body?: unknown }).body
  return React.isValidElement(body) ? body : null
}

/**
 * A second button beside `actionProps`, passed as `data.secondaryAction`
 * (AQU-1486: "Validate all" next to "Undo"). Base UI's toast carries one
 * action; this one closes its toast after running, as the primary does.
 */
export interface ToastSecondaryActionData {
  label: string
  onClick: () => void
}

function secondaryActionFromToast(data: object | undefined): ToastSecondaryActionData | null {
  if (!data || !("secondaryAction" in data)) return null
  const action = (data as { secondaryAction?: unknown }).secondaryAction
  if (!action || typeof action !== "object") return null
  const { label, onClick } = action as { label?: unknown; onClick?: unknown }
  return typeof label === "string" && typeof onClick === "function"
    ? { label, onClick: onClick as () => void }
    : null
}

function ToastSecondaryAction({
  toastId,
  action,
}: {
  toastId: string
  action: ToastSecondaryActionData | null
}) {
  const manager = ToastPrimitive.useToastManager()
  if (!action) return null
  return (
    <Button
      data-slot="toast-secondary-action"
      variant="outline"
      size="sm"
      className="shrink-0"
      onClick={() => {
        action.onClick()
        manager.close(toastId)
      }}
    >
      {action.label}
    </Button>
  )
}

function undoFromToast(data: object | undefined): (() => void) | null {
  if (!data || !("undo" in data)) return null
  const undo = (data as { undo?: unknown }).undo
  return typeof undo === "function" ? (undo as () => void) : null
}

/** Ctrl/Cmd+Z belongs to the field when the user is typing. */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
}

function ToastList() {
  const { toasts } = ToastPrimitive.useToastManager()

  // AQU-1767: when each Undo toast first appeared, so the shortcut arbiter can
  // tell whether it is newer than the edit history's newest step.
  const firstSeenRef = React.useRef(new Map<string, number>())
  React.useEffect(() => {
    const seen = firstSeenRef.current
    const live = new Set(toasts.map((item) => item.id))
    for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id)
    const pending = toasts.find((item) => item.actionProps != null && undoFromToast(item.data) != null)
    if (pending && !seen.has(pending.id)) seen.set(pending.id, Date.now())
    setToastUndoAt(pending ? (seen.get(pending.id) ?? null) : null)
  }, [toasts])
  React.useEffect(() => () => setToastUndoAt(null), [])

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.altKey || event.shiftKey) return
      if (event.key !== "z" && event.key !== "Z") return
      if (!event.ctrlKey && !event.metaKey) return
      if (isTextEntry(event.target)) return
      // AQU-1767: the edit history answers the shortcut when its step is the
      // newer of the two; only one of them may fire.
      if (undoShortcutOwner() !== "toast") return
      const pending = toasts.find(
        (item) => item.actionProps != null && undoFromToast(item.data) != null,
      )
      const undo = pending ? undoFromToast(pending.data) : null
      if (!undo) return
      event.preventDefault()
      undo()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [toasts])

  return toasts.map((toastItem) => (
    <ToastItem key={toastItem.id} toast={toastItem} />
  ))
}

function ToastContent({ className, ...props }: ToastPrimitive.Content.Props) {
  return (
    <ToastPrimitive.Content
      data-slot="toast-content"
      className={cn(
        "flex h-full flex-col justify-center gap-2 overflow-hidden p-4",
        className
      )}
      {...props}
    />
  )
}

function ToastTitle({ className, ...props }: ToastPrimitive.Title.Props) {
  return (
    <ToastPrimitive.Title
      data-slot="toast-title"
      // AQU-2942: the card is a fixed 24rem and `ToastContent` is
      // `overflow-hidden`, so anything wider than the column is CLIPPED, not
      // scrolled — it cannot be read, and a title that is itself a control
      // (the rule card's rule name opens the rule) cannot be reached. A title
      // carries raw user content (a term, a file name, a rendering), which has
      // no reason to contain a break opportunity, so `break-words` is what
      // keeps it inside the card. `min-w-0` lets this flex/grid item shrink to
      // its column in the first place; without it the item's `min-width: auto`
      // keeps the intrinsic width and the break never happens.
      className={cn("min-w-0 text-sm font-medium break-words", className)}
      {...props}
    />
  )
}

function ToastDescription({
  className,
  ...props
}: ToastPrimitive.Description.Props) {
  return (
    <ToastPrimitive.Description
      data-slot="toast-description"
      // AQU-2942: same clip as the title — a reason line names the term and
      // the rendering it wanted, verbatim from the project's own term base.
      className={cn("min-w-0 text-sm break-words text-muted-foreground", className)}
      {...props}
    />
  )
}

function ToastAction({
  className,
  render = <Button variant="outline" size="sm" />,
  ...props
}: ToastPrimitive.Action.Props) {
  return (
    <ToastPrimitive.Action
      data-slot="toast-action"
      render={render}
      className={cn("shrink-0", className)}
      {...props}
    />
  )
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon-sm" />,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onBlur,
  ...props
}: ToastPrimitive.Close.Props) {
  const t = useT()
  const [pressing, setPressing] = React.useState(false)
  React.useEffect(() => {
    if (!pressing) return
    const clear = () => setPressing(false)
    window.addEventListener("pointerup", clear)
    window.addEventListener("pointercancel", clear)
    return () => {
      window.removeEventListener("pointerup", clear)
      window.removeEventListener("pointercancel", clear)
    }
  }, [pressing])
  return (
    <ToastPrimitive.Close
      data-slot="toast-close"
      data-pressing={pressing ? "" : undefined}
      // The stack stays open, so every toast's close button stays available.
      aria-hidden={false}
      aria-label={t("common.closeToastAriaLabel")}
      render={render}
      className={cn(
        // The control is 28px around a 16px glyph. Bleed 6px into the padding
        // so the glyph sits on the same inset as the leading icon. The ::after
        // is positioned off the padding edge, so 13px clears the 1px border and
        // leaves a 12px hit slop past the hover highlight. It stacks above the
        // title and body so that slop still receives the click.
        "relative z-10 -me-1.5 shrink-0 text-muted-foreground after:absolute after:-inset-[13px] after:content-[''] hover:text-foreground",
        "data-pressing:border-transparent! data-pressing:ring-0!",
        className
      )}
      onPointerDown={(event) => {
        setPressing(true)
        onPointerDown?.(event)
      }}
      onPointerUp={(event) => {
        setPressing(false)
        onPointerUp?.(event)
      }}
      onPointerCancel={(event) => {
        setPressing(false)
        onPointerCancel?.(event)
      }}
      onBlur={(event) => {
        setPressing(false)
        onBlur?.(event)
      }}
      {...props}
    >
      {children ?? (
        <XIcon aria-hidden="true" />
      )}
    </ToastPrimitive.Close>
  )
}

function ToastIcon({ type, icon }: { type: string | undefined; icon?: React.ReactNode | null }) {
  let glyph: React.ReactNode = icon ?? null

  if (type === "success") {
    glyph = (
      <CircleCheckIcon aria-hidden="true" />
    )
  }

  if (type === "info") {
    glyph = (
      <InfoIcon aria-hidden="true" />
    )
  }

  if (type === "warning") {
    glyph = (
      <TriangleAlertIcon aria-hidden="true" />
    )
  }

  if (type === "error") {
    glyph = (
      <OctagonXIcon className="text-destructive" aria-hidden="true" />
    )
  }

  if (type === "loading") {
    glyph = <Spinner />
  }

  if (!glyph) {
    return null
  }

  return (
    <span
      data-slot="toast-icon"
      className="mt-0.5 shrink-0 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4"
    >
      {glyph}
    </span>
  )
}

function Toaster({
  children,
  toastManager: manager = toast,
  ...props
}: ToastPrimitive.Provider.Props) {
  return (
    <ToastProvider toastManager={manager} {...props}>
      {children}
      <ToastPortal>
        <ToastViewport>
          <ToastList />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  )
}

const createToastManager = ToastPrimitive.createToastManager
const useToastManager = ToastPrimitive.useToastManager

export {
  Toaster,
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastDescription,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  createToastManager,
  toast,
  useToastManager,
}
