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
- `android/` and `ios/` are generated (CNG); configure them through `app.json`, `app.config.js` and config plugins only.
- Test APK ("Aquilla (Expo)", published on phone.sptc.dev beside the NitroUI app; steps in
  `_scratch-keep/phone-public/README.md`): `EXPO_PUBLIC_TEST_BUILD=1 EXPO_PUBLIC_UPDATE_URL=https://phone.sptc.dev/expo-latest.json
  AQUILLA_VERSION_CODE=$(date +%y%j%H%M)` for both `expo prebuild` and `./gradlew assembleRelease
  -PaquillaSigning=<_scratch-keep/phone-expo/signing/keystore.properties>`. The key lives only there (never commit it);
  every update must be signed with it. Test builds update themselves from the APK (modules/aquilla-update); EAS Update
  (expo-updates) stays configured for later.

Expo changes every SDK: read the versioned docs (https://docs.expo.dev/llms.txt) before relying on memory.
