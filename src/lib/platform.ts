// Which keyboard conventions this machine follows. (AQU-646 stage 2b)
//
// THE APP DELIBERATELY DOES NOT CARE ALMOST EVERYWHERE, and that is right:
// every `metaKey || ctrlKey` in the codebase treats the two as interchangeable,
// which is the correct reading for "the additive modifier" on a shortcut. This
// module exists for the ONE place where they are not interchangeable.
//
// On macOS the browser turns **ctrl + primary click into a `contextmenu`
// event**. That is not something we opt into or can suppress — it is the
// platform's own synthesis, and it is how the timeline's track menu opens. So
// on a Mac, ctrl-click cannot ALSO mean "add this track to the selection": the
// same gesture would open a menu and change the selection under it. ⌘ is the
// additive modifier there, as it is in Finder and in Logic.
//
// Everywhere else ctrl IS the additive modifier and there is no conflict, so it
// keeps working.

/**
 * Is this an Apple platform, where ctrl+click is the context-menu gesture?
 *
 * `userAgentData.platform` first (the un-deprecated source), falling back to
 * `navigator.platform`, and finally to the UA string for older browsers.
 * Defaults to FALSE when nothing can be read — in a headless or non-browser
 * environment there is no ctrl+click synthesis to collide with, so treating
 * ctrl as additive is the harmless answer.
 */
export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false
  const withData = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = withData.userAgentData?.platform ?? navigator.platform ?? ""
  if (platform) return /mac|iphone|ipad|ipod/i.test(platform)
  return /mac|iphone|ipad|ipod/i.test(navigator.userAgent ?? "")
}

/**
 * AQU-2471 (Sam, Nov 9): is this a phone or a tablet, rather than a computer?
 *
 * Playback sizes its limits by it: phones and iPads start pausing or refusing
 * audio players, and run out of memory, far sooner than a computer does.
 *
 * iPadOS asks for the desktop site, so its browser reports itself as a Mac.
 * A Mac has no touch screen, though, so a "Mac" with several touch points is
 * an iPad. Defaults to FALSE when nothing can be read (a headless run, the
 * unit suite): a computer's limits are the ones that held before this.
 */
export function isHandheldDevice(): boolean {
  if (typeof navigator === "undefined") return false
  const withData = navigator as Navigator & { userAgentData?: { mobile?: boolean } }
  if (withData.userAgentData?.mobile === true) return true
  const ua = navigator.userAgent ?? ""
  if (/iphone|ipad|ipod|android|mobile/i.test(ua)) return true
  return /macintosh|mac os x/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1
}

/** Keycap name for the modifier that seeks karaoke playback (MouseEvent.altKey). */
export function altClickModifierLabel(): "Option" | "Alt" {
  return isApplePlatform() ? "Option" : "Alt"
}
