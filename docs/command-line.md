# flare0 from the command line

The Mac app is the easiest way to use flare0. Underneath it is a small server with no dependencies, which you can also run yourself on any computer with Node.js. This page covers that way of running it. To start it, see [Run it from the command line](../README.md#run-it-from-the-command-line) in the README.

## Connect your accounts

Open **Settings** in flare0. Each connection is optional and can be added at any time; projects that were waiting are saved, and deployed if they are live, as soon as the account they need is connected.

| Account | Easiest way | Alternative |
| --- | --- | --- |
| **Claude** | Your Claude subscription, through the `claude` command already signed in | An Anthropic API key |
| **GitHub** | The [GitHub CLI](https://cli.github.com), signed in with `gh auth login` | A personal access token that can create private repositories and push to them |
| **Cloudflare** | Wrangler, signed in with `npx wrangler login` | An API token from the "Edit Cloudflare Workers" template, plus **D1: Edit** and **Account Analytics: Read** (for custom domains, add a Zone policy for those domains with **Workers Routes: Edit**) |

With the "easiest way" options nothing secret is stored: flare0 asks the tool for its sign-in each time it is needed.

## Use it from your phone

By default flare0 only listens on the computer it runs on. There are two ways to reach it from another device.

**Anywhere, through a tunnel.** Needs [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and a password:

```sh
FLARE0_PASSWORD='something long' FLARE0_TUNNEL=1 npm start
```

flare0 prints a `https://….trycloudflare.com` address with a real certificate. Each local preview gets a public address of its own the same way, so the app you are building opens on the same phone. The addresses change every time you start, and preview addresses have no password, only an unguessable name.

**On your own network.**

```sh
HOST=0.0.0.0 FLARE0_PASSWORD='something long' npm start
```

Then open `http://<this computer's address>:8788` on the phone. Local previews listen on the same network and have no password.


## Move projects to another flare0

Two commands do what **Export projects…** and **Import projects…** do under **Projects** in the Mac app's Settings. Both work while flare0 is not running.

```sh
npm start -- export --out ~/Desktop/mine.flare0projects
npm start -- import ~/Desktop/mine.flare0projects --list
npm start -- import ~/Desktop/mine.flare0projects --owner their-name
```

- `export` writes one file with each project's record, conversations, Claude Code's own history of them, Claude's memory notes and the files attached in chats. It leaves out every setting: no token, password, push key or sign-in secret is in the file. `--only a,b` takes just those projects, by the name of their folder. `--from <folder>` reads another data folder instead, such as the `~/.appflare` of an older install; that folder is read through a copy and is never written to.
- `import --list` shows what a file holds. `import --owner <name>` brings the projects in: the code of each is cloned from `github.com/<name>/<repository>`, with the GitHub sign-in this flare0 has, so the repositories have to be there first. `--only a,b` takes some of them. `--into <folder>` names the data folder to bring them into, when it is not the usual one.
- `--map theirs=ours,…` notes which key-value store or database id on your Cloudflare account stands in for one on the account the projects came from. It is offered, filled in, when you take a project live.

Nothing is deployed or pushed by importing. Each project arrives as **not live here**, and goes live from its **Hosting** tab once the stores and the address it asks for are on your Cloudflare account.

## Terminal

Build has two modes, Chat (the default) and Terminal. Terminal opens the full interactive Claude Code interface on the project's own conversation, running in `tmux` and drawn at your screen's width. When the session ends, what was said in it joins the Chat thread and its changes are saved. It also shows the command to continue the same conversation from a terminal on the computer. Needs `tmux`. The Mac app does not have this mode.

## Configuration

Everything is set with environment variables.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8788` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on. Anything else requires a password |
| `FLARE0_PASSWORD` | none | Password for the web interface |
| `FLARE0_TUNNEL_NAME` | none | Run a named Cloudflare tunnel you created with `cloudflared tunnel create`, to use your own domain instead of a random address. Needs a password, like `FLARE0_TUNNEL` |
| `FLARE0_DOMAINS` | every domain on the account | Comma-separated domains to offer for app addresses, the first one suggested, such as `apps.example,example.com` |
| `FLARE0_USER` | none | A username to ask for along with the password |
| `FLARE0_NO_PASSWORD` | off | Set to `1` to listen on a network with no password. Anyone on that network can then use flare0 |
| `FLARE0_TUNNEL` | off | Set to `1` to open a Cloudflare quick tunnel with a public HTTPS address. Requires a password, unless `FLARE0_NO_PASSWORD=1` is also set, which lets in anyone who has the link |
| `FLARE0_TERMINAL` | off | Set to `1` to allow Terminal sessions from other devices (always allowed on this machine) |
| `FLARE0_TOOLS` | none | Extra Claude Code tools the chat may use, comma-separated, such as `mcp__chrome-devtools` to let it open pages in a browser you have set up in Claude Code. Anyone who can sign in to flare0 can then use them |
| `FLARE0_REPO_PREFIX` | `flare0-` | Put in front of each project's name to form its GitHub repository name. Set it empty for no prefix |
| `FLARE0_DATA_DIR` | `~/.flare0` | The database, and the project folders unless another folder is chosen in Settings |
| `FLARE0_SKILLS` | none | A folder holding a Claude Code plugin of skills to hand to every turn, such as a copy of [Matt Pocock's skills](https://github.com/mattpocock/skills). New projects are then set up from its own starting files. The Mac app sets this to the copy it carries |

## Security

flare0 drives real accounts and writes code on your computer, so treat access to it like access to your terminal.

- It listens only on `127.0.0.1` unless you say otherwise, and refuses to listen on a network without a password unless you set `FLARE0_NO_PASSWORD=1`.
- Sign-in uses an HttpOnly, SameSite cookie; ten wrong passwords lock sign-in for fifteen minutes; requests from other sites are refused.
- A Terminal session is a real Claude Code that can run commands with whatever permissions your Claude Code settings give it. It is off for other devices unless you set `FLARE0_TERMINAL=1`.
- Pasted API tokens are stored unencrypted in the SQLite database in the data directory and are never sent back to the browser. Signing in with Wrangler and the GitHub CLI stores none.
- Put flare0 behind a real certificate (the tunnel, or a reverse proxy) before using it outside a network you trust.

To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Using a Claude subscription

flare0 has no AI client of its own and never sees your Claude login. Each prompt runs the Claude Code command already signed in on your machine (`claude -p`, resuming the project's conversation), exactly as you could from a terminal. That makes it a remote control for your own tool on your own computer. A service that runs Claude for other people needs API keys instead.
