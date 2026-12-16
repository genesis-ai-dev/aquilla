// Metro for the Expo app. Two additions to Expo's defaults:
//  - Uniwind (Tailwind for React Native), which HeroUI Native styles with; the CSS entry is src/global.css.
//  - The repo's shared code: the data layer imports the website's own rules (../src/lib, ../db/shared) so the
//    phone and the website agree on roles and floors. Metro has to watch those folders to bundle them.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')
const { withUniwindConfig } = require('uniwind/metro')

const root = path.resolve(__dirname, '..')
const config = getDefaultConfig(__dirname)
config.watchFolders = [path.join(root, 'src'), path.join(root, 'db', 'shared'), path.join(root, 'shared')]
// The website's code imports a few packages (uuid, jszip): they come from this app's node_modules, as the repo root's
// node_modules isn't installed beside a phone worktree.
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')]

// LiveStore's ids come from nanoid, whose package sends React Native to its Node build (node:crypto) because Metro
// doesn't read the "browser" export condition. Its browser build is the one for phones (crypto.getRandomValues,
// which src/sync/polyfills.ts makes sure of).
const resolveDefault = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'nanoid' && platform !== 'web') {
    const pkg = require.resolve('nanoid/package.json', { paths: [path.dirname(context.originModulePath)] })
    return { type: 'sourceFile', filePath: path.join(path.dirname(pkg), 'index.browser.js') }
  }
  // uuid (for the website's parsers) names its entry only through package "exports"; its browser build is the one
  // for phones (crypto.getRandomValues)
  if (moduleName === 'uuid') return { type: 'sourceFile', filePath: path.join(__dirname, 'node_modules', 'uuid', 'dist', 'index.js') }
  return (resolveDefault ?? context.resolveRequest)(context, moduleName, platform)
}

module.exports = withUniwindConfig(config, { cssEntryFile: './src/global.css', dtsFile: './src/uniwind-types.d.ts' })
