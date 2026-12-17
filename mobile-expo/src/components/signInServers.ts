// Which server Sign in opens on (plain TypeScript, tested in tests/signIn.test.ts). Sign in never shows a server
// picker, on any build (q321, Sam Dec 17: "nothing of it on the login page whatsoever"); admins switch servers in
// Preferences.
//   - A build for other people opens on Aquilla.
//   - A test build opens on Aquilla dev.
//   - An admin who chose a server in Preferences (kept on the phone) gets that server, on any build.

export type ServerId = 'aquilla' | 'dev' | 'local' | 'sample'

export function signInServers(opts: { testBuild: boolean; adminChoice?: ServerId }): { start: ServerId; showPicker: boolean } {
  if (opts.adminChoice) return { start: opts.adminChoice, showPicker: false }
  if (opts.testBuild) return { start: 'dev', showPicker: false }
  return { start: 'aquilla', showPicker: false }
}
