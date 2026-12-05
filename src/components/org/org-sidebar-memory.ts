/**
 * The permission-gated entries as they last settled, per account and org.
 *
 * Every org page mounts its own sidebar, and each mount re-asks the server
 * what the caller may see. Without a memory the gated entries dropped out and
 * printed back in on every navigation. Display only: each destination still
 * enforces its own gate, so a stale entry here opens nothing.
 */
export type SettledNav = { members: boolean; egress: boolean; platformAdmin: boolean }
export const settledNav = new Map<string, SettledNav>()

/**
 * Whether a sidebar has already typed its nav in this session. The reveal is
 * for the first paint; replaying it on every page's fresh sidebar made the
 * whole list blink and slide on each navigation.
 */
export const navReveal = { done: false }

/** Test seam: forget what earlier sidebars settled on. */
export function resetOrgSidebarMemory() {
  settledNav.clear()
  navReveal.done = false
}
