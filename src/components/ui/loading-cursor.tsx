import { cn } from "@/lib/utils"

/**
 * Blinking terminal-style cursor that marks where a region's content is still
 * being written: a table's first row, a panel's list. One per region, and none
 * in the sidebar or breadcrumb: a page that is loading shows ONE loading line
 * (ui/loading-overlay.tsx), not a cursor in every part of the frame. It
 * inherits the font size of its parent, so it sits on the baseline the text
 * will land on. Purely decorative: the container announces the loading state
 * (`role="status"` / `aria-busy`).
 */
function LoadingCursor({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="loading-cursor"
      aria-hidden="true"
      className={cn(
        "inline-block h-[1em] w-[0.5em] translate-y-[0.1em] rounded-[2px] bg-foreground/50 animate-cursor-blink motion-reduce:animate-none motion-reduce:opacity-40",
        className,
      )}
      {...props}
    />
  )
}

export { LoadingCursor }
