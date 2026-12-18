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

## Updates and test builds (Dec 17: over the air through EAS Update; phone.sptc.dev retired)
- **JS-only changes go over the air.** Test builds (`EXPO_PUBLIC_TEST_BUILD=1`) ask the EAS Update channel
  `preview`; every other build asks `production` (`app.config.js` sends `expo-channel-name` in
  `updates.requestHeaders`, because a local APK isn't an EAS build). The app checks on start and when it comes back to
  the front (hourly at most), downloads unless Data saver holds downloads back on a metered network, and then shows
  "Update ready · Restart" on Home and in Preferences; it never restarts by itself, but the next cold start uses the
  new version (`src/data/appUpdate.ts`, `src/components/UpdateBanner.tsx`; expo-updates' own launch check is off:
  `checkAutomatically: ON_ERROR_RECOVERY`). Preferences → Updates shows the running update's time and id.
- Publish to testers from a committed, clean tree (`eas update --non-interactive` does NOT refuse a dirty tree: it
  bundles whatever is on disk, other agents' unfinished work included; check `git status` first, or publish from a
  `git archive <commit>` copy with node_modules symlinked in and `EAS_NO_VCS=1`), with the SAME env the APK was built with (Expo inlines
  `EXPO_PUBLIC_*`, and the channel header is part of the runtime fingerprint):
  `EXPO_PUBLIC_TEST_BUILD=1 bunx eas-cli update --channel preview --environment preview --platform android -m "<what's new>"`.
  Check that the runtime version it prints is the one in the installed APK
  (`EXPO_PUBLIC_TEST_BUILD=1 bunx expo-updates runtimeversion:resolve --platform android`). Variables set on EAS for
  the `preview` environment override the shell's; none are set today, so keep it that way (or set
  `EXPO_PUBLIC_TEST_BUILD=1` there too). Never publish to `production` without Sam.
- Testers still on an APK from before Dec 17 (APK self-update, no OTA) can't get OTA updates; the last APK published
  on phone.sptc.dev (versionCode 263511239) is the first with them.
- **Native changes need a new APK** (a new or upgraded native package, `modules/`, `app.json`/`app.config.js`/plugin
  changes, an SDK upgrade): the runtime fingerprint changes, and no OTA update reaches the old build. Build a signed
  release APK locally, in a subshell so the test env can't leak into a later `eas update` for production:
  `(export EXPO_PUBLIC_TEST_BUILD=1 AQUILLA_VERSION_CODE=$(date +%y%j%H%M); rm -rf android && CI=1 bunx expo prebuild
  --platform android --no-install && cd android && JAVA_HOME=/opt/homebrew/opt/openjdk@17 ./gradlew assembleRelease
  -PreactNativeArchitectures=armeabi-v7a,arm64-v8a -PaquillaSigning=<_scratch-keep/phone-expo/signing/keystore.properties>)`. The key lives only there (never commit
  it); every APK must be signed with it, or phones can't install over the old one. Same package
  `com.frontierrnd.aquilla.expo`; versionCode always higher.
- **Getting that APK to testers (recommended): `eas upload`.** It uploads a locally built APK to EAS and returns a
  sharable install link, so the key never leaves the Mac and nothing of ours hosts files:
  `bunx eas-cli upload --platform android --build-path <apk> --fingerprint <runtime version>`. Testers open the link
  on the phone, download, and install over the old app (Android asks once to allow installs from the browser). Then
  publish an OTA update for the new fingerprint as above. (The alternative, `eas build --profile preview` in the cloud
  with `credentialsSource: local`, also gives an install link, but sends the signing key to EAS's build servers with
  every build and costs build minutes; don't run a cloud build without Sam.)

Expo changes every SDK: read the versioned docs (https://docs.expo.dev/llms.txt) before relying on memory.
