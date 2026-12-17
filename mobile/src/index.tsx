import { registerApp } from 'nitro-ui-renderer'
import { App } from './App'

// Debug builds time every list row and warn when one binds slower than a 120 Hz frame. Debug JS is several times
// slower than release, so the warning fires on nearly every card and its pill covers the dock's status line.
// Keep it in the log only; measure row speed in a release build.
if (__DEV__) {
  const warn = console.warn.bind(console)
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].startsWith('[List] Binding row type')) {
      console.log(...args)
      return
    }
    warn(...args)
  }
}

registerApp(App)
