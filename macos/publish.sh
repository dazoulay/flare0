#!/bin/sh
# Makes a release on this Mac and publishes it: tests, builds, signs, has Apple notarize it, checks
# what came out, and puts the download and the update list on GitHub as that version's release.
# The version's tag has to be pushed already, at the commit that is checked out.
#
#   macos/publish.sh 1.0.0           release 1.0.0
#   macos/publish.sh 1.0.0 --check   only see whether this Mac has what a release needs
#
# What signs it is read from a folder kept outside the repository, $FLARE0_SIGNING or
# ~/.flare0-signing, holding:
#   developer-id-application.p12   The Developer ID Application certificate with its private key
#   p12-password.txt               The password given when exporting it
#   AuthKey_<KEYID>.p8             An App Store Connect API key, for notarization
#   notary-issuer.txt              The issuer ID shown above the keys in App Store Connect
#   update.key                     The private half of the update key
# The certificate goes into a keychain made for this run and deleted after it, so the login
# keychain never holds it.
set -eu

version=${1:?Give the version to release, such as 1.0.0}
check=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
keys=${FLARE0_SIGNING:-$HOME/.flare0-signing}
tag="v$version"
out="$here/build/release"
started=$(date +%s)
stop() { echo "$1" >&2; exit 1; }

for file in developer-id-application.p12 p12-password.txt notary-issuer.txt update.key; do
  [ -f "$keys/$file" ] || stop "$keys/$file is missing. The top of this file says what the folder holds."
done
notary=$(ls "$keys"/AuthKey_*.p8 2>/dev/null | head -1)
[ -n "$notary" ] || stop "$keys has no AuthKey_….p8 to notarize with."
notary_id=$(basename "$notary" .p8)
notary_id=${notary_id#AuthKey_}

# The keychains searched before this run, to put back exactly as they were.
before=$(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"$//')
work=$(mktemp -d)
keychain="$work/flare0.keychain-db"
# Sets where signing identities are looked for: whatever is given, then the keychains from before.
search() {
  old=$IFS
  IFS='
'
  # One path to a line, so they are split on lines alone.
  # shellcheck disable=SC2086
  security list-keychains -d user -s "$@" $before
  IFS=$old
}
restore() {
  search
  security delete-keychain "$keychain" 2>/dev/null || true
  rm -rf "$work"
}
trap restore EXIT
password=$(uuidgen)
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$keys/developer-id-application.p12" -P "$(cat "$keys/p12-password.txt")" -t cert -f pkcs12 -k "$keychain" -T /usr/bin/codesign > /dev/null
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" > /dev/null
# Looked for in the new keychain first from here on, which is also where the certificate's own
# chain is found when it is checked.
search "$keychain"
identity=$(security find-identity -v -p codesigning "$keychain" | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -1)
[ -n "$identity" ] || stop "The certificate in $keys is not a Developer ID Application certificate that can sign."

if [ "$check" = "--check" ]; then
  echo "This Mac can make a release, signed as $identity."
  exit 0
fi

cd "$root"
grep -q "\"version\": \"$version\"" package.json || stop "package.json does not say version $version."
[ "$(git rev-parse -q --verify "$tag^{commit}" || true)" = "$(git rev-parse HEAD)" ] || stop "Tag $tag is not at the commit that is checked out. Tag it first: git tag $tag"
git diff --quiet "$tag" -- bin src public package.json LICENSE TERMS.md macos || stop "What goes into the app has changes that are not in $tag. Commit or set them aside first."
git ls-remote --exit-code origin "refs/tags/$tag" > /dev/null || stop "Tag $tag is not on GitHub yet. Push it first: git push origin $tag"
gh=$(command -v gh || true)
[ -n "$gh" ] || gh="$here/build/flare0.app/Contents/Resources/tools/bin/gh"
[ -x "$gh" ] || gh="/Applications/flare0.app/Contents/Resources/tools/bin/gh"
[ -x "$gh" ] || stop "The GitHub CLI (gh) was not found."
if "$gh" release view "$tag" > /dev/null 2>&1; then stop "$tag is already released."; fi

npm test

FLARE0_SIGN_IDENTITY="$identity" NOTARY_KEY="$notary" NOTARY_KEY_ID="$notary_id" NOTARY_ISSUER="$(cat "$keys/notary-issuer.txt")" SPARKLE_KEY_FILE="$keys/update.key" "$here/release.sh" "$version"

# What people will download has to open without a warning, online or off.
dmg="$out/flare0-$version.dmg"
spctl -a -t open --context context:primary-signature "$dmg" || stop "This Mac would not open $dmg. Nothing was published."
xcrun stapler validate "$dmg" > /dev/null || stop "Apple's approval is not attached to $dmg. Nothing was published."
grep -q "<sparkle:shortVersionString>$version<" "$out/appcast.xml" || stop "The update list does not name $version. Nothing was published."

"$gh" release create "$tag" "$dmg" "$out/appcast.xml" --verify-tag --title "flare0 $version" --generate-notes
echo "Released $version in $(( $(date +%s) - started )) seconds."
