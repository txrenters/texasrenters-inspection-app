# Over-the-air updates

Most changes reach technicians without a new build. Some cannot, and the
difference is not a judgement call — it is decided by whether the change alters
anything native.

```bash
npm run update --workspace @texasrenters/mobile -- --message "what changed"
```

That publishes the current JavaScript bundle to the `production` channel. Apps
pick it up on next launch.

**The server address is built into the bundle.** `EXPO_PUBLIC_*` values are
inlined when the bundle is made, and `eas update` does not read the build
profile's `env` in `eas.json`. Both update scripts pass
`--environment production`, which takes `EXPO_PUBLIC_API_BASE_URL` from the
project's production environment on Expo; set `EXPO_PUBLIC_APP_ENV=production`
in the shell as well, or Diagnostics names the bundle "development". An update
published on 2026-12-21 from a machine with no `mobile/.env` and without that
flag carried no address at all: the test app opened and said "The TexasRenters
API URL is not configured for this app build". Before telling anybody to open
the app, check the bundle that was just exported:

```bash
grep -c "inspection-api.texasrenters.com" mobile/dist/_expo/static/js/android/*.hbc
```

It must print 1 or more.

## Try it on one phone first: the `ota-test` channel

An update to `production` reaches every technician at their next launch. The
`ota-test` channel reaches only the phones that carry the test build, so a
change is seen on one phone before it is seen on all of them. It is the same
arrangement the TEXRA agent app uses.

The test build is the production app in every respect but its channel: the
`otatest` profile in `eas.json` extends `production-apk`, so it has the same
package, the same runtime and the same server. **There is no test server.** It
signs in to the live API with a real account, and an inspection recorded on it
is a real inspection. Android only: an iPhone has no test channel, and gets the
change with everyone else.

One time, for each tester's phone:

```bash
npm run build:ota-test --workspace @texasrenters/mobile
```

Install the APK it links to over the app already on the phone. The package is
the same, so it replaces the store app and keeps its sign-in.

Then, for every change to the phone app:

1. Publish the branch to the test channel:
   `npm run update:ota-test --workspace @texasrenters/mobile -- --message "what changed"`
2. The tester opens the app twice (the first launch downloads, the second runs
   it) and tries the change.
3. On their word, merge, then publish to `production` with the command at the
   top of this page.

Three limits to keep in mind:

- A change the phone needs from the server is not held back by this. The server
  goes live with its release, so it has to be released first and has to keep
  working for the app the technicians still run.
- The test build stays on its runtime like any other. When `runtimeVersion`
  changes, build `otatest` again.
- A phone with the test build takes no `production` updates. It sees what was
  last published to `ota-test`, so publish there whenever `production` moves.

`npm run update:check:ota-test --workspace @texasrenters/mobile` lists what the
test channel holds.

## What an update can and cannot carry

An update ships the JavaScript bundle and assets. It cannot ship native code,
because the native binary is already installed on the device.

| Change | Reaches the field by |
| --- | --- |
| Screens, hooks, logic, styling, copy | Update |
| Images, fonts, other bundled assets | Update |
| A new dependency that is pure JavaScript | Update |
| **A new native module** (`expo-blur`, `expo-camera`, anything with an Android/iOS side) | **Build** |
| **Anything in `app.config.ts` plugins, permissions, icons, splash** | **Build** |
| **A change to `version`** | **Build** — and see the warning below |
| Expo SDK upgrade | Build |

`expo-blur` is the worked example. It was added after the 1.0.0 APK was built,
so that APK cannot run the current bundle no matter how the update is published:
the JavaScript would import a native module the binary does not contain.

## The runtime version is the whole mechanism

> **From 1.4.1 (2026-12-01) the runtime is pinned**: `runtimeVersion: '1.4.0'`
> in `app.config.ts`, while `version` says 1.4.1. App Store Connect takes no new
> build for an approved version, so the build with `modules/background-upload`
> had to be 1.4.1; that module is optional to the JavaScript, so 1.4.0 phones
> run the same updates. Below, read "the runtime version" for `version` from
> 1.4.1 on: it is the string to change when native code the JavaScript needs
> is added.

`app.config.ts` sets `runtimeVersion: { policy: 'appVersion' }`, so the runtime
version *is* `version` — currently `1.0.0`. An update only reaches installs
whose runtime version matches exactly.

**Bumping `version` orphans every existing install.** Change it to `1.0.1` and
the update goes to a runtime called `1.0.1` that nobody is running; every phone
in the field stays on the last `1.0.0` bundle and silently stops receiving
fixes. That is correct behaviour — a build with different native code must not
be handed a bundle built for another one — but it is easy to do by accident.

So: bump `version` only when you are shipping a new build to go with it, and
ship that build to every device before relying on updates again.

## Checking what is out there

```bash
npm run update:check --workspace @texasrenters/mobile
```

Lists the recent updates on the `production` branch — what was published, when,
and against which runtime version. If a fix is not reaching the field, compare
the runtime version there against the one in the installed build; a mismatch is
almost always the answer.

## Rolling one back

Republish the previous commit rather than deleting anything:

```bash
git checkout <good-commit> -- ../mobile
npm run update --workspace @texasrenters/mobile -- --message "revert to <good-commit>"
```

An update is additive; devices take the newest one for their runtime. There is
no undo, only a newer publish.
