// Which server Sign in opens on (plain TypeScript, tested in tests/signIn.test.ts). Sign in never shows a server
// picker, on any build (q321, Sam Dec 17: "nothing of it on the login page whatsoever"); admins switch servers in
// Preferences.
//   - Every build opens on Aquilla, test builds too (q326, Sam Dec 18), so testers meet their real projects.
//   - An admin who chose a server in Preferences (kept on the phone) gets that server, on any build.
// The sample is not a server anyone can pick any more (q326: "leave out the sample entirely").

export type ServerId = 'aquilla' | 'dev' | 'local'

export function signInServers(opts: { adminChoice?: ServerId }): { start: ServerId; showPicker: boolean } {
  return { start: opts.adminChoice ?? 'aquilla', showPicker: false }
}
