# The Mac app

flare0 as a Mac app: the same server as the command-line version, with a Node of its own and every tool it drives inside the app, shown in its own window.

It needs an Apple silicon Mac with macOS 14 or later. Building it needs Apple's command-line tools (`xcode-select --install`); Xcode is not needed.

## Build and try it

```sh
macos/build.sh        # makes macos/build/flare0.app, signed for this Mac only
macos/smoke.sh        # opens it and checks its window and its tools came up
open macos/build/flare0.app
```

The first build downloads Node, git, the GitHub CLI, cloudflared, Wrangler and Matt Pocock's skills at the versions pinned at the top of `build.sh`, checks each against its publisher's checksum, and keeps them in `macos/.cache`. What ships inside the app, and under which license, is in [NOTICES.md](NOTICES.md).

The app keeps its data in `~/Library/Application Support/flare0`, apart from the command-line version's `~/.flare0`. Projects go in the folder chosen at the end of the welcome. Pasted keys and the phone access password go in the macOS Keychain, under the service `app.flare0`. The server's output is in `~/Library/Logs/flare0/server.log`.

To work on what the app adds to the interface (the welcome, phone access) without building anything, run the server as the app would, with every outside service faked:

```sh
FLARE0_SHELL=1 npm run demo
```

## How it is put together

| Part | What it is |
| --- | --- |
| `Sources/flare0` | The shell, in Swift: the window, the menu bar icon, starting and stopping the server, the Keychain, opening at login, updates |
| `build.sh` | Fetches the tools, builds the shell, and assembles `flare0.app` |
| `smoke.sh` | Opens the built app and checks it from outside |
| `release.sh` | Signs, notarizes, and makes the download and the update list |
| `publish.sh` | Makes a release on this Mac from start to finish, and publishes it |
| `flare0.entitlements` | What Node and workerd are allowed under the hardened runtime |
| `update-key.txt` | The public half of the key updates are signed with |
| `wrangler/` | The pinned Wrangler that ships in the app |

The shell starts the server with `FLARE0_SHELL=1`, which turns on the welcome and phone access and turns off what does not belong in an app (opening at login through launchd, the terminal). It also sets `FLARE0_WRANGLER` to the Wrangler inside the app and `FLARE0_KEYCHAIN` to the app's own program, which the server runs as `flare0 keychain get|set|delete <name>` to reach the Keychain. `FLARE0_APP` is the same program, run as `flare0 login-item status|on|off` for the switch that opens flare0 when the Mac starts, and `FLARE0_SKILLS` is the folder of skills inside the app, which goes with every turn Claude takes. The server stops by itself when the shell goes away.

## Releasing

A release is made on a Mac, from a version tag that has been pushed:

```sh
git tag v1.0.0 && git push origin v1.0.0
macos/publish.sh 1.0.0
```

It runs the tests, then `release.sh`, checks that the download opens without a warning, and publishes `flare0-1.0.0.dmg` and `appcast.xml` as a GitHub release. That takes about five minutes. [flare0.app](https://flare0.app) (the Worker in [`site/`](../site)) sends `/download` to the newest release's `.dmg` and serves its `appcast.xml`, which is where installed copies look for updates.

What signs the release is read from a folder outside the repository, `~/.flare0-signing` unless `FLARE0_SIGNING` names another. The top of `publish.sh` lists what it holds. `macos/publish.sh 1.0.0 --check` says whether this Mac has what a release needs, and makes nothing. The certificate is put in a keychain made for the run and deleted after it.

The same release can be made on GitHub's machines instead (`.github/workflows/release.yml`), started by hand on the tag. It also opens the app it built and checks it came up, which `publish.sh` leaves out, since on a Mac where flare0 is in use that would open a second copy:

```sh
gh workflow run release.yml --ref v1.0.0
```

The workflow needs these repository secrets:

| Secret | What it holds |
| --- | --- |
| `MAC_CERTIFICATE_P12` | The Developer ID Application certificate with its private key, exported from Keychain Access as a `.p12` and base64-encoded (`base64 -i certificate.p12`) |
| `MAC_CERTIFICATE_PASSWORD` | The password given when exporting it |
| `MAC_SIGN_IDENTITY` | Its name, as `security find-identity -v -p codesigning` prints it: `Developer ID Application: Name (TEAMID)` |
| `NOTARY_KEY_P8` | The contents of an App Store Connect API key file (`AuthKey_….p8`), for notarization |
| `NOTARY_KEY_ID` | That key's ID |
| `NOTARY_ISSUER` | The issuer ID shown above the keys in App Store Connect |
| `UPDATE_KEY` | The private half of the update key: what `generate_keys --account flare0 -x key.txt` writes (the tool is in `macos/.build/artifacts/sparkle/Sparkle/bin` after a build) |

The update key is the one thing that cannot be replaced: an installed copy only accepts updates signed with the key whose public half is in `update-key.txt`. Keep a copy of the private half somewhere safe.

To go through the same steps by hand without Apple, sign for this Mac only:

```sh
FLARE0_SIGN_IDENTITY=- macos/release.sh 1.0.0
```
