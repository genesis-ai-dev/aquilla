// Light or dark (Dec 14). Kept apart from colors.ts so it has no native imports (tests load it).

export type ColorScheme = 'light' | 'dark'

export type ThemeChoice = 'system' | 'light' | 'dark'

/** The scheme to draw in: the app's choice, or the phone's when it follows the phone. */
export function resolveScheme(choice: ThemeChoice | undefined, system: ColorScheme | string | undefined): ColorScheme {
  if (choice === 'light' || choice === 'dark') return choice
  return system === 'dark' ? 'dark' : 'light'
}

class ThemeMode {
  private choice: ThemeChoice = 'system'
  private listeners = new Set<() => void>()
  get = () => this.choice
  set(choice: ThemeChoice) {
    if (choice === this.choice) return
    this.choice = choice
    for (const l of [...this.listeners]) l()
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
}
export const themeMode = new ThemeMode()

