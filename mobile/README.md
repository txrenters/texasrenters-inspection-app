# TexasRenters Inspection — technician app

This package is the redesigned Expo technician application. It keeps the visual
work from the supplied prototype while using the same production architecture as
`mobile`:

- technician authentication against the TexasRenters API, with mandatory
  first-login password change
- authenticated TexasRenters REST API calls only
- locally durable room recordings and snapshots
- resumable background upload queue
- Socket.IO assignment updates and Expo notifications
- AI transcript summaries and findings returned by the backend for human review

The app never connects directly to PostgreSQL and never contains privileged
provider credentials.

## Configure

Copy `.env.example` to `.env.local` and provide:

```dotenv
EXPO_PUBLIC_API_BASE_URL=http://localhost:3000
```

A device reaches the backend through the Cloudflare Tunnel, never the LAN.
`npm start` sets `EXPO_PUBLIC_API_BASE_URL` from `CLOUDFLARE_TUNNEL_HOSTNAME` in
`backend/.env.local`, so the value in this file only matters for a simulator
running on the same machine as the backend.

### Release builds

`.env.local` is a **development** file. EAS builds never read it — the repository
is archived from git, and it is gitignored.

`EXPO_PUBLIC_*` values are inlined into the bundle at build time, so anything not
present during the build is absent from the app permanently. `eas.json` sets the
flags that define the shape of each build (`EXPO_PUBLIC_APP_ENV` and the demo and
test toggles, pinned off for preview and production). The one value that differs
per deployment must exist as an **EAS environment variable** in the matching
environment (`eas env:create`, or Project settings → Environment variables):

| Variable | development | preview | production |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_API_BASE_URL` | — | tunnel hostname | public HTTPS API |

The EAS project id is **not** an environment variable. It is hardcoded in
`app.config.ts`, because `expo` reads `.env.local` and `eas-cli` does not — so
every `eas` command needed it exported by hand, and a build server missing it
would have produced an app with no `updates.url` and no way to ever receive an
over-the-air fix. `EXPO_PUBLIC_EAS_PROJECT_ID` still overrides the constant if
set, for a fork pointing at a different project.

Confirm the config resolves before building: `npx expo config --json` should
report both `extra.eas.projectId` and `updates.url`.

From `mobile`, build the production iOS binary and submit it to TestFlight with:

```bash
npx testflight
```

The repository supplies this command because Expo's published
`testflight@1.0.4` wrapper attempts to spawn `npx` directly, which fails against
the `npx.cmd` shim on Windows. The local launcher runs the equivalent supported
EAS command with the `production` build and submit profiles.

### Over-the-air updates

`expo-updates` is installed and both shipping profiles carry a channel —
`preview` and `production`, matching their profile names. Publish with
`eas update --channel production`.

`runtimeVersion` used the **`appVersion`** policy up to 1.4.0, so the runtime
version was the `version` field in `app.config.ts`. **From 1.4.1 (2026-12-01)
it is pinned: `runtimeVersion: '1.4.0'`.** App Store Connect takes no new build
for an approved version, so the build with `modules/background-upload` had to
be 1.4.1, and its module is optional to the JavaScript, so the 1.4.0 phones
already installed take the same updates. An update published for runtime
`1.4.0` reaches installs whose runtime is `1.4.0` and no others.

**This makes `runtimeVersion` load-bearing, not cosmetic.** Change it whenever
native code, a config plugin or a native dependency changes in a way the
JavaScript cannot do without (a module loaded with `requireOptionalNativeModule`
is the exception). Ship a native change
without bumping, and an over-the-air update can deliver JavaScript that calls
into a module the installed binary does not contain — which crashes on launch,
for every device that takes the update, with no way to recall it.

`fingerprint` is the policy that makes that impossible rather than merely
discouraged, and it does not work here. It hashes the native project including
`node_modules`, and this is an npm workspace, so dependencies hoist to the
repository root and the hash covers `../node_modules/**` — which does not
resolve identically on EAS Build. The first Android build failed on it:

```
Runtime version mismatch
  local 24c02f17d44e620326bbb1a446505da534096c4d
  EAS   f53870102006c9f0d57fb5314fbc1ebc1a041b50
```

The entire difference was hoisted `@expo/config-plugins` files. A mismatch is
fatal rather than a warning, so no build completed at all. Revisit the policy if
the workspace layout changes.

Either way, only JavaScript and assets ship over the air. Native changes need a
new store build.

**The app holds no provider credential of any kind.** It authenticates against
the TexasRenters API and receives a token; nothing else. Database passwords, the
JWT signing secret, R2 keys and the Cloudflare Stream API token and signing key
are backend-only and must never appear in an `EXPO_PUBLIC_*` variable — that
prefix ships whatever it is given to every device, permanently, in a build that
cannot be recalled.

If the API address is missing or unreachable from a phone, the app now says so on
the Diagnostics screen instead of failing as unexplained network errors — see
`validateApiBaseUrl` in `src/config/environment.ts`. That check cannot run until
the build exists, so it reports the fault rather than preventing it.

## Run from the repository root

```bash
npm install
npm run dev:mobile
```

V2 is the default root mobile target and uses Metro port `8082`. The legacy
client is available only through explicit `:v1` commands.

Other root commands:

```bash
npm run dev:mobile:clear
npm run lint:mobile
npm run typecheck:mobile
npm test:mobile
npm run build:mobile
```

There is one way to start Metro, and it always goes through the tunnel. `npm
start` reads two published hostnames from `backend/.env.local` and hands them to
Expo: `CLOUDFLARE_TUNNEL_HOSTNAME` becomes the API origin, and
`CLOUDFLARE_METRO_HOSTNAME` becomes `EXPO_PACKAGER_PROXY_URL`, so the manifest,
bundle and Fast Refresh are served over the tunnel too.

They must be different hostnames. The API host answers 404 for every path Metro
needs, so pointing both at it leaves Expo Go unable to download the app with
nothing explaining why — the script refuses to start rather than let that happen.

For a cold start, use `npm run remote-beta -- --clear` from the repository root.
When the current Docker gateway is already running, enter `mobile` and
use `npm start:clear`.

## Data and evidence flow

1. A technician signs in with the web-provisioned account.
2. Assigned inspections arrive through the REST API and realtime invalidation.
3. A room video is saved to the device and bound to exactly one inspection and
   one approved room.
4. Saving the review queues the evidence and immediately advances the technician
   to the next room.
5. The queue retries after connectivity returns.
6. The backend transcribes and analyzes uploaded evidence.
7. AI findings remain pending until an authorized human reviews them.

The former prototype database and fake fixtures are intentionally not included.
