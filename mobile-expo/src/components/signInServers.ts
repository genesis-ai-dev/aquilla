// Which server Sign in opens on, and whether it shows the picker (plain TypeScript, tested in tests/signIn.test.ts).
//   - A build for other people opens on Aquilla, with no picker: nobody signs in to dev, a local test server or the
//     sample by mistake.
//   - A test build opens on Aquilla dev, with the picker.
//   - An admin who chose a server in Preferences (kept on the phone) gets that server and the picker, on any build.

export type ServerId = 'aquilla' | 'dev' | 'local' | 'sample'

export function signInServers(opts: { testBuild: boolean; adminChoice?: ServerId }): { start: ServerId; showPicker: boolean } {
  if (opts.adminChoice) return { start: opts.adminChoice, showPicker: true }
  if (opts.testBuild) return { start: 'dev', showPicker: true }
  return { start: 'aquilla', showPicker: false }
}
