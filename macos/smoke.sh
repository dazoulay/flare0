#!/bin/sh
# Opens the app built by build.sh and checks, from outside, that it came up: its window shows
# flare0's interface, its server answers, and each tool that ships inside it runs from a bare
# environment, as on a Mac where nothing else is installed. Stops the app afterwards.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
app="$here/build/flare0.app"
resources="$app/Contents/Resources"
log=$(mktemp)

bare() { env -i HOME="$HOME" PATH="$resources/tools/bin:$resources/node/bin:/usr/bin:/bin" "$@"; }
echo "Tools inside the app:"
bare node --version
bare git --version
bare gh --version | head -1
bare cloudflared --version
echo "wrangler $(bare node "$resources/tools/wrangler/node_modules/wrangler/bin/wrangler.js" --version | tail -1)"

FLARE0_INSPECT=1 "$app/Contents/MacOS/flare0" > "$log" 2>&1 &
shell=$!
trap 'kill $shell 2>/dev/null || true; rm -f "$log"' EXIT

tries=0
until grep -Eq "The page reads:.*(Welcome to flare0|Step [0-9] of [0-9]|New project)" "$log"; do
  tries=$((tries + 1))
  if [ "$tries" -gt 60 ] || ! kill -0 "$shell" 2>/dev/null; then
    echo "The app did not show its interface:" >&2
    cat "$log" >&2
    exit 1
  fi
  sleep 1
done
cat "$log"
address=$(sed -n 's/^Showing \(http[^ ]*\).*/\1/p' "$log" | head -1)
curl -fsS "${address}api/session"
echo
echo "The app came up."
