import * as React from "react"
import { Link, type LinkProps } from "react-router-dom"
import { ChevronLeft, ChevronRight } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * Navigation rows for index / hub surfaces (Settings, Preferences). Instead of
 * dropping every form onto one page, these pages list their sections as large,
 * tappable rows — a leading icon tile, a title, an optional right-aligned hint
 * (a count or the current value, e.g. "System", "12", "Maintainer"; hidden on
 * small screens so the title keeps the row), and a chevron — that navigate into
 * a focused detail sub-page. Same visual family as the Section primitive in
 * page.tsx: one bordered, rounded-lg card with the border carrying the
 * separation in both light and dark themes.
 */

/**
 * A group of NavRows in a single bordered card, with an optional group label
 * above it — smaller than the page title, same foreground color.
 */
function NavList({
  label,
  className,
  children,
}: {
  label?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn("space-y-2", className)}>
      {label ? (
        <p className="ps-4 font-heading text-base font-medium tracking-tight text-foreground">
          {label}
        </p>
      ) : null}
      <div className="divide-y overflow-hidden rounded-lg border bg-card">
        {children}
      </div>
    </div>
  )
}

/**
 * A single navigation row. `hint` sits to the right of the title from `sm` up
 * (truncated so a long value never crowds out the title) with a chevron
 * trailing it. Below `sm` the current value is omitted so icon, title, and
 * chevron keep a usable tap target.
 */
function NavRow({
  to,
  icon: Icon,
  title,
  description,
  hint,
  className,
  state,
}: {
  to: string
  icon?: React.ComponentType<{ className?: string }>
  title: React.ReactNode
  description?: React.ReactNode
  hint?: React.ReactNode
  className?: string
  state?: LinkProps["state"]
}) {
  return (
    <Link
      to={to}
      state={state}
      className={cn(
        "flex items-center gap-3 px-4 py-3.5 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
        className,
      )}
    >
      {Icon ? (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border bg-muted/40 text-muted-foreground">
          <Icon className="size-5" />
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{title}</span>
        {description ? (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{description}</span>
        ) : null}
      </span>
      {hint ? (
        <span className="hidden max-w-[45%] shrink-0 truncate text-sm text-muted-foreground tabular-nums sm:block">
          {hint}
        </span>
      ) : null}
      <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 rtl:-scale-x-100" />
    </Link>
  )
}

/**
 * A small "back to the index" control for the top-left of a detail/submenu page.
 * Pairs with the section card's own title below it, so a submenu page reads as
 * "‹ Settings" then the section heading — self-sufficient navigation inside the
 * main area without relying on the header breadcrumb.
 *
 * Prefer `to` for plain navigation. Use `onClick` when the caller needs to
 * intercept (e.g. discard-unsaved confirmation) before leaving. Hover padding
 * stays even (`px-1.5`); `-ms-1.5` only outdents the chip to the page column.
 */
function BackLink({
  to,
  onClick,
  label,
  className,
}: {
  to?: string
  onClick?: () => void
  label: React.ReactNode
  className?: string
}) {
  const classes = cn(
    "group -ms-1.5 inline-flex w-fit items-center gap-1 self-start rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-accent/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
    className,
  )
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={classes}>
        <ChevronLeft className="size-4 rtl:-scale-x-100" />
        {label}
      </button>
    )
  }
  return (
    <Link to={to!} className={classes}>
      <ChevronLeft className="size-4 rtl:-scale-x-100" />
      {label}
    </Link>
  )
}

export { NavList, NavRow, BackLink }
