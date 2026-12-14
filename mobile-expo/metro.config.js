// Metro for the Expo app. Two additions to Expo's defaults:
//  - Uniwind (Tailwind for React Native), which HeroUI Native styles with; the CSS entry is src/global.css.
//  - The repo's shared code: the data layer imports the website's own rules (../src/lib, ../db/shared) so the
//    phone and the website agree on roles and floors. Metro has to watch those folders to bundle them.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')
const { withUniwindConfig } = require('uniwind/metro')

const root = path.resolve(__dirname, '..')
const config = getDefaultConfig(__dirname)
config.watchFolders = [path.join(root, 'src'), path.join(root, 'db', 'shared')]
// Shared files resolve packages from this app's node_modules only (the repo root has its own pnpm install, if any).
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')]
config.resolver.disableHierarchicalLookup = true

module.exports = withUniwindConfig(config, { cssEntryFile: './src/global.css', dtsFile: './src/uniwind-types.d.ts' })
