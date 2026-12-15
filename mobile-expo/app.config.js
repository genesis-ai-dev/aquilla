// app.json plus what a build sets at build time (read by `expo prebuild`; nothing secret in here):
//   EXPO_PUBLIC_TEST_BUILD=1   a test build: Sign in starts on Aquilla dev with the server picker
//                              (platform/testBuild.ts), and the manifest asks for REQUEST_INSTALL_PACKAGES so the
//                              app can update itself from an APK (data/selfUpdate.ts, modules/aquilla-update)
//   EXPO_PUBLIC_UPDATE_URL     where a test build looks for a newer APK (https://phone.sptc.dev/expo-latest.json)
//   AQUILLA_VERSION_CODE       Android versionCode (yyDDDHHmm, always higher than the last build)
//   AQUILLA_LOCAL_HTTP=1       a build for the emulator only (never published): allows plain http, so it can sign
//                              in to a local test server on the Mac (10.0.2.2)
// Release signing: plugins/withReleaseSigning.js.
const { withAndroidManifest } = require('expo/config-plugins')
module.exports = ({ config }) => {
  const test = process.env.EXPO_PUBLIC_TEST_BUILD === '1'
  const versionCode = Number(process.env.AQUILLA_VERSION_CODE) || undefined
  const permissions = [...(config.android?.permissions ?? []), ...(test ? ['android.permission.REQUEST_INSTALL_PACKAGES'] : [])]
  const out = {
    ...config,
    android: {
      ...config.android,
      ...(versionCode ? { versionCode } : {}),
      ...(permissions.length ? { permissions } : {}),
    },
    plugins: [...(config.plugins ?? []), './plugins/withReleaseSigning'],
  }
  if (process.env.AQUILLA_LOCAL_HTTP !== '1') return out
  return withAndroidManifest(out, (c) => {
    c.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true'
    return c
  })
}
