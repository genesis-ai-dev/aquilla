# Aquilla phone app (Expo)

The Expo rebuild of the Aquilla Android/iOS app (decided Dec 14, 2026). The NitroUI app in `../mobile/` is the
reference for behaviour, logic and tests; don't copy its NitroUI workarounds.

## Stack
- Expo SDK 58, Expo Router (native stack; native tabs for Home, Inbox, You), React Compiler on.
- HeroUI Native for components, styled with Uniwind (Tailwind). Brand colours and the Geist font come from the main
  app's theme (`../src/index.css`), mapped onto HeroUI's colour roles in `src/global.css`.
- LegendList for every list. `src/components/CloseButton.tsx` for every X. No custom animations.
- Storage: MMKV, encrypted with a key kept in the secure store (`src/platform/storage.ts`).
- Package manager: bun (`bun.lock`). Install packages with `bunx expo install <pkg>`.

## Layout
- `src/app/` routes only. `src/components/` UI pieces. `src/state/` app state (session, admin, agent controller).
- `src/data/` the data layer, plain TypeScript, ported from `../mobile/src/data/`. It imports the website's own
  rules through `@/` (= `../src/`), so Metro watches `../src` and `../db/shared` (metro.config.js).
- `src/platform/` the phone-specific glue (storage, Live socket).
- `tests/` bun tests for the data layer and session: `bun test`.

## Commands
- `bun test`, `bunx tsc --noEmit`.
- Dev build: `bunx expo prebuild --platform android` then `cd android && ./gradlew assembleDebug
  -PreactNativeArchitectures=arm64-v8a`, install the APK, and `bunx expo start --dev-client`. Expo Go can't run it.
- `android/` and `ios/` are generated (CNG); configure them through `app.json` and config plugins only.

Expo changes every SDK: read the versioned docs (https://docs.expo.dev/llms.txt) before relying on memory.
