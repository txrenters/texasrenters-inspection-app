import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ExpoConfig } from 'expo/config';

/**
 * The EAS project, hardcoded on purpose.
 *
 * This is a public identifier, not a secret: it ships inside every binary as
 * `extra.eas.projectId` and again in the update URL, and it is fixed for the
 * life of the app. There is nothing to protect by holding it in the environment,
 * and holding it there cost more than it looked:
 *
 * - `expo` loads `.env.local`, but **`eas-cli` does not**. Every `eas build`,
 *   `submit`, `update` and `env` command needed the variable exported by hand,
 *   and forgetting it reports "EAS project not configured" — which sends you
 *   looking at the project link rather than at your shell.
 * - Worse, EAS Build re-evaluates this file on the build server. If the variable
 *   were missing there, `updates.url` would simply be absent and the build would
 *   ship unable to *ever* receive an over-the-air update, silently, with no way
 *   to correct it except another trip through review.
 *
 * The environment still wins if it is set, so a fork or a second project can
 * override it without editing source.
 */
const EAS_PROJECT_ID = 'ce9b1d5f-5851-4369-aa12-59b081b4556b';

const easProjectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID?.trim() || EAS_PROJECT_ID;

/**
 * The splash backgrounds.
 *
 * The artwork is now a **transparent** logo rather than a pre-composited
 * image, which removes the problem the old note here described: with a baked-in
 * background, `resizeMode: 'contain'` letterboxed the image and any mismatch
 * between the artwork's background and this value drew a visible band for the
 * whole launch. A transparent logo has no background to mismatch — the colour
 * below is the entire surface.
 */
const SPLASH_LIGHT_BACKGROUND = '#FFFFFF';

/**
 * The brand navy, from the splash artwork's own specification.
 *
 * Serves two jobs. It is the dark splash background, where the logo is now a
 * transparent PNG rather than a pre-composited image — so this colour *is* the
 * splash, and the letterboxing problem the old note described cannot happen.
 *
 * It is also the Android adaptive-icon background. Sampled against the icon
 * itself: the artwork's gradient runs from #24539F at the top-left to a darker
 * navy, and this sits inside that range. The previous #0C1E42 was near-black
 * and well outside it, so a launcher mask exposed a colour the icon never uses.
 */
const BRAND_NAVY = '#1A3F7C';

// The store identity, and the one part of this file that is effectively
// permanent: `bundleIdentifier` and `package` cannot be changed after the first
// submission without creating a separate listing and abandoning every install.
//
// These carried a `.v2` suffix and an "Inspect V2" display name until release
// preparation. That came from the period when two mobile packages existed side
// by side; `mobile-app` was deleted on 2026-07-31 and there has been one client
// since, so the suffix named a distinction that no longer exists — and it would
// have been visible on the technician's home screen forever.
//
// `inspection`, not `inspect`, to match the repository, the backend, and the
// web console's own branding.
const config: ExpoConfig = {
  name: 'TexasRenters Inspection',
  // Deliberately the odd one out, and **not** a typo to be tidied up.
  //
  // `slug` must equal the slug of the EAS project named by `extra.eas.projectId`
  // or every `eas` command refuses to run. That project was created as
  // `inspection-texas-renters`, and Expo fixes a project's slug at creation —
  // Project settings offers only a display name, so it cannot be renamed to
  // match the rest of this file. Changing it here is the only lever available.
  //
  // Nothing user-facing depends on it: the slug reaches no store listing, is not
  // the deep-link `scheme` below, and no application code reads it. Aligning it
  // with the others would cost a new EAS project, which means a new project id,
  // which means a new update URL compiled into every build.
  slug: 'inspection-texas-renters',
  /**
   * The version the stores show. **Up to 1.4.0 it was also the runtime
   * version**, through `runtimeVersion: { policy: 'appVersion' }`, which made
   * it the fence between JavaScript and the native code it needs. From 1.4.1
   * that fence is the pinned `runtimeVersion` below, and the history here is
   * about it.
   *
   * **Bump it in the same change that adds a native module.** `expo-location`
   * and `expo-task-manager` landed on 2026-08-26 while this still said 1.0.0
   * and the newest build was from the 24th. An OTA would therefore have been
   * judged compatible with binaries that had no location code in them, and
   * `shift-tracking.ts` calls `TaskManager.defineTask` at module scope, so it
   * would have crashed on import rather than degrading.
   *
   * 1.1.0 fenced those builds out: JavaScript published from here can now only
   * reach a build made from this version or later.
   *
   * 1.2.0 did the same for `expo-image-picker`, added 2026-09-22 so a
   * technician can attach photographs from the phone's own gallery. Same trap,
   * same fence: an update published without this bump would offer the gallery
   * button to a binary with no picker in it, and the import would throw on the
   * first tap.
   *
   * 1.3.0 for `expo-image-manipulator`, which brings a photograph down to the
   * long edge the camera aims for. `pictureSize` caps the capture on Android
   * and cannot on iOS -- the offered sizes come back as preset names with no
   * resolution in them -- so every iPhone photograph went up at full sensor
   * resolution, and a gallery import never met the cap at all. Measured:
   * uploads of one photograph taking 20 to 82 seconds.
   *
   * **Not bumped for `modules/exit-reasons` (2026-10-07), on purpose.** It is
   * loaded with `requireOptionalNativeModule`, which answers null on a binary
   * built without it, so an update cannot break an older 1.3.0 build -- it
   * just reports nothing there. A bump would have cut every installed phone off
   * from updates until a new build reached all of them. That exception is the
   * module's alone: anything imported normally still needs the bump.
   *
   * 1.4.0 for UIKit's own tab bar (`NativeTabs`) and navigation bars on every
   * screen (2026-10-07). No new package -- the native views are
   * react-native-screens' -- but the native tab bar is not something a 1.3.0
   * binary has ever drawn, and Liquid Glass comes only with a build made with
   * the iOS 26 SDK (`image: latest` in eas.json). A bundle that changed the
   * whole navigation shell is not one to land on a binary nobody tested it on.
   *
   * **Not bumped for `modules/background-upload` (2026-11-30)**, for the same
   * reason as `exit-reasons`: it is loaded with `requireOptionalNativeModule`,
   * and on a binary without it the queue keeps the `expo-file-system` uploader
   * it had. Uploads carry on with the app closed only on a build that has it.
   *
   * **1.4.1 (2026-12-01)** is the first build with that module, and a store
   * number rather than a fence. App Store Connect takes no new build for a
   * version once it is approved, and 1.4.0 was approved (Pending Developer
   * Release), so the build had to be numbered higher. The runtime stays 1.4.0
   * (below), so every phone already installed keeps receiving updates.
   */
  version: '1.4.1',
  orientation: 'portrait',
  scheme: 'texasrenters-inspection',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-sqlite',
    'expo-notifications',
    'expo-video',
    [
      'expo-sensors',
      {
        motionPermission: 'Allow TexasRenters Inspect to guide a slow clockwise room walkthrough.',
      },
    ],
    [
      'expo-splash-screen',
      {
        // Backgrounds match the app's own --background tokens, so the splash
        // dissolves into the first screen instead of flashing a different
        // colour. `dark` is honoured because userInterfaceStyle is 'automatic'.
        image: './assets/splash-light.png',
        resizeMode: 'contain',
        backgroundColor: SPLASH_LIGHT_BACKGROUND,
        dark: {
          // A separate asset, not a tint. The wordmark's "TEXAS" and ".com" are
          // navy and vanish on a dark background, while the green "RENTERS"
          // reads fine — so the designer supplied two versions rather than one
          // that gets recoloured: white-and-green for navy, navy-and-green for
          // white.
          image: './assets/splash-dark.png',
          backgroundColor: BRAND_NAVY,
        },
      },
    ],
    [
      'expo-camera',
      {
        cameraPermission:
          'Allow TexasRenters Inspect to capture room-specific inspection evidence.',
        microphonePermission: 'Allow TexasRenters Inspect to record technician narration.',
      },
    ],
    [
      'expo-image-picker',
      {
        /**
         * Read-only, and the wording says why rather than what.
         *
         * `photosPermission` is the only string iOS shows; there is no separate
         * "add" prompt here because nothing writes to the library. Android's
         * READ_MEDIA_IMAGES comes from the plugin.
         */
        photosPermission:
          'Allow TexasRenters Inspect to attach photographs you have already taken to the area you are inspecting.',
      },
    ],
    [
      'expo-location',
      {
        /**
         * Two strings, because iOS asks twice and the second ask is the one
         * people refuse. The wording names the shift explicitly — a technician
         * granting "always" needs to know it means while working, not always
         * in the ordinary sense of the word, and the app only ever starts
         * tracking behind a toggle they set themselves.
         */
        locationWhenInUsePermission:
          'Allow TexasRenters Inspect to record your location while you are on shift.',
        locationAlwaysAndWhenInUsePermission:
          'Allow TexasRenters Inspect to record your location while you are on shift, including when the app is in the background.',
        locationAlwaysPermission:
          'Allow TexasRenters Inspect to record your location while you are on shift, including when the app is in the background.',
        // Android's foreground service. Without it the OS stops delivering
        // updates the moment the app leaves the screen, which is most of a
        // shift — and the persistent notification it requires is the thing
        // that keeps the technician aware it is running.
        isAndroidForegroundServiceEnabled: true,
        // No ACCESS_BACKGROUND_LOCATION ("Allow all the time") on Android
        // (2026-12-16). The foreground service records with the app minimised
        // on "while using" alone, and expo-location starts it only with the app
        // on screen whatever is granted, so the permission bought nothing --
        // but it made Google Play review the app's background location, which
        // asks for a separate declaration and video. Blocked below as well.
        isAndroidBackgroundLocationEnabled: false,
      },
    ],
  ],
  experiments: { typedRoutes: true },
  // Over-the-air updates. Without this block a bad production build can only be
  // corrected by building again and going back through App Review — days, during
  // which technicians in the field have a broken app and no way back.
  updates: { url: `https://u.expo.dev/${easProjectId}` },
  // `appVersion`, and the reason it is not `fingerprint` is worth recording,
  // because `fingerprint` is the better policy everywhere this repository is
  // not a monorepo.
  //
  // The policy decides which installed builds an update may reach. `appVersion`
  // answers with the marketing version above, which says nothing about the
  // native layer: add a native module without touching `version` and an update
  // can deliver JavaScript calling into it to a binary that does not contain it.
  // `fingerprint` avoids that by hashing the native project instead — and fails
  // here. This is an npm workspace, so dependencies hoist to the repository root
  // and the hash covers `../node_modules/**`, which does not resolve identically
  // on EAS Build. The first Android build errored on exactly that:
  //
  //   Runtime version mismatch
  //     local 24c02f17d44e620326bbb1a446505da534096c4d
  //     EAS   f53870102006c9f0d57fb5314fbc1ebc1a041b50
  //
  // the whole difference being hoisted `@expo/config-plugins` files. A mismatch
  // is fatal, not a warning, so no build could complete at all.
  //
  // What this costs: the runtime must change whenever native code, a plugin or
  // a native dependency changes in a way the JavaScript needs, or an update may
  // reach a binary that cannot run it. That is a discipline rather than a
  // guarantee — see the README.
  //
  // **Pinned at '1.4.0' from 1.4.1 (2026-12-01)** -- the answer `appVersion`
  // gave for 1.4.0, so the updates published from here reach every phone
  // installed today as well as the new build. 1.4.1 exists only because App
  // Store Connect takes no new build for an approved version (see `version`),
  // and what it adds is optional to the JavaScript (`requireOptionalNativeModule`),
  // so one bundle runs on both. The discipline above is now this string's:
  // change it, not only `version`, in the change that adds native code the
  // JavaScript cannot do without.
  runtimeVersion: '1.4.0',
  extra: {
    dataSource: process.env.EXPO_PUBLIC_ENABLE_DEMO_DATA === 'true' ? 'mock' : 'api',
    apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? null,
    eas: { projectId: easProjectId },
  },
  ios: {
    supportsTablet: true,
    bundleIdentifier: 'com.texasrenters.inspection',
    infoPlist: {
      // The app's only cryptography is the HTTPS it speaks to our own API, which
      // is exempt. Declaring that here answers Apple's export-compliance question
      // once, in the build; leaving it unset asks it again by hand on every
      // single upload, and an absent-minded "yes" commits the account to filing
      // encryption paperwork it does not owe.
      ITSAppUsesNonExemptEncryption: false,
      /**
       * Keeps location updates arriving once the app leaves the screen.
       *
       * App Review asks what this is for and rejects builds whose answer is
       * vague. The answer here is that a technician on shift is tracked for
       * dispatch and for proof of attendance, it is disclosed in their terms of
       * employment, it runs only while they have turned a shift on, and the
       * app shows that it is running the whole time.
       */
      UIBackgroundModes: ['location'],
    },
  },
  android: {
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      // The artwork's own navy, so nothing shows through where the launcher's
      // mask exposes background. Was the brand green, which framed the navy
      // foreground in a ring of a colour the icon does not otherwise use.
      backgroundColor: BRAND_NAVY,
    },
    package: 'com.texasrenters.inspection',
    /**
     * Declared rather than left to the plugin.
     *
     * `FOREGROUND_SERVICE_LOCATION` is separately required from Android 14, and
     * a build missing it crashes the moment the service starts rather than
     * failing at install — which surfaces as a technician's app dying when they
     * go on shift, with nothing in JavaScript to catch it.
     */
    permissions: [
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_LOCATION',
      /**
       * The upload service (`modules/background-upload`), which keeps videos
       * and photographs going after the app is closed. Its own manifest
       * declares it too; named here so this list says everything the app asks
       * for. Needs no prompt: Android grants it with the install.
       */
      'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    ],
    /**
     * Stripped from the merged manifest.
     *
     * `expo-sensors` declares ACTIVITY_RECOGNITION ("Physical activity") for its
     * pedometer, which this app never uses. The 360° room guide reads device
     * attitude, which needs no permission (see `use-guided-capture.ts`). Google
     * Play treats the permission as a health feature and would not send the
     * app for review until it was declared or removed (2026-12-15).
     * `DeviceMotion.requestPermissionsAsync()` still resolves without it; it
     * is asked for, never depended on.
     */
    blockedPermissions: [
      'android.permission.ACTIVITY_RECOGNITION',
      // "Allow all the time": see `isAndroidBackgroundLocationEnabled` above.
      'android.permission.ACCESS_BACKGROUND_LOCATION',
    ],
    /**
     * Firebase, which `expo-notifications` requires on Android and nothing else
     * here needs.
     *
     * Android delivers push through FCM, so the notifications module expects a
     * configured FirebaseApp at startup. Without one the app installs, shows
     * the splash screen, and closes — a native failure, before any JavaScript
     * runs, so the guarded try/catch around push registration never sees it.
     * iOS is unaffected: APNs needs no Firebase.
     *
     * Conditional rather than unconditional. Naming a file that is not there
     * fails the build outright, and this repository has never carried one, so a
     * hard reference would break every build for everyone until the file
     * appeared. Drop `google-services.json` into mobile/ and it is picked up.
     */
    ...(existsSync(resolve(__dirname, 'google-services.json'))
      ? { googleServicesFile: './google-services.json' }
      : {}),
  },
  web: { bundler: 'metro' },
};

export default config;
