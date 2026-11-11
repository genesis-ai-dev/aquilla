// AQU-2501 (Sam, Nov 10), stage 2: what a hold tells the person, once, in
// plain words — the line it moved past after the patience ran out, or that
// the device has stopped the sound and a tap brings it back. A toast, as the
// app's other passing notices are (omni-warmup-toast.tsx). Its own module so
// the queue's suites can see what was said without a toaster.

import { toast } from "@/components/ui/toast"
import { t } from "@/lib/i18n/standalone"

/** Part of a line did not load in time, and Play moved on past it. */
export function sayLineSkipped(line: string): void {
  toast.add({ type: "info", title: t("audio.hold.skipped", { line }) })
}

/** The device stopped the sound (a phone call, the tab gone away), and
 *  playback waits for a tap on Play to bring it back. */
export function sayTapToHear(): void {
  toast.add({ id: "audio-hold-tap", type: "info", title: t("audio.hold.tapToHear") })
}

/** How a line is named to the person: its own label, or its place in the file. */
export function lineName(label: string | undefined, index: number): string {
  return label && label.trim() ? label.trim() : t("audio.hold.lineNumber", { n: index + 1 })
}
