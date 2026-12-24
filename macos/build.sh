#!/bin/sh
# Builds the Mac app into macos/build/flare0.app: the shell, the server, and the Node it runs on.
# Needs Apple's command-line tools (xcode-select --install); Xcode itself is not needed.
# The result is signed only for this Mac. Signing for release is a separate step.
set -eu

# The Node that ships inside the app. To move to a newer one, change both lines: the checksum is
# the darwin-arm64.tar.xz line of https://nodejs.org/dist/v<version>/SHASUMS256.txt
NODE_VERSION=24.24.0
NODE_SHA256=b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960

here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
cache="$here/.cache"
app="$here/build/flare0.app"
resources="$app/Contents/Resources"

if [ "$(uname -m)" != arm64 ]; then
  echo "The Mac app is built on, and for, Apple silicon." >&2
  exit 1
fi

# Node, downloaded once and checked against the checksum above every time.
archive="$cache/node-v$NODE_VERSION-darwin-arm64.tar.xz"
mkdir -p "$cache"
if [ ! -f "$archive" ]; then
  echo "Downloading Node ${NODE_VERSION}…"
  curl -fL --progress-bar -o "$archive.part" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-arm64.tar.xz"
  mv "$archive.part" "$archive"
fi
if ! echo "$NODE_SHA256  $archive" | shasum -a 256 -c - >/dev/null; then
  echo "The downloaded Node does not match its checksum. Delete $archive and try again." >&2
  exit 1
fi

echo "Building the shell…"
swift build --package-path "$here" -c release --arch arm64

echo "Putting the app together…"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$resources/server" "$resources/node"
cp "$here/.build/arm64-apple-macosx/release/flare0" "$app/Contents/MacOS/flare0"

version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$root/package.json")
sed "s/VERSION/$version/g" "$here/Info.plist" > "$app/Contents/Info.plist"

# The server, exactly as the command-line version runs it.
cp -R "$root/bin" "$root/src" "$root/public" "$root/package.json" "$root/LICENSE" "$resources/server/"

# Node and the npm beside it (the server reaches Wrangler through npx), without headers and manuals.
tar -xJf "$archive" -C "$resources/node" --strip-components 1 --exclude include --exclude share --exclude 'CHANGELOG.md' --exclude 'README.md'

# The icon, drawn from the same picture the interface uses, with the margin macOS icons carry.
iconset="$cache/flare0.iconset"
rm -rf "$iconset"
mkdir -p "$iconset"
sed 's/viewBox="0 0 64 64"/viewBox="-6.5 -6.5 77 77"/' "$root/public/icon.svg" > "$cache/icon.svg"
for size in 16 32 128 256 512; do
  sips -s format png -z "$size" "$size" "$cache/icon.svg" --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -s format png -z "$((size * 2))" "$((size * 2))" "$cache/icon.svg" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns -o "$resources/flare0.icns" "$iconset"

# Apple silicon runs nothing unsigned. This signature says only "built here".
codesign --force --sign - "$app" 2>/dev/null

echo "Built $app ($(du -sh "$app" | cut -f1))"
