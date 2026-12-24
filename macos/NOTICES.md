# What ships inside flare0

The flare0 Mac app contains these programs, each unchanged from its maker's release and each under its own license. flare0 itself is MIT licensed.

| Program | License | Where it comes from |
| --- | --- | --- |
| Node.js | MIT, with other licenses for the parts it includes (see `node.txt`) | https://nodejs.org |
| git | GNU General Public License, version 2 | Source: https://github.com/git/git. Built by https://github.com/desktop/dugite-native, whose releases say exactly which source they were built from |
| GitHub CLI | MIT (see `gh.txt`) | https://github.com/cli/cli |
| cloudflared | Apache License 2.0 | https://github.com/cloudflare/cloudflared |
| Wrangler and the packages it depends on | MIT or Apache License 2.0 for Wrangler; each package carries its own license in its folder under `wrangler/node_modules` | https://github.com/cloudflare/workers-sdk |
| Sparkle | MIT, with other licenses for the parts it includes | https://github.com/sparkle-project/Sparkle |
| Matt Pocock's skills, the ones that work without running commands | MIT (see `skills.txt`), © Matt Pocock | https://github.com/mattpocock/skills |

git is a separate program that flare0 starts; it is not linked into flare0. Its complete source code, for the version shipped, is at the address above, and the text of its license is at https://www.gnu.org/licenses/old-licenses/gpl-2.0.html. The exact versions of everything in this list are at the top of `macos/build.sh` and in `macos/wrangler/package-lock.json` in flare0's own source, at https://github.com/dazoulay/flare0.

Claude Code is not part of flare0. The app downloads it from Anthropic during setup, with Anthropic's own installer, and it stays Anthropic's.
