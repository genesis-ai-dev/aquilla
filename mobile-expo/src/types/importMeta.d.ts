// The website's code reads build settings from `import.meta.env` (Vite). On the phone Expo turns `import.meta` into a
// registry object with no `env`, so those reads come back undefined, which the website's code treats as "not set".
interface ImportMeta {
  readonly env?: Record<string, string | undefined>
}
