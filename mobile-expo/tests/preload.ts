// The website's code (../src) imports a few packages (uuid, jszip) that live in this app's node_modules, not the repo
// root's (not installed beside a phone worktree). Metro finds them through nodeModulesPaths and tsc through tsconfig
// paths; bun resolves the website files from their own folder, so the same packages are handed to it here.
import { plugin } from 'bun'
import JSZip from 'jszip'
import * as uuid from 'uuid'

plugin({
  name: 'phone-node-modules',
  setup(build) {
    build.module('uuid', () => ({ exports: { ...uuid }, loader: 'object' }))
    build.module('jszip', () => ({ exports: { default: JSZip }, loader: 'object' }))
  },
})
