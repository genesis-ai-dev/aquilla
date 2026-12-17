// Release APKs signed with Aquilla (Expo)'s own stable key instead of the debug key (android/ is generated, so this
// is a config plugin). The key never enters the repo: the build passes -PaquillaSigning=<keystore.properties>
// (kept in _scratch-keep/phone-expo/signing/, with storeFile, storePassword, keyAlias, keyPassword). Without that
// property the release build signs with the debug key, as Expo's template does.
const { withAppBuildGradle } = require('expo/config-plugins')

const MARK = '// aquilla: release signing'

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (c) => {
    let g = c.modResults.contents
    if (g.includes(MARK)) return c
    g = g.replace(
      /signingConfigs \{\n/,
      `signingConfigs {
        ${MARK}
        if (project.hasProperty('aquillaSigning')) {
            release {
                def p = new Properties()
                file(project.property('aquillaSigning')).withInputStream { p.load(it) }
                storeFile file(p.getProperty('storeFile'))
                storePassword p.getProperty('storePassword')
                keyAlias p.getProperty('keyAlias')
                keyPassword p.getProperty('keyPassword')
            }
        }
`,
    )
    // the release BUILD TYPE's line: the first `release {` after `buildTypes {` (signingConfigs has one too, now)
    g = g.replace(
      /(buildTypes \{[\s\S]*?release \{[\s\S]*?)signingConfig signingConfigs\.debug/,
      `$1signingConfig project.hasProperty('aquillaSigning') ? signingConfigs.release : signingConfigs.debug`,
    )
    c.modResults.contents = g
    return c
  })
}
