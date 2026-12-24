#!/bin/sh
# Makes a release of the Mac app: builds it, signs every program inside it, has Apple notarize it,
# and writes the download (a .dmg) and the list updates are found through (appcast.xml) into
# macos/build/release. Run by .github/workflows/release.yml when a version tag is pushed.
#
#   macos/release.sh 1.0.0
#
# What it needs, from the environment:
#   FLARE0_SIGN_IDENTITY   The certificate to sign with: "Developer ID Application: Name (TEAMID)".
#                          "-" signs for this Mac only and skips Apple, to try the steps by hand.
#   NOTARY_KEY, NOTARY_KEY_ID, NOTARY_ISSUER
#                          An App Store Connect API key (the .p8 file's path, its ID, and the
#                          issuer ID), for notarization. Not used when the identity is "-".
#   SPARKLE_KEY_FILE       A file holding the private half of the update key. Without it, the key
#                          is taken from this Mac's Keychain, where "generate_keys --account
#                          flare0" put it.
#   FLARE0_FEED            Where the app looks for updates. Default https://flare0.app/appcast.xml
#   FLARE0_DOWNLOADS       The address the .dmg will be downloaded from, without the file name.
#                          Default: this version's release on GitHub.
set -eu

version=${1:?Give the version to release, such as 1.0.0}
identity=${FLARE0_SIGN_IDENTITY:?Set FLARE0_SIGN_IDENTITY (see the top of this file)}
here=$(cd "$(dirname "$0")" && pwd)
app="$here/build/flare0.app"
out="$here/build/release"
sparkle="$here/.build/artifacts/sparkle/Sparkle/bin"
export FLARE0_VERSION="$version"
export FLARE0_FEED="${FLARE0_FEED:-https://flare0.app/appcast.xml}"
downloads=${FLARE0_DOWNLOADS:-https://github.com/dazoulay/flare0/releases/download/v$version/}

"$here/build.sh"

# Apple's timestamp is part of a real signature and has no place in one made only for this Mac.
if [ "$identity" = "-" ]; then stamp=--timestamp=none; else stamp=--timestamp; fi
sign() { codesign --force --options runtime $stamp --sign "$identity" "$@"; }

echo "Signing…"
# Every program and library inside, innermost first: a signature covers what is inside it, so the
# app itself is signed last. Node and workerd get the few allowances they need; nothing else does.
find "$app/Contents/Resources" -type f \( -perm -u+x -o -name '*.dylib' -o -name '*.node' \) | while read -r file; do
  case "$(file -b "$file")" in
    *Mach-O*) ;;
    *) continue ;;
  esac
  case "$file" in
    */node/bin/node | */workerd) sign --entitlements "$here/flare0.entitlements" "$file" ;;
    *) sign "$file" ;;
  esac
done
# The updater has parts of its own, each signed in the order Sparkle asks for.
framework="$app/Contents/Frameworks/Sparkle.framework"
sign "$framework/Versions/B/XPCServices/Installer.xpc"
sign --preserve-metadata=entitlements "$framework/Versions/B/XPCServices/Downloader.xpc"
sign "$framework/Versions/B/Autoupdate"
sign "$framework/Versions/B/Updater.app"
sign "$framework"
if [ "$identity" = "-" ]; then
  # A signature made only for this Mac names no team, so the system cannot tell that the updater
  # and the app come from the same people, and refuses to load one into the other. For such a
  # trial the app is allowed to load it anyway. A real signature needs no such allowance.
  trial=$(mktemp)
  printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' '<plist version="1.0"><dict>' '<key>com.apple.security.cs.disable-library-validation</key><true/>' '</dict></plist>' > "$trial"
  sign --entitlements "$trial" "$app"
  rm -f "$trial"
else
  sign "$app"
fi
codesign --verify --deep --strict "$app"

notarize() {
  [ "$identity" = "-" ] && return 0
  xcrun notarytool submit "$1" --key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait
}

rm -rf "$out"
mkdir -p "$out"

# Apple checks the app first, so its approval can be attached to the app itself and it opens
# without asking Apple again, even offline. Then the same for the .dmg it travels in.
if [ "$identity" != "-" ]; then
  echo "Notarizing the app…"
  ditto -c -k --keepParent "$app" "$out/flare0.zip"
  notarize "$out/flare0.zip"
  xcrun stapler staple "$app"
  rm "$out/flare0.zip"
fi

echo "Making the download…"
stage="$here/build/dmg"
rm -rf "$stage"
mkdir -p "$stage"
ditto "$app" "$stage/flare0.app"
ln -s /Applications "$stage/Applications"
dmg="$out/flare0-$version.dmg"
hdiutil create -quiet -volname flare0 -srcfolder "$stage" -fs APFS -format UDZO "$dmg"
rm -rf "$stage"
if [ "$identity" != "-" ]; then
  codesign --force --timestamp --sign "$identity" "$dmg"
  echo "Notarizing the download…"
  notarize "$dmg"
  xcrun stapler staple "$dmg"
fi

# The list the app reads to find this version, with the download signed by the update key.
echo "Writing the update list…"
if [ -n "${SPARKLE_KEY_FILE:-}" ]; then
  "$sparkle/generate_appcast" --ed-key-file "$SPARKLE_KEY_FILE" --download-url-prefix "$downloads" -o "$out/appcast.xml" "$out"
else
  "$sparkle/generate_appcast" --account flare0 --download-url-prefix "$downloads" -o "$out/appcast.xml" "$out"
fi

echo "Release $version is in $out:"
ls -lh "$out" | tail -n +2
