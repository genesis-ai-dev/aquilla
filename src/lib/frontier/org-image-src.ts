import { AUTH_BASE } from "./auth"

/**
 * q307: the <img> src for an org's imageUrl (a path on the identity server),
 * or undefined when it has none.
 *
 * Its own module, not orgs.ts: dozens of tests mock "@/lib/frontier/orgs"
 * whole, and every org avatar calls this. AUTH_BASE is read only when there is
 * an image, so a test that mocks ./auth without it still renders initials.
 */
export function orgImageSrc(imageUrl: string | null | undefined): string | undefined {
  if (!imageUrl) return undefined
  return /^https?:\/\//.test(imageUrl) ? imageUrl : `${AUTH_BASE}${imageUrl}`
}
