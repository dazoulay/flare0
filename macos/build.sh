#!/bin/sh
# Builds the Mac app into macos/build/flare0.app: the shell, the server, the Node it runs on and
# the tools it drives. Needs Apple's command-line tools (xcode-select --install) and nothing else:
# no Xcode, no Node of your own.
#
# The result is signed only for this Mac. macos/release.sh signs it for everyone else.
set -eu

# Everything that ships inside the app, at a version and checksum chosen here. To move one on,
# change its version and its checksum together; the checksum is the SHA-256 its maker publishes.
# Wrangler is pinned separately, in macos/wrangler/package.json and its lock file.
NODE_VERSION=24.24.0
NODE_SHA256=b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960
GIT_VERSION=2.56.1
GIT_BUILD=v2.56.1-1/dugite-native-v2.56.1-43cd244-macOS-arm64.tar.gz
GIT_SHA256=50d3cc0c2370304a137f52083912607b458fd05b2e1fed323379a8d264b5582a
GH_VERSION=2.108.0
GH_SHA256=1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509
CLOUDFLARED_VERSION=2026.12.2
# Matt Pocock's skills, at the commit his release was tagged from. The checksum is of GitHub's
# archive of that commit.
SKILLS_VERSION=1.3.2
SKILLS_COMMIT=d1478fcb140db0b93c0c8df17bcfd311844749d0
SKILLS_SHA256=46de4a4946e910edcf7af3d3b91761aa4ee5549e47caac8d4e7fff75972b516c
CLOUDFLARED_SHA256=9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3

here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
cache="$here/.cache"
app="$here/build/flare0.app"
resources="$app/Contents/Resources"
tools="$resources/tools"

if [ "$(uname -m)" != arm64 ]; then
  echo "The Mac app is built on, and for, Apple silicon." >&2
  exit 1
fi

# Downloads a file once and checks it against its checksum every time it is used.
fetch() {
  name=$1 url=$2 sum=$3
  mkdir -p "$cache"
  if [ ! -f "$cache/$name" ]; then
    echo "Downloading ${name}…" >&2
    curl -fL --silent --show-error -o "$cache/$name.part" "$url"
    mv "$cache/$name.part" "$cache/$name"
  fi
  if ! echo "$sum  $cache/$name" | shasum -a 256 -c - >/dev/null 2>&1; then
    echo "$name does not match its checksum. Delete $cache/$name and try again." >&2
    exit 1
  fi
}

fetch "node-$NODE_VERSION.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-arm64.tar.xz" "$NODE_SHA256"
fetch "git-$GIT_VERSION.tar.gz" "https://github.com/desktop/dugite-native/releases/download/$GIT_BUILD" "$GIT_SHA256"
fetch "gh-$GH_VERSION.zip" "https://github.com/cli/cli/releases/download/v$GH_VERSION/gh_${GH_VERSION}_macOS_arm64.zip" "$GH_SHA256"
fetch "cloudflared-$CLOUDFLARED_VERSION.tgz" "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-darwin-arm64.tgz" "$CLOUDFLARED_SHA256"
fetch "skills-$SKILLS_VERSION.tar.gz" "https://github.com/mattpocock/skills/archive/$SKILLS_COMMIT.tar.gz" "$SKILLS_SHA256"

# The whole Node, npm included, is unpacked beside the downloads: its npm installs Wrangler below,
# so building needs no Node of your own. Only the node program itself goes into the app.
node="$cache/node-$NODE_VERSION"
if [ ! -x "$node/bin/node" ]; then
  rm -rf "$node"
  mkdir -p "$node"
  tar -xJf "$cache/node-$NODE_VERSION.tar.xz" -C "$node" --strip-components 1
fi

echo "Building the shell…"
swift build --package-path "$here" -c release --arch arm64
built="$here/.build/arm64-apple-macosx/release"

echo "Putting the app together…"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$resources/server" "$resources/node/bin" "$tools/bin" "$tools/licenses"
cp "$built/flare0" "$app/Contents/MacOS/flare0"

# A release names where updates come from (FLARE0_FEED) and the public half of the key they are
# signed with. A copy built by hand names neither, and so never updates itself.
version=${FLARE0_VERSION:-$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$root/package.json")}
feed=${FLARE0_FEED:-}
key=$([ -n "$feed" ] && cat "$here/update-key.txt" || true)
sed -e "s/VERSION/$version/g" -e "s|FEED|$feed|" -e "s|PUBLICKEY|$key|" "$here/Info.plist" > "$app/Contents/Info.plist"

# The updater, which the shell is linked against.
sparkle="$here/.build/artifacts/sparkle/Sparkle/Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework"
if [ -d "$sparkle" ]; then
  mkdir -p "$app/Contents/Frameworks"
  ditto "$sparkle" "$app/Contents/Frameworks/Sparkle.framework"
fi

# The server, exactly as the command-line version runs it.
cp -R "$root/bin" "$root/src" "$root/public" "$root/package.json" "$root/LICENSE" "$root/TERMS.md" "$resources/server/"

cp "$node/bin/node" "$resources/node/bin/node"
cp "$node/LICENSE" "$tools/licenses/node.txt"

# git, without the parts flare0 never uses: its credential manager (most of the download), large
# file support and translations. It finds its own helpers through the small launcher in tools/bin.
mkdir -p "$tools/git"
tar -xzf "$cache/git-$GIT_VERSION.tar.gz" -C "$tools/git"
core="$tools/git/libexec/git-core"
rm -rf "$tools/git/bin/scalar" "$tools/git/share/bash-completion" "$core"/*.dll "$core"/*.dylib "$core"/*.json "$core"/git-credential-manager* \
  "$core/git-lfs" "$core/scalar" "$core/createdump" "$core/uninstall.sh" "$core/NOTICE"
for folder in "$core"/*/; do
  case "$(basename "$folder")" in mergetools) ;; *) rm -rf "$folder" ;; esac
done
cat > "$tools/bin/git" <<'EOF'
#!/bin/sh
# Runs the git that ships inside flare0, telling it where its own helpers are.
tools=$(cd "$(dirname "$0")/.." && pwd)
export GIT_EXEC_PATH="$tools/git/libexec/git-core"
export GIT_TEMPLATE_DIR="$tools/git/share/git-core/templates"
exec "$tools/git/bin/git" "$@"
EOF
chmod +x "$tools/bin/git"

# The GitHub CLI and cloudflared: one program each.
rm -rf "$cache/unpack"
mkdir -p "$cache/unpack"
unzip -q "$cache/gh-$GH_VERSION.zip" -d "$cache/unpack"
cp "$cache/unpack/gh_${GH_VERSION}_macOS_arm64/bin/gh" "$tools/bin/gh"
cp "$cache/unpack/gh_${GH_VERSION}_macOS_arm64/LICENSE" "$tools/licenses/gh.txt"
tar -xzf "$cache/cloudflared-$CLOUDFLARED_VERSION.tgz" -C "$tools/bin"

# Wrangler, at exactly the versions in the lock file. Nothing it brings is allowed to run a script
# of its own while installing.
echo "Installing Wrangler…"
mkdir -p "$tools/wrangler"
cp "$here/wrangler/package.json" "$here/wrangler/package-lock.json" "$tools/wrangler/"
(cd "$tools/wrangler" && PATH="$node/bin:$PATH" "$node/bin/node" "$node/lib/node_modules/npm/bin/npm-cli.js" ci --ignore-scripts --omit=dev --no-audit --no-fund --loglevel=error)
# Built for Intel Macs, which the app does not run on.
rm -rf "$tools/wrangler/node_modules/@cloudflare/workerd-darwin-64" "$tools/wrangler/node_modules/@esbuild/darwin-x64" "$tools/wrangler/node_modules/@img"/*-x64

# The engineering skills Claude works by, as a Claude Code plugin. Only the ones that work without
# running commands go in, since nothing in flare0 runs commands: the rest (test-first development,
# code review, pull requests, triage and the like) would only send Claude after tools it lacks.
skills="$resources/skills"
rm -rf "$cache/unpack-skills"
mkdir -p "$cache/unpack-skills" "$skills/.claude-plugin" "$skills/skills/engineering" "$skills/skills/productivity"
tar -xzf "$cache/skills-$SKILLS_VERSION.tar.gz" -C "$cache/unpack-skills" --strip-components 1
for skill in engineering/codebase-design engineering/diagnosing-bugs engineering/domain-modeling engineering/grill-with-docs \
  engineering/improve-codebase-architecture engineering/research engineering/setup-matt-pocock-skills productivity/grilling; do
  cp -R "$cache/unpack-skills/skills/$skill" "$skills/skills/$skill"
done
cp "$cache/unpack-skills/LICENSE" "$skills/LICENSE"
cp "$cache/unpack-skills/LICENSE" "$tools/licenses/skills.txt"
cat > "$skills/.claude-plugin/plugin.json" <<EOF
{
  "name": "mattpocock-skills",
  "version": "$SKILLS_VERSION",
  "description": "Matt Pocock's agent skills, the ones flare0 uses.",
  "author": { "name": "Matt Pocock", "url": "https://www.aihero.dev" },
  "repository": "https://github.com/mattpocock/skills",
  "license": "MIT",
  "skills": [
    "./skills/engineering/codebase-design",
    "./skills/engineering/diagnosing-bugs",
    "./skills/engineering/domain-modeling",
    "./skills/engineering/grill-with-docs",
    "./skills/engineering/improve-codebase-architecture",
    "./skills/engineering/research",
    "./skills/engineering/setup-matt-pocock-skills",
    "./skills/productivity/grilling"
  ]
}
EOF

cp "$here/NOTICES.md" "$tools/licenses/NOTICES.md"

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
