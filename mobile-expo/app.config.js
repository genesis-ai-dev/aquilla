// app.json plus what a build sets at build time (read by `expo prebuild`; nothing secret in here):
//   EXPO_PUBLIC_TEST_BUILD=1   a test build (platform/testBuild.ts) that takes over-the-air updates from the EAS
//                              Update channel "preview"; every other build asks "production" (data/appUpdate.ts).
//                              A locally built APK isn't an EAS build, so the channel goes in the build's own
//                              config (updates.requestHeaders). It is part of the runtime fingerprint, so `eas update`
//                              for testers must run with EXPO_PUBLIC_TEST_BUILD=1 too (AGENTS.md).
//   AQUILLA_VERSION_CODE       Android versionCode (yyDDDHHmm, always higher than the last build)
//   AQUILLA_LOCAL_HTTP=1       a build for the emulator only (never published): allows plain http, so it can sign
//                              in to a local test server on the Mac (10.0.2.2)
// Release signing: plugins/withReleaseSigning.js.
const { withAndroidManifest } = require('expo/config-plugins')
module.exports = ({ config }) => {
  const test = process.env.EXPO_PUBLIC_TEST_BUILD === '1'
  const versionCode = Number(process.env.AQUILLA_VERSION_CODE) || undefined
  const out = {
    ...config,
    android: {
      ...config.android,
      ...(versionCode ? { versionCode } : {}),
    },
    updates: {
      ...config.updates,
      requestHeaders: { 'expo-channel-name': test ? 'preview' : 'production' },
    },
    plugins: [...(config.plugins ?? []), './plugins/withReleaseSigning'],
  }
  if (process.env.AQUILLA_LOCAL_HTTP !== '1') return out
  return withAndroidManifest(out, (c) => {
    c.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true'
    return c
  })
}
