import { useLayoutEffect, useRef, useState } from "react"
import { DirectionProvider } from "@base-ui/react/direction-provider"
import { Slider as SliderPrimitive } from "@base-ui/react/slider"

import { cn } from "@/lib/utils"

/**
 * AQU-2498 (review, Nov 9): the direction the slider is drawn in, from the
 * nearest `dir` above it. Base UI places the fill and the thumb from the
 * inline start (the right, under an Arabic or Urdu `<html dir="rtl">`) but
 * measures a press in the direction its provider gives, left to right when
 * there is none: a press near one end moved the thumb to the other, and a
 * drag to the right moved it left. Read where the slider sits rather than
 * from the interface language, so one inside a part pinned left to right
 * (the timeline, the media view's play strip) is measured left to right too,
 * and one in a popup follows the popup.
 */
function drawnDirection(el: Element | null): "ltr" | "rtl" {
  return el?.closest('[dir="rtl"], [dir="ltr"]')?.getAttribute("dir") === "rtl" ? "rtl" : "ltr"
}

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  ...props
}: SliderPrimitive.Root.Props) {
  // The thumb is what carries role="slider", so a label given to the slider
  // names the thumb too (Dec 7): screen readers and tests find it by name.
  const thumbLabel = (props as { "aria-label"?: string })["aria-label"]
  const _values = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : [min, max]
  const controlRef = useRef<HTMLDivElement>(null)
  const [direction, setDirection] = useState<"ltr" | "rtl">("ltr")
  // Before paint, on every render: a language switch re-renders the caller.
  useLayoutEffect(() => {
    const drawn = drawnDirection(controlRef.current)
    if (drawn !== direction) setDirection(drawn)
  })

  return (
    <DirectionProvider direction={direction}>
    <SliderPrimitive.Root
      // AQU-2498 (review, Nov 9): a plain `w-full`, so a width the caller
      // asks for replaces it. As `data-horizontal:w-full` it is emitted after
      // plain widths at the same weight and wins over them, so the full
      // playback bar's `w-24` volume slider took whatever room it was given.
      className={cn("w-full data-vertical:h-full data-vertical:w-auto", className)}
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
    >
      <SliderPrimitive.Control ref={controlRef} className="relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative grow overflow-hidden rounded-full bg-muted select-none data-horizontal:h-1 data-horizontal:w-full data-vertical:h-full data-vertical:w-1"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="bg-primary select-none data-horizontal:h-full data-vertical:w-full"
          />
        </SliderPrimitive.Track>
        {Array.from({ length: _values.length }, (_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={index}
            aria-label={thumbLabel}
            className="relative block size-3 shrink-0 rounded-full border border-ring bg-white ring-ring/50 transition-[color,box-shadow] select-none after:absolute after:-inset-2 hover:ring-3 focus-visible:ring-3 focus-visible:outline-hidden active:ring-3 disabled:pointer-events-none disabled:opacity-50"
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
    </DirectionProvider>
  )
}

export { Slider }
